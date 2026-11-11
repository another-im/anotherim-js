import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { secretChats } from '../state/otr.js';
import { secretDevice } from '../state/secret-chat.js';
import type { Store } from '../state/store.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import { otrErrorWords } from './secret-words.js';

/**
 * The line under a secret chat's header: what the user should know about
 * the session right now, in the request bar's slim style.
 *
 * - not private yet (asked for, being set up, not started) or finished:
 *   a banner saying so, in the warning's or the ending's colour -- nothing
 *   typed goes out until the session is encrypted (the composer gives way
 *   to `<aim-secret-gate>` meanwhile);
 * - encrypted: the peer's SMP question waiting for an answer, a
 *   verification under way, failed or done, else, while the fingerprint is
 *   not verified, the way to verify it;
 * - the last OTR error, with a close.
 *
 * Verifying itself is the `secret-verify` sheet (secret-chats.ts).
 */
@customElement('aim-secret-bar')
export class AimSecretBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .bar {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px 8px;
                padding: 5px var(--gutter);
                font-size: var(--font-size-small);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                color: var(--text-primary);
            }

            .bar > .glyph {
                display: inline-flex;
                flex: 0 0 auto;
            }

            .bar--warn .glyph {
                color: var(--warning);
            }

            .bar--ended .glyph,
            .bar--error .glyph {
                color: var(--negative);
            }

            .bar--good .glyph {
                color: var(--positive);
            }

            .text {
                flex: 1;
                min-width: 8em;
                overflow-wrap: anywhere;
            }

            .question {
                font-style: italic;
            }

            .theirs {
                color: var(--text-dim);
                font-style: italic;
            }

            .buttons {
                display: flex;
                gap: 4px;
                flex: 0 0 auto;
                margin-left: auto;
            }

            .buttons .btn {
                padding-block: 3px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ attribute: false }) chat: ChatEntry | null = null;
    /** What the header calls the contact. */
    @property({ type: String }) name = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = secretChats(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    #verify = () => this.store.ui.open('secret-verify', { acc: this.acc, jid: this.chat?.jid ?? '' });
    #review = () => this.store.ui.open('secret-verify', { acc: this.acc, jid: this.chat?.jid ?? '', way: 'manual' });

    override render() {
        const chat = this.chat;
        if (!chat) return nothing;
        const otr = secretChats(this.store);
        const jid = chat.jid;
        const s = otr.session(this.acc, jid);
        const name = this.name;
        const device = secretDevice(chat);
        const error = otr.error(this.acc, jid);
        // The peer's own text, quoted and marked as theirs, under our words.
        const words = error ? otrErrorWords(error, name) : null;
        const errorBar = error
            ? html`<div class="bar bar--error" role="alert">
                  <span class="glyph">${icon('triangleAlert', 16)}</span>
                  <span class="text"
                      >${words!.line}${words!.theirs
                          ? html` <span class="theirs">${t('Their words: “{text}”', { text: words!.theirs })}</span>`
                          : nothing}</span
                  >
                  <button class="tool close" title=${t('Close')} @click=${() => otr.dismissError(this.acc, jid)}>
                      ${icon('close', 16)}<span class="sr-only">${t('Close')}</span>
                  </button>
              </div>`
            : nothing;
        switch (s.state) {
            case 'pending':
                return html`${errorBar}${this.#line(
                    'warn',
                    'lock',
                    device
                        ? t('{name} asks for a secret chat on their device {device}. It would be kept on this device only.', { name, device })
                        : t('{name} asks for a secret chat. It would be kept on this device only.', { name }),
                )}`;
            case 'awaiting':
                return html`${errorBar}${this.#line('warn', 'lockOpen', t('Not private yet: waiting for {name}’s device to answer.', { name }))}`;
            case 'plaintext':
                return html`${errorBar}${this.#line('warn', 'lockOpen', t('Not private: this secret chat has no session. Start it again to write.'))}`;
            case 'finished':
                return html`${errorBar}${this.#line(
                    'ended',
                    'lockOpen',
                    s.by === 'peer'
                        ? t('{name} ended the secret chat. Nothing more can be sent until it is started again.', { name })
                        : t('The secret chat has ended. Nothing more can be sent until it is started again.'),
                )}`;
        }
        // Encrypted, but another key than the chat had: held until seen.
        if (s.fingerprintChanged) {
            return html`${errorBar}<div class="bar bar--ended key-changed" role="alert">
                    <span class="glyph">${icon('triangleAlert', 16)}</span>
                    <span class="text">${t('{name}’s key changed. Nothing is sent until you look at the new one.', { name })}</span>
                    <span class="buttons"><button class="btn review" @click=${this.#review}>${t('Review key')}</button></span>
                </div>`;
        }
        // Encrypted: the verification, where it stands.
        const smp = otr.smp(this.acc, jid);
        switch (smp.phase) {
            case 'asked':
                return html`${errorBar}<div class="bar bar--warn smp-asked" role="status">
                        <span class="glyph">${icon('shieldQuestion', 16)}</span>
                        <span class="text"
                            >${smp.question
                                ? html`${t('{name} asks you to verify:', { name })} <span class="question">${smp.question}</span>`
                                : t('{name} asks you to verify with a shared secret.', { name })}</span
                        >
                        <span class="buttons"><button class="btn answer" @click=${this.#verify}>${t('Answer')}</button></span>
                    </div>`;
            case 'progress':
                return html`${errorBar}${this.#line('warn', 'shieldQuestion', t('Verifying…'))}`;
            case 'failed':
                return html`${errorBar}<div class="bar bar--ended smp-failed" role="alert">
                        <span class="glyph">${icon('shieldCross', 16)}</span>
                        <span class="text">${t('Verification failed: the secrets did not match.')}</span>
                        <span class="buttons">
                            <button class="btn btn--quiet" @click=${() => otr.smpReset(this.acc, jid)}>${t('Close')}</button>
                            <button class="btn retry" @click=${this.#verify}>${t('Try again')}</button>
                        </span>
                    </div>`;
            case 'succeeded':
                return html`${errorBar}<div class="bar bar--good smp-succeeded" role="status">
                        <span class="glyph">${icon('shieldCheck', 16)}</span>
                        <span class="text">${t('Verified: {name} gave the same answer.', { name })}</span>
                        <button class="tool close" title=${t('Close')} @click=${() => otr.smpReset(this.acc, jid)}>
                            ${icon('close', 16)}<span class="sr-only">${t('Close')}</span>
                        </button>
                    </div>`;
            case 'aborted':
                return html`${errorBar}<div class="bar bar--warn smp-aborted" role="status">
                        <span class="glyph">${icon('shieldQuestion', 16)}</span>
                        <span class="text">${t('The verification was cancelled.')}</span>
                        <button class="tool close" title=${t('Close')} @click=${() => otr.smpReset(this.acc, jid)}>
                            ${icon('close', 16)}<span class="sr-only">${t('Close')}</span>
                        </button>
                    </div>`;
        }
        if (s.trust === 'untrusted') {
            return html`${errorBar}<div class="bar bar--warn unverified" role="status">
                    <span class="glyph">${icon('shieldQuestion', 16)}</span>
                    <span class="text">${t('Encrypted, but not verified: make sure it is {name} at the other end.', { name })}</span>
                    <span class="buttons"><button class="btn btn--quiet verify" @click=${this.#verify}>${t('Verify…')}</button></span>
                </div>`;
        }
        return errorBar;
    }

    #line(tone: 'warn' | 'ended', glyph: 'lock' | 'lockOpen' | 'shieldQuestion', text: string) {
        return html`<div class="bar bar--${tone} state-line" role="status">
            <span class="glyph">${icon(glyph, 16)}</span>
            <span class="text">${text}</span>
        </div>`;
    }
}

