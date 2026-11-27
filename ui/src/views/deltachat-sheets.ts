import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { deltaChat, isDeltaInvite, isMailContactJid } from '../state/deltachat.js';
import { openRoom } from '../state/bookmarks.js';
import { reason } from '../state/reason.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { QrScanner } from './qr-scanner.js';
import './qr-code.js';
import './sheet.js';

/*
 * Delta Chat's three sheets (state/deltachat.ts; round dg, lane APP):
 *
 *   `deltachat-invite` {acc, room?}: the account's SecureJoin invite, or a
 *   group's, as a QR code and the https://i.delta.chat/ link, with Copy and
 *   (where the platform shares text) Share. The key is made first when the
 *   account has none.
 *   `deltachat-join` {acc, code?}: the camera where there is one and a paste
 *   field; a code joins (`chatmail join`) and the chat with the inviter, or
 *   the group, opens, where SecureJoin's line says how it goes.
 *   `deltachat-key` {acc, mode}: `backup` makes a backup code and shows it
 *   once; `restore` takes one and brings the key to this device.
 */

const qrStyles = css`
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

    .link,
    .code {
        font-size: var(--font-size-small);
    }

    .code {
        font-family: var(--font-mono, monospace);
        text-align: center;
        letter-spacing: 0.05em;
    }

    .buttons {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        margin: 6px 0 0;
    }

    .preview video {
        width: 100%;
        max-height: 260px;
        border-radius: var(--radius-control);
        background: #000;
    }
`;

@customElement('aim-deltachat-invite')
export class AimDeltachatInvite extends LitElement {
    static override styles = [sharedStyles, formStyles, qrStyles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** A group's room: an invite to the group. */
    @property({ type: String }) room = '';

    @state() private link = '';
    @state() private error = '';
    @state() private busy = false;

    override connectedCallback() {
        super.connectedCallback();
        void this.make();
    }

    async make(): Promise<void> {
        this.busy = true;
        this.error = '';
        try {
            const inv = await deltaChat(this.store).invite(this.acc, this.room);
            this.link = inv.link || inv.code;
        } catch (err) {
            this.error = reason(err);
        }
        this.busy = false;
    }

    get #canShare(): boolean {
        return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
    }

    override render() {
        return html`<aim-sheet data-sheet="deltachat-invite" heading=${this.room ? t('Invite to group') : t('Invite to Delta Chat')}>
            <p class="caption">${t('Scan with Delta Chat, or send the link.')}</p>
            <div class="qr">${this.link ? html`<aim-qr-code .value=${this.link}></aim-qr-code>` : this.busy ? t('Making a code…') : nothing}</div>
            <label class="sr-only" for="dc-invite-link">${t('Invitation link')}</label>
            <input id="dc-invite-link" class="link" type="text" readonly .value=${this.link} />
            <div class="buttons">
                <button class="btn btn--quiet copy" ?disabled=${!this.link} @click=${() => this.store.ui.copy(this.link, t('Link copied'))}>
                    ${t('Copy link')}
                </button>
                ${this.#canShare
                    ? html`<button
                          class="btn btn--quiet share"
                          ?disabled=${!this.link}
                          @click=${() => void navigator.share({ text: this.link }).catch(() => undefined)}
                      >
                          ${t('Share')}
                      </button>`
                    : nothing}
            </div>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        </aim-sheet>`;
    }
}

@customElement('aim-deltachat-join')
export class AimDeltachatJoin extends LitElement {
    static override styles = [sharedStyles, formStyles, qrStyles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** A code to start with (a link handed in). */
    @property({ type: String }) code = '';
    @property({ attribute: false }) done: () => void = () => undefined;

    @state() private pasted = '';
    @state() private error = '';
    @state() private busy = false;
    @state() private cameraState: 'off' | 'on' | 'failed' = 'off';

    @query('video') private video!: HTMLVideoElement | null;

    /** The code last refused: the camera, still on it, does not send it again. */
    #refused = '';
    #scanner = new QrScanner(
        (text) => {
            if (!this.busy && text !== this.#refused && isDeltaInvite(text)) void this.use(text);
        },
        () => this.video,
    );

    get canScan(): boolean {
        return QrScanner.supported;
    }

    override connectedCallback() {
        super.connectedCallback();
        if (this.code) this.pasted = this.code;
        void this.#startCamera();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#scanner.stop();
    }

    override updated() {
        const video = this.video;
        const stream = this.#scanner.stream;
        if (video && stream && video.srcObject !== stream) {
            try {
                video.srcObject = stream;
                void video.play()?.catch(() => undefined);
            } catch {
                // A DOM without media playback (a test).
            }
        }
    }

    override render() {
        return html`<aim-sheet data-sheet="deltachat-join" heading=${t('Join a Delta Chat invite')}>
            ${this.canScan && this.cameraState !== 'failed' ? html`<div class="preview"><video autoplay muted playsinline></video></div>` : nothing}
            <form class="field paste" @submit=${this.#onPaste}>
                <label class="top" for="dc-join-paste">${this.canScan ? t('Or paste the link') : t('Paste the link')}</label>
                <span class="row-inline">
                    <input
                        id="dc-join-paste"
                        type="text"
                        placeholder="https://i.delta.chat/#…"
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.pasted}
                        ?disabled=${this.busy}
                        @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn use" type="submit" ?disabled=${this.busy || !this.pasted.trim()}>${t('Join')}</button>
                </span>
            </form>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        </aim-sheet>`;
    }

    #onPaste = (e: Event) => {
        e.preventDefault();
        const text = this.pasted.trim();
        if (text) void this.use(text);
    };

