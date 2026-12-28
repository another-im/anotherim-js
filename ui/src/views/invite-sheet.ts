import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { InviteCode, type InviteState } from '../state/invite.js';
import { isKeyDiffers, joinWords, mailChats, mailRefusal, parseMailInvite, type MailJoin } from '../state/chatmail.js';
import { openPgp } from '../state/openpgp.js';
import { personNameOf } from '../state/person-name.js';
import { accountInvitationFromUri, invitationFromUri } from '../protocol/xmpp-uri.js';
import { signUpHere } from '../state/account-invite.js';
import { uriInText } from '../state/deep-link.js';
import { icon } from './icon.js';
import { QrScanner } from './qr-scanner.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './qr-code.js';
import './sheet.js';

/**
 * "Invite a contact": `InviteSheet.qml`. A single-use XEP-0379 link, drawn
 * as a QR code to hand over in person, and the place to paste one received.
 *
 * Opened with `uri` it is an invitation that came from outside (an `xmpp:`
 * link handed to the app), and starts on the accept half with it filled in
 * rather than minting a code of its own.
 *
 * With Delta Chat on for the account (state/chatmail.ts) a choice stands over
 * the code, since one code cannot be read by both kinds of app; the field
 * under it takes either, pasted or scanned. A Delta Chat invite is an
 * exchange that takes both sides being online: its steps are told in the
 * line where a sent contact request is, until both have verified each other.
 */