/**
 * In place of a secret chat's composer while nothing can be sent: the
 * request's Accept and Decline, Cancel while the key exchange runs, and
 * Start again or Delete once it has ended. Never answered on its own.
 */
@customElement('aim-secret-gate')
export class AimSecretGate extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 8px 12px;
                padding: 12px 16px;
                border-top: var(--hairline-width, 1px) solid var(--hairline);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                background: var(--surface);
            }

            .text {
                flex: 1;
                min-width: 10em;
            }

            .buttons {
                display: flex;
                gap: 6px;
                flex: 0 0 auto;
                margin-left: auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ attribute: false }) chat: ChatEntry | null = null;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = secretChats(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const chat = this.chat;
        if (!chat) return nothing;
        const otr = secretChats(this.store);
        const jid = chat.jid;
        const s = otr.session(this.acc, jid);
        if (s.state === 'encrypted' && s.fingerprintChanged) {
            return html`<span class="text">${t('Their key changed. Look at the new one before you write.')}</span>
                <span class="buttons">
                    <button class="btn review" @click=${() => this.store.ui.open('secret-verify', { acc: this.acc, jid, way: 'manual' })}>${t('Review key')}</button>
                </span>`;
        }
        switch (s.state) {
            case 'pending':
                return html`<span class="text">${t('Accept to start the secret chat, or decline: they are not told.')}</span>
                    <span class="buttons">
                        <button class="btn btn--quiet decline" @click=${() => otr.decline(this.acc, jid)}>${t('Decline')}</button>
                        <button class="btn accept" @click=${() => otr.accept(this.acc, jid)}>${t('Accept')}</button>
                    </span>`;
            case 'awaiting':
                return html`<span class="text">${t('Setting up encryption…')}</span>
                    <span class="buttons">
                        <button class="btn btn--quiet cancel" @click=${() => otr.end(this.acc, jid)}>${t('Cancel')}</button>
                    </span>`;
            default:
                return html`<span class="text">${t('Nothing can be sent in this secret chat now.')}</span>
                    <span class="buttons">
                        <button class="btn btn--quiet wipe" @click=${() => void endAndWipe(this.store, this.acc, jid)}>${t('Delete chat')}</button>
                        <button class="btn restart" @click=${() => void otr.start(this.acc, jid)}>${t('Start again')}</button>
                    </span>`;
        }
    }
}

/**
 * End and wipe, asked first: the chat and every message of it are deleted
 * from this device, which cannot be undone.
 */
export async function endAndWipe(store: Store, acc: string, jid: string): Promise<boolean> {
    const ok = await store.ui.confirm({
        title: t('Delete secret chat'),
        text: t('End the secret chat and delete it with all its messages from this device? This cannot be undone.'),
        confirm: t('Delete'),
        danger: true,
        safeFocus: true,
    });
    if (ok) secretChats(store).forget(acc, jid);
    return ok;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-secret-bar': AimSecretBar;
        'aim-secret-gate': AimSecretGate;
    }
}