    /** A scanned or pasted code: joined, the chat opened and the sheet gone; or an error line. */
    async use(text: string): Promise<boolean> {
        if (this.busy) return false;
        if (!isDeltaInvite(text)) {
            this.error = t('That is not a Delta Chat invite.');
            return false;
        }
        this.busy = true;
        this.error = '';
        this.#scanner.stop();
        try {
            const jid = await deltaChat(this.store).join(this.acc, text);
            this.busy = false;
            if (jid) {
                if (isMailContactJid(jid)) void this.store.openChat(jid, this.acc);
                else void openRoom(this.store, this.acc, jid);
            }
            this.done();
            return true;
        } catch (err) {
            this.busy = false;
            this.error = reason(err);
            this.#refused = text;
            void this.#startCamera();
            return false;
        }
    }

    async #startCamera() {
        // A sheet closed meanwhile (a refusal after Esc) opens no camera nobody can stop.
        if (!this.canScan || !this.isConnected) return;
        const got = await this.#scanner.start();
        if (got !== 'stopped') this.cameraState = got;
    }
}

@customElement('aim-deltachat-key')
export class AimDeltachatKey extends LitElement {
    static override styles = [sharedStyles, formStyles, qrStyles];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) mode: 'backup' | 'restore' = 'backup';
    @property({ attribute: false }) done: () => void = () => undefined;

    @state() private code = '';
    @state() private typed = '';
    @state() private error = '';
    @state() private busy = false;

    /**
     * A new code only on the press: `ox backup` replaces the backup node, so
     * the code the user wrote down before stops working (review of
     * 2026-11-17, #2). No Copy: the code is written down, not left on a
     * clipboard (#11).
     */
    async #backup() {
        if (this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            this.code = await deltaChat(this.store).backup(this.acc);
        } catch (err) {
            this.error = reason(err);
        }
        this.busy = false;
    }

    override render() {
        if (this.mode === 'restore') {
            return html`<aim-sheet data-sheet="deltachat-key" heading=${t('Restore from another device')}>
                <form class="field" @submit=${this.#restore}>
                    <label class="top" for="dc-key-code">${t('Key backup code')}</label>
                    <span class="row-inline">
                        <input
                            id="dc-key-code"
                            type="text"
                            autocomplete="off"
                            autocapitalize="off"
                            spellcheck="false"
                            .value=${this.typed}
                            ?disabled=${this.busy}
                            @input=${(e: Event) => (this.typed = (e.target as HTMLInputElement).value)}
                        />
                        <button class="btn restore" type="submit" ?disabled=${this.busy || !this.typed.trim()}>${t('Restore')}</button>
                    </span>
                </form>
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </aim-sheet>`;
        }
        return html`<aim-sheet data-sheet="deltachat-key" heading=${t('Key backup code')}>
            ${this.code
                ? html`<p class="caption">${t('Shown only once. Write it down.')}</p>
                      <p class="code">${this.code}</p>`
                : html`<p class="caption">${t('A new code replaces your previous one.')}</p>
                      <div class="buttons">
                          <button class="btn make-code" ?disabled=${this.busy} @click=${() => void this.#backup()}>
                              ${this.busy ? t('Making a code…') : t('Make a new code')}
                          </button>
                      </div>`}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        </aim-sheet>`;
    }

    #restore = async (e: Event) => {
        e.preventDefault();
        if (this.busy || !this.typed.trim()) return;
        this.busy = true;
        this.error = '';
        try {
            await deltaChat(this.store).restore(this.acc, this.typed);
            this.busy = false;
            this.store.ui.toast(t('Key restored'), 3000);
            this.done();
        } catch (err) {
            this.busy = false;
            this.error = reason(err);
        }
    };
}

registerDialog('deltachat-invite', { surfaces: ['modal'], width: '380px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-deltachat-invite .store=${store} .acc=${acc} .room=${String(props.room ?? '')}></aim-deltachat-invite>`;
});

registerDialog('deltachat-join', { surfaces: ['modal'], width: '420px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-deltachat-join .store=${store} .acc=${acc} .code=${String(props.code ?? '')} .done=${close}></aim-deltachat-join>`;
});

registerDialog('deltachat-key', { surfaces: ['modal'], width: '380px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const mode = props.mode === 'restore' ? 'restore' : 'backup';
    return html`<aim-deltachat-key .store=${store} .acc=${acc} .mode=${mode} .done=${close}></aim-deltachat-key>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-deltachat-invite': AimDeltachatInvite;
        'aim-deltachat-join': AimDeltachatJoin;
        'aim-deltachat-key': AimDeltachatKey;
    }
}
