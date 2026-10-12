import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { connectivity } from '../state/connectivity.js';
import { deviceLoginFromUri } from '../protocol/xmpp-uri.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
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

            aim-sheet {
                --sheet-width: 420px;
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

    #stream: MediaStream | null = null;
    #detector: BarcodeDetectorLike | null = null;
    #ticker: ReturnType<typeof setInterval> | undefined;
    #cameraGen = 0;
    /** The code the server last refused: the camera, still on it, does not send it again. */
    #refused = '';

    /** Whether this browser can read a QR code off a camera at all. */
    get canScan(): boolean {
        return 'BarcodeDetector' in globalThis && !!navigator.mediaDevices?.getUserMedia;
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
        if (video && this.#stream && video.srcObject !== this.#stream) {
            try {
                video.srcObject = this.#stream;
                void video.play()?.catch(() => undefined);
            } catch {
                // A DOM without media playback (a test) has nothing to show it on.
            }
        }
    }

    override render() {
        return html`<aim-sheet heading=${t('Link this device again')}>
            <p class="caption">
                ${t(
                    'The server no longer accepts the sign-in this device was linked with. On a device where {account} is signed in, open the account and choose Link a device, then scan the code it shows or paste its link here.',
                    { account: this.acc },
                )}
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

    /** A scanned or pasted text: the account linked again with it, or an error line. */
    async use(text: string): Promise<boolean> {
        if (this.busy) return false;
        const login = deviceLoginFromUri(text);
        if (!login) {
            this.error = t('That is not a sign-in code.');
            return false;
        }
        this.busy = true;
        this.error = '';
        this.#stopCamera();
        try {
            await connectivity(this.store).relink(this.acc, text, login.jid);
            this.busy = false;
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
        if (!this.canScan || this.#stream) return;
        const gen = ++this.#cameraGen;
        try {
            const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorCtor }).BarcodeDetector;
            this.#detector = new Detector({ formats: ['qr_code'] });
            const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
            if (gen !== this.#cameraGen || !this.isConnected) {
                for (const tr of stream.getTracks()) tr.stop();
                return;
            }
            this.#stream = stream;
            this.cameraState = 'on';
            this.#ticker = setInterval(() => void this.#tick(), 300);
        } catch {
            if (gen !== this.#cameraGen) return;
            this.#detector = null;
            this.cameraState = 'failed';
        }
    }

    async #tick() {
        const video = this.video;
        const detector = this.#detector;
        if (!video || !detector || video.readyState < 2 || this.busy) return;
        try {
            const codes = await detector.detect(video);
            const text = codes.find((c) => c.rawValue)?.rawValue;
            if (text && text !== this.#refused && this.#stream) void this.use(text);
        } catch {
            // A frame the detector would not take; the next one may do.
        }
    }

    #stopCamera() {
        this.#cameraGen++;
        if (this.#ticker !== undefined) clearInterval(this.#ticker);
        this.#ticker = undefined;
        if (this.#stream) for (const tr of this.#stream.getTracks()) tr.stop();
        this.#stream = null;
        this.#detector = null;
        try {
            if (this.video) this.video.srcObject = null;
        } catch {
            // As above.
        }
        if (this.cameraState === 'on') this.cameraState = 'off';
    }
}

/* The slice of the Shape Detection API used here (welcome.ts has the same). */
interface BarcodeDetectorLike {
    detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

registerSheet(
    'relink-device',
    (props, { store, close }) =>
        html`<aim-relink-sheet .store=${store} .acc=${String(props.acc ?? '')} .code=${String(props.code ?? '')} .done=${close}></aim-relink-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-relink-sheet': AimRelinkSheet;
    }
}