@customElement('aim-invite-sheet')
export class AimInviteSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            .qr {
                width: 220px;
                height: 220px;
                margin: 0 auto 10px;
                padding: 8px;
                border-radius: var(--radius-control);
                background: #ffffff;
                display: grid;
                place-items: center;
                color: #555;
            }

            aim-qr-code {
                width: 204px;
                height: 204px;
            }

            .link {
                font-size: var(--font-size-small);
            }

            .segmented {
                margin-bottom: 12px;
            }

            video {
                display: block;
                width: 100%;
                max-width: 280px;
                aspect-ratio: 1;
                margin: 0 auto 10px;
                object-fit: cover;
                border-radius: var(--radius-control);
                background: #000;
            }

            .step {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .step .words {
                flex: 1;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .buttons {
                display: flex;
                justify-content: space-between;
                margin: 6px 0 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** An invitation to accept, handed in from outside. */
    @property({ type: String }) uri = '';

    @state() private invite!: InviteState;

    @state() private pasted = '';

    /** Whose code is on show: ours for an XMPP app, or for Delta Chat. */
    @property({ type: String }) network: 'xmpp' | 'chatmail' = 'xmpp';

    @state() private mailLink = '';
    @state() private mailError = '';
    @state() private joinError = '';
    @state() private joining = false;
    /** The contact (or group) an invite used here leads to: its exchange is told. */
    @state() private joined = '';
    @state() private camera: 'off' | 'on' | 'failed' = 'off';

    @query('video') private video!: HTMLVideoElement | null;

    #offMail: (() => void) | undefined;
    /** The exchange that was the newest as the sheet opened: only one after it is news here. */
    #before: MailJoin | null = null;
    #scanner = new QrScanner(
        (text) => {
            if (!parseMailInvite(text) && !invitationFromUri(uriInText(text)) && !makesAccount(uriInText(text))) return;
            this.#stopCamera();
            // Said whose it is, and taken only with Accept, as a pasted one is.
            this.pasted = text;
            this.joinError = '';
        },
        () => this.video,
    );

    #code: InviteCode | undefined;
    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#code = new InviteCode(this.store.backend, this.acc);
        this.invite = this.#code.state;
        this.#unsubscribe = this.#code.subscribe((s) => {
            // Their chat under the sheet: the list shows no contact before the first message.
            if (s.accepted && !this.invite.accepted) void this.store.openChat(s.accepted, this.acc);
            this.invite = s;
        });
        const mail = mailChats(this.store);
        this.#before = mail.newest(this.acc, 'inviter');
        this.#offMail = mail.subscribe(() => this.requestUpdate());
        if (this.uri) this.pasted = this.uri;
        else if (this.network === 'xmpp') this.#code.create();
    }

    override willUpdate() {
        // Turned off meanwhile, or never on: this sheet as it always was.
        if (this.network === 'chatmail' && openPgp(this.store).switchesKnown(this.acc) && !mailChats(this.store).on(this.acc)) this.#pick('xmpp');
        if (this.network === 'chatmail' && !this.uri && !this.mailLink && !this.mailError && mailChats(this.store).on(this.acc)) void this.#mailCode();
    }

    override updated() {
        const video = this.video;
        const stream = this.#scanner.stream;
        if (video && stream && video.srcObject !== stream) {
            video.srcObject = stream;
            void video.play().catch(() => undefined);
        }
    }

    #pick(network: 'xmpp' | 'chatmail') {
        if (this.network === network) return;
        this.network = network;
        // A code of ours was not made yet where the sheet opened on an invitation or on the other kind.
        if (network === 'xmpp' && !this.invite.uri && !this.invite.busy) this.#code?.create();
        else if (network === 'chatmail' && !this.mailLink) void this.#mailCode();
    }

    #making = false;

    async #mailCode(fresh = false): Promise<void> {
        if (this.#making) return;
        this.#making = true;
        this.mailError = '';
        try {
            this.mailLink = (await mailChats(this.store).invite(this.acc, '', fresh)).link;
        } catch (err) {
            this.mailError = mailRefusal(err);
        } finally {
            this.#making = false;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#offMail?.();
        this.#scanner.stop();
    }

    override render() {
        const s = this.invite;
        const both = mailChats(this.store).on(this.acc);
        const mail = both && this.network === 'chatmail';
        const link = mail ? this.mailLink : s.uri;
        const choice = (network: 'xmpp' | 'chatmail', word: string) =>
            html`<button type="button" class=${this.network === network ? 'on' : ''} data-network=${network} aria-pressed=${this.network === network ? 'true' : 'false'} @click=${() => this.#pick(network)}>${word}</button>`;
        return html`<aim-sheet data-sheet="invite" heading=${t('Invite a contact')}>
            ${both ? html`<div class="segmented" role="group" aria-label=${t('Their app')}>${choice('xmpp', 'XMPP')} ${choice('chatmail', 'Delta Chat')}</div>` : nothing}
            ${mail && this.uri && !link ? nothing : this.#ours(mail, link)}
            ${mail && this.mailError ? html`<p class="error mail-error" role="alert">${this.mailError}</p>` : nothing}
            ${both ? this.#answered() : nothing}

            ${mail && this.uri && !link ? nothing : html`<div class="rule"></div>`}

            <form class="field" @submit=${this.#accept}>
                <label class="top" for="invite-paste">${t('Received an invitation?')}</label>
                ${this.camera === 'on' ? html`<video muted playsinline autoplay></video>` : nothing}
                <span class="row-inline">
                    <input
                        id="invite-paste"
                        type="text"
                        placeholder=${mail ? 'https://i.delta.chat/…' : 'xmpp:…?roster;preauth=…'}
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.pasted}
                        @input=${(e: Event) => {
                            this.pasted = (e.target as HTMLInputElement).value;
                            this.joinError = '';
                        }}
                    />
                    ${QrScanner.supported
                        ? html`<button type="button" class="tool scan" title=${t('Scan a code')} aria-pressed=${this.camera === 'on' ? 'true' : 'false'} @click=${() => void this.#toggleCamera()}>
                              ${icon('qrScan', 20)}<span class="sr-only">${t('Scan a code')}</span>
                          </button>`
                        : nothing}
                    <button class="btn accept" type="submit" ?disabled=${!this.pasted.trim() || s.busy || this.joining}>${t('Accept')}</button>
                </span>
            </form>
            ${this.camera === 'failed' ? html`<p class="caption">${t('The camera could not be opened. Paste the code instead.')}</p>` : nothing}
            ${both ? this.#received() : nothing}
            ${s.accepted ? html`<p class="caption accepted">${t('Contact request sent to {jid}.', { jid: s.accepted })}</p>` : nothing}
            ${s.error ? html`<p class="error">${s.error}</p>` : nothing}
        </aim-sheet>`;
    }

    /** Our own code and link. Opened on somebody's Delta Chat invite the sheet makes none, and shows no empty place for one. */
    #ours(mail: boolean, link: string) {
        const s = this.invite;
        return html`<p class="caption">${mail ? t('Let them scan this, or send them the link. It works for 7 days.') : t('Let them scan this, or send them the link. It works once.')}</p>
            <div class="qr">
                ${link ? html`<aim-qr-code .value=${link}></aim-qr-code>` : (mail ? !this.mailError && !this.uri : s.busy && !this.pasted) ? t('Making a code…') : nothing}
            </div>
            <label class="sr-only" for="invite-link">${t('Invitation link')}</label>
            <input id="invite-link" class="link" type="text" readonly .value=${link} />
            <div class="buttons">
                <button class="btn btn--quiet copy" ?disabled=${!link} @click=${() => this.store.ui.copy(link, t('Link copied'))}>
                    ${t('Copy link')}
                </button>
                <button class="btn btn--quiet new" ?disabled=${!mail && s.busy} @click=${() => (mail ? void this.#mailCode(true) : this.#code?.create())}>${t('New code')}</button>
            </div>`;
    }

    /** Someone who used our Delta Chat code while the sheet is up. */
    #answered() {
        const j = mailChats(this.store).newest(this.acc, 'inviter');
        return j && j !== this.#before ? this.#step(j) : nothing;
    }

    /** Whose the Delta Chat invite in the field is, then how its exchange stands, or why it was refused. */
    #received() {
        const inv = this.pasted ? parseMailInvite(this.pasted) : null;
        const j = this.joined ? mailChats(this.store).begun(this.acc, this.joined) : null;
        return html`${inv && !this.joined ? html`<p class="caption from">${inv.group ? t('The group {group}, from {address}', { group: inv.group, address: inv.addr }) : t('From {name}, {address}', { name: inv.name || inv.addr, address: inv.addr })}</p>` : nothing}
            ${this.joinError ? html`<p class="error join-error" role="alert">${this.joinError}</p>` : nothing} ${j ? this.#step(j) : nothing}`;
    }

    #step(j: MailJoin) {
        const failed = j.step === 'failed';
        return html`<div class="caption step" data-step=${j.step} role="status">
            <span class="words ${failed ? 'error' : ''}">${joinWords(j, personNameOf(this.store, this.acc, j.jid))}</span>
            ${failed ? nothing : html`<button type="button" class="btn btn--quiet open-chat" @click=${() => this.#open(j.role === 'joiner' && j.group ? `${this.joined}?join` : j.jid)}>${t('Open chat')}</button>`}
        </div>`;
    }

    #open(jid: string) {
        void this.store.openChat(jid, this.acc);
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }

    #accept = (e: Event) => {
        e.preventDefault();
        this.#take();
    };

    /** The invitation in the field, whichever kind it is. */
    #take(): void {
        // A Delta Chat invite is a web address with a fragment of its own.
        const text = parseMailInvite(this.pasted) ? this.pasted.trim() : uriInText(this.pasted);
        if (!text) return;
        // Not a contact's: an account to make, in the sign-up.
        if (makesAccount(text)) {
            this.dispatchEvent(new CustomEvent('add-account', { detail: { invite: text }, bubbles: true, composed: true }));
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
            return;
        }
        if (mailChats(this.store).on(this.acc) && parseMailInvite(text)) void this.#join(text, false);
        else this.#code?.accept(text);
    }

    async #join(code: string, replaceKey: boolean): Promise<void> {
        this.joinError = '';
        this.joining = true;
        try {
            this.joined = await mailChats(this.store).join(this.acc, code, replaceKey);
            this.pasted = '';
        } catch (err) {
            if (!replaceKey && isKeyDiffers(err)) {
                // Another key than the one verified before: a new installation, or somebody in between. The safe answer is no.
                const yes = await this.store.ui.confirm({
                    title: t('Accept the new key?'),
                    text: t('This invite has another key than the one known so far. Compare it with them first.'),
                    list: await this.#bothKeys(code),
                    confirm: t('Accept new key'),
                    danger: true,
                    safeFocus: true,
                });
                if (yes) return this.#join(code, true);
            } else this.joinError = mailRefusal(err);
        } finally {
            this.joining = false;
        }
    }

    /** The two keys of a KEY_DIFFERS question, to be read out to the person. */
    async #bothKeys(code: string): Promise<string[]> {
        const inv = parseMailInvite(code);
        if (!inv) return [];
        const known = await mailChats(this.store).knownKey(this.acc, inv.addr);
        const spaced = (f: string) => f.match(/.{1,8}/g)?.join(' ') ?? f;
        return [t('In the invite: {key}', { key: spaced(inv.fpr) }), known ? t('Known so far: {key}', { key: spaced(known) }) : t('The key known so far could not be read.')];
    }

    async #toggleCamera() {
        if (this.camera === 'on') return this.#stopCamera();
        const got = await this.#scanner.start();
        if (got !== 'stopped') this.camera = got;
    }

    #stopCamera() {
        this.#scanner.stop();
        this.camera = 'off';
    }
}

/** An invitation that is for an account alone (XEP-0445's `?register`), not from a contact. */
function makesAccount(uri: string): boolean {
    const inv = accountInvitationFromUri(uri);
    return !!inv && !inv.inviter && signUpHere();
}

registerDialog('invite', { surfaces: ['modal'], width: '380px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-invite-sheet .store=${store} .acc=${acc} .uri=${String(props.uri ?? '')} .network=${props.network === 'chatmail' || parseMailInvite(String(props.uri ?? '')) ? 'chatmail' : 'xmpp'}></aim-invite-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-invite-sheet': AimInviteSheet;
    }
}
