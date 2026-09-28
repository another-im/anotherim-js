import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { encryptedLabel, isSecretChat, resourceOf, secretChats, stateLabel, stateTone, trustLabel } from '../state/secret-chats.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { endSecretChat, forgetSecretChat } from './secret-chat-flow.js';
import { t } from '../i18n/index.js';

/**
 * What a secret chat says at the top of its page (GROUPCALLS.md §4.5): the
 * session's state with its colour -- once encrypted, "Encrypted (OTRv3) ·
 * <the peer's key as seven SAS emoji>" with "Verified" / "Not verified"
 * beside it (2026-09-28) -- and the verbs -- Verify (the SMP dialog),
 * Fingerprints (the sheet with both keys and the manual switch), End secret
 * chat, or Forget once it has ended; once the key is verified only End is
 * left, the emoji being what was compared. Under it, the peer's SMP prompt while
 * one is waiting, and the line that says the peer ended the chat, which is
 * the closest thing a page has to a system row: the module stores no row
 * for it, so the notice stays until dismissed or the chat is forgotten.
 *
 * Draws nothing for a chat that is not `kind secret`, so the page can keep
 * it unconditionally, as it keeps the channel notice. Opening the bar on a
 * secret chat pulls `otr state` once per session.
 */
@customElement('aim-secret-chat-bar')
export class AimSecretChatBar extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            :host(:not([kind='secret'])) {
                display: none;
            }

            .bar {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px 10px;
                padding: 6px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                font-size: var(--font-size-small);
            }

            .state {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                flex: 1;
                min-width: 0;
                font-weight: 600;
            }

            .state svg {
                flex: 0 0 auto;
            }

            .state--awaiting {
                color: var(--warning);
            }

            .state--encrypted {
                color: var(--accent-deep);
            }

            .state--verified {
                color: var(--positive);
            }

            .state--finished,
            .state--plain {
                color: var(--text-dim);
            }

            .state .label {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .trust {
                flex: 0 0 auto;
                font-weight: 400;
            }

            .trust--verified {
                color: var(--positive);
            }

            .trust--untrusted {
                color: var(--text-dim);
            }

            .verbs {
                display: flex;
                gap: 6px;
                flex: 0 0 auto;
            }

            .verbs .btn {
                padding: 4px 10px;
                font-size: var(--font-size-small);
            }

            .line {
                display: flex;
                align-items: center;
                gap: 8px;
                width: min(520px, calc(100% - 24px));
                margin: 8px auto 0;
                padding: 7px 12px;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-primary);
                font-size: var(--font-size-small);
                box-shadow: var(--shadow-raised);
            }

            .line span {
                flex: 1;
                min-width: 0;
            }

            .line--ended {
                border: 1px solid var(--hairline);
                color: var(--text-dim);
                justify-content: center;
                text-align: center;
            }

            .line--error {
                border: 1px solid var(--negative);
            }

            .line--asked {
                border: 1px solid var(--accent);
            }

            .line .btn {
                padding: 3px 9px;
                font-size: var(--font-size-small);
                flex: 0 0 auto;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;

    @property() acc = '';

    @property({ attribute: false }) chat: ChatEntry | null = null;

    /** Reflected, so the host takes no room for anything but a secret chat. */
    @property({ reflect: true }) kind = '';

    @state() private tick = 0;

    #off: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('chat')) this.kind = this.chat?.kind ?? '';
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.store ? secretChats(this.store).subscribe(() => this.tick++) : undefined;
        }
        if ((changed.has('chat') || changed.has('store') || changed.has('acc')) && this.store && this.chat && isSecretChat(this.chat)) {
            secretChats(this.store).open(this.acc, this.chat.jid);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || !isSecretChat(chat)) return nothing;
        const sc = secretChats(store);
        const s = sc.stateOf(this.acc, chat.jid, chat);
        const tone = stateTone(s);
        const smp = sc.smpOf(this.acc, chat.jid);
        const notice = sc.noticeOf(this.acc, chat.jid);
        const who = resourceOf(chat.jid) || chat.name || chat.jid;
        const finished = s.state === 'finished';
        const encrypted = s.state === 'encrypted';
        const verified = encrypted && s.trust === 'verified';
        const open = (kind: string, props: Record<string, unknown> = {}) => () =>
            store.ui.open(kind, { acc: this.acc, jid: chat.jid, ...props });
        return html`<div class="bar" role="status">
                <span class="state state--${tone}" title=${t('Secret chat with {who}', { who })}>
                    ${icon(finished ? 'lockOpen' : 'lock', 14)}${encrypted
                        ? html`<span class="label">${encryptedLabel(s)}</span
                              ><span class="trust trust--${s.trust}">${trustLabel(s.trust)}</span>`
                        : html`<span>${stateLabel(s)}</span>`}
                </span>
                <span class="verbs">
                    ${encrypted && !verified
                        ? html`<button class="btn btn--quiet verify" @click=${open('secret-chat-smp', { mode: 'start' })}>${t('Verify')}</button>`
                        : nothing}
                    ${!verified && (s.fingerprint || encrypted)
                        ? html`<button class="btn btn--quiet fingerprints" @click=${open('secret-chat-fingerprints')}>${t('Fingerprints')}</button>`
                        : nothing}
                    ${finished
                        ? html`<button class="btn btn--quiet forget" @click=${() => void forgetSecretChat(store, this.acc, chat)}>${t('Forget')}</button>`
                        : html`<button class="btn btn--quiet end" @click=${() => void endSecretChat(store, this.acc, chat)}>${t('End secret chat')}</button>`}
                </span>
            </div>
            ${smp.kind === 'asked'
                ? html`<p class="line line--asked asked">
                      ${icon('fingerprint', 16)}
                      <span
                          >${smp.question
                              ? t('{who} asks you to verify: “{question}”', { who, question: smp.question })
                              : t('{who} wants to verify you with a shared secret.', { who })}</span
                      >
                      <button class="btn answer" @click=${open('secret-chat-smp', { mode: 'answer' })}>${t('Answer')}</button>
                      <button class="btn btn--quiet" title=${t('Decline')} @click=${() => void sc.smpAbort(this.acc, chat.jid)}>${t('Ignore')}</button>
                  </p>`
                : nothing}
            ${notice
                ? html`<button
                      class="line line--${notice.kind} notice"
                      role="status"
                      title=${t('Dismiss')}
                      @click=${() => sc.dismissNotice(this.acc, chat.jid)}
                  >
                      <span>${notice.text}</span>
                  </button>`
                : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-secret-chat-bar': AimSecretChatBar;
    }
}
