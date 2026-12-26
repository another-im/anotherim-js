import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { connectivity } from '../state/connectivity.js';
import { deviceLoginFromUri, foreignLoginHost, jidDomain } from '../protocol/xmpp-uri.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { QrScanner } from './qr-scanner.js';
import { reason } from '../state/reason.js';
import { t } from '../i18n/index.js';
import './sheet.js';

/**
 * Link this device again: the way back for an account that signed in with
 * a device-link code (a FAST token, no password) once the server has
 * refused that token (`conn <AuthError>` with `relink`, the connection
 * notice's "Link this device again"). There is nothing to type: a device
 * that is signed in shows a new code (its account page, "Link a device"),
 * and this sheet takes it the way the welcome screen does -- scanned with
 * the camera where the browser can read codes, or its link pasted.
 * `account add_from_uri` takes the existing JID and replaces its token, and
 * the account is enabled again (`Connectivity.relink`); the sheet closes
 * and the connection's own states take it from there.
 *
 * Sheet kind `relink-device` `{acc, code?}`: `code`, a link that came by a
 * deep link, is put in the field for the user to send.
 */
@customElement('aim-relink-sheet')
export class AimRelinkSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .preview {
                width: 100%;
                aspect-ratio: 1;
                max-width: 280px;
                margin: 8px auto;
                border-radius: var(--radius-card);
                overflow: hidden;
                background: #000;
            }

            .preview video {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .actions {
                display: flex;
                justify-content: flex-end;
                width: 100%;
                gap: 8px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** A link to start with (a deep link's). */
    @property({ type: String }) code = '';
    @property({ attribute: false }) done: () => void = () => undefined;

    @state() private pasted = '';
    @state() private error = '';
    @state() private busy = false;
    @state() private cameraState: 'off' | 'on' | 'failed' = 'off';

    @query('video') private video!: HTMLVideoElement | null;

    /** The code the server last refused: the camera, still on it, does not send it again. */
    #refused = '';
    #scanner = new QrScanner(
        (text) => {
            if (!this.busy && text !== this.#refused) void this.use(text, true);
        },
        () => this.video,
    );

    /** Whether this browser can read a QR code off a camera at all. */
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
        this.#stopCamera();
    }

    override updated() {
        const video = this.video;
        const stream = this.#scanner.stream;
        if (video && stream && video.srcObject !== stream) {
            try {
                video.srcObject = stream;
                void video.play()?.catch(() => undefined);
            } catch {
                // A DOM without media playback (a test) has nothing to show it on.
            }
        }
    }

    override render() {
        return html`<aim-sheet data-sheet="relink-device" heading=${t('Link this device again')}>
            <p class="caption">
                ${this.canScan && this.cameraState !== 'failed'
                    ? t('This sign-in expired. On another device choose Link a device, then scan or paste its code here.', { account: this.acc })
                    : t('This sign-in expired. On another device choose Link a device, then paste its code here.', { account: this.acc })}
            </p>
            ${this.canScan && this.cameraState !== 'failed'
                ? html`<div class="preview"><video autoplay muted playsinline></video></div>`
                : nothing}
            <form class="field paste" @submit=${this.#onPaste}>
                <label class="top" for="relink-paste">${this.canScan ? t('Or paste the link') : t('Paste the link')}</label>
                <span class="row-inline">
                    <input
                        id="relink-paste"
                        type="text"
                        placeholder="xmpp:…"
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.pasted}
                        ?disabled=${this.busy}
                        @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn use" type="submit" ?disabled=${this.busy || !this.pasted.trim()}>${t('Use')}</button>
                </span>
            </form>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <div class="actions" slot="actions">
                <button type="button" class="btn btn--quiet cancel" @click=${() => this.done()}>${t('Cancel')}</button>
            </div>
        </aim-sheet>`;
    }

    #onPaste = (e: Event) => {
        e.preventDefault();
        const text = this.pasted.trim();
        if (text) void this.use(text);
    };

    /**
     * A scanned or pasted text: the account linked again with it, or an
     * error line. A pasted one (or a deep link's, which lands in the field)
     * whose endpoint is not the account's server's is asked about first,
     * naming that server; a code scanned off
     * the user's own device is the user's act.
     */
    async use(text: string, scanned = false): Promise<boolean> {
        if (this.busy) return false;
        const login = deviceLoginFromUri(text);
        if (!login) {
            this.error = t('That is not a sign-in code.');
            return false;
        }
        const host = scanned ? '' : foreignLoginHost(login);
        if (host && login.jid.split('/')[0]!.toLowerCase() === this.acc.toLowerCase()) {
            this.busy = true;
            const yes = await this.store.ui.confirm({
                title: t('Link this device again through {host}?', { host }),
                text: t(
                    "{account} would connect through {host}, not {domain}'s own server. Continue only if you expect that.",
                    { account: this.acc, host, domain: jidDomain(this.acc) },
                ),
                confirm: t('Continue'),
                safeFocus: true,
            });
            this.busy = false;
            if (!yes) return false;
        }
        this.busy = true;
        this.error = '';
        this.#stopCamera();
        try {
            const linked = await connectivity(this.store).relink(this.acc, text, login.jid);
            this.busy = false;
            if (!linked) {
                void this.#startCamera();
                return false;
            }
            this.store.ui.toast(t('This device is linked again; connecting…'), 3000);
            this.done();
            return true;
        } catch (err) {
            this.busy = false;
            this.error = reason(err);
            this.#refused = text;
            // Another code may do: the camera looks again.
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

    #stopCamera() {
        this.#scanner.stop();
        if (this.cameraState === 'on') this.cameraState = 'off';
    }
}

registerDialog(
    'relink-device',
    { surfaces: ['modal'], width: '420px' },
    (props, { store, close }) =>
        html`<aim-relink-sheet .store=${store} .acc=${String(props.acc ?? '')} .code=${String(props.code ?? '')} .done=${close}></aim-relink-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-relink-sheet': AimRelinkSheet;
    }
}
