import { LitElement, css, html, nothing } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import { deviceLoginFromUri, invitationFromUri, type DeviceLoginUri, type InvitationUri } from '../protocol/xmpp-uri.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';

/**
 * "Sign in with a QR code": the sign-in card's screen for a code a device
 * that is signed in shows (its account page, "Link a device"), or an
 * invitation. The camera reads it where the engine can (BarcodeDetector,
 * the Android app's WebView among them); the link it stands for can always
 * be pasted or typed, which is the desktop's way. What was the welcome
 * screen's scan panel until 2026-10-12.
 *
 * Events, bubbling and composed (the shell handles them, `app-shell.ts`):
 * - `qr-login` `{ jid, token, ua, mech, ws?, uri }` -- a device-link code
 *   (`protocol/xmpp-uri.ts`, `DeviceLoginUri`); `uri` is the text as it
 *   came, what `account add_from_uri` takes, so whatever else the link
 *   carries reaches libtacky untouched.
 * - `invite` `{ jid, token, uri }` -- a XEP-0379 invitation before there is
 *   an account to accept it with.
 *
 * The camera starts when the screen is shown and stops when it goes.
 */
@customElement('aim-signin-qr')
export class AimSignInQr extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: grid;
                gap: 12px;
            }

            .preview {
                position: relative;
                width: min(100%, 300px);
                justify-self: center;
                aspect-ratio: 1;
                overflow: hidden;
                border-radius: var(--radius-card);
                background: #000;
            }

            .preview video {
                display: block;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            /* The viewfinder frame, so it reads as a scanner and not a selfie. */
            .preview::after {
                content: '';
                position: absolute;
                inset: 18%;
                border: 2px solid rgb(255 255 255 / 80%);
                border-radius: var(--radius-control);
                pointer-events: none;
            }

            .caption {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                line-height: 1.4;
            }

            .field {
                margin: 0;
            }

            label.top {
                display: block;
                margin-bottom: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .row-inline input {
                flex: 1;
                min-width: 0;
            }

            .error {
                margin: 0;
            }
        `,
    ];

    /** What the screen has to say about the last code or camera, '' when nothing. */
    @state() private scanError = '';
    /** Off until the screen opens it, on while it shows, failed when the engine would not give it. */
    @state() private cameraState: 'off' | 'on' | 'failed' = 'off';
    @state() private pasted = '';

    @query('video') private video!: HTMLVideoElement | null;

    #stream: MediaStream | null = null;
    #detector: BarcodeDetectorLike | null = null;
    #ticker: ReturnType<typeof setInterval> | undefined;
    /** Bumped each time the camera is asked for, so a late answer to a closed screen is dropped. */
    #cameraGen = 0;

    /** Whether this engine can read a QR code off a camera at all. */
    get canScan(): boolean {
        return 'BarcodeDetector' in globalThis && !!navigator.mediaDevices?.getUserMedia;
    }

    override connectedCallback() {
        super.connectedCallback();
        void this.#startCamera();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#stopCamera();
    }

    override updated() {
        // The <video> exists only once rendered, so the stream is attached
        // here, after the render that made it.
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
        return html`<p class="caption how">
                ${t('On a device where you are signed in, open the account and choose Link a device. Then scan the code it shows, or paste its link.')}
            </p>
            ${this.canScan
                ? this.cameraState === 'failed'
                    ? nothing
                    : html`<div class="preview"><video autoplay muted playsinline></video></div>`
                : html`<p class="caption no-scanner">${t('This browser cannot scan codes. Paste the link the code stands for instead.')}</p>`}
            <form class="field paste" @submit=${this.#onPaste}>
                <label class="top" for="scan-paste">${t('Or paste the link')}</label>
                <span class="row-inline">
                    <input
                        id="scan-paste"
                        type="text"
                        placeholder="xmpp:…"
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck="false"
                        .value=${this.pasted}
                        @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn use" type="submit" ?disabled=${!this.pasted.trim()}>${t('Use')}</button>
                </span>
            </form>
            ${this.scanError ? html`<p class="error" role="alert">${this.scanError}</p>` : nothing}`;
    }

    #onPaste = (e: Event) => {
        e.preventDefault();
        const text = this.pasted.trim();
        if (!text) return;
        if (this.#accept(text)) this.pasted = '';
    };

    /** A decoded or pasted text becomes an event, or an error line. True when it went out. */
    #accept(text: string): boolean {
        const login: DeviceLoginUri | null = deviceLoginFromUri(text);
        if (login) {
            this.scanError = '';
            this.#stopCamera();
            this.#emit('qr-login', { ...login, uri: text });
            return true;
        }
        const invite: InvitationUri | null = invitationFromUri(text);
        if (invite) {
            this.scanError = '';
            this.#stopCamera();
            this.#emit('invite', { ...invite, uri: text });
            return true;
        }
        this.scanError = t('That is not a sign-in code or an invitation link.');
        return false;
    }

    async #startCamera() {
        if (!this.canScan || this.#stream) return;
        const gen = ++this.#cameraGen;
        try {
            const Detector = (globalThis as unknown as { BarcodeDetector: BarcodeDetectorCtor }).BarcodeDetector;
            this.#detector = new Detector({ formats: ['qr_code'] });
            // The back camera where there are two: that is the one pointed at things.
            const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
            if (gen !== this.#cameraGen || !this.isConnected) {
                // The screen went while the permission prompt was up.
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
            this.scanError = t('The camera could not be opened. Paste the link instead.');
        }
    }

    /** One look at the preview; a few a second is plenty for a code held up to a camera. */
    async #tick() {
        const video = this.video;
        const detector = this.#detector;
        // HAVE_CURRENT_DATA: nothing to look at before the first frame.
        if (!video || !detector || video.readyState < 2) return;
        try {
            const codes = await detector.detect(video);
            const text = codes.find((c) => c.rawValue)?.rawValue;
            if (text && this.#stream) this.#accept(text);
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

    #emit(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }
}

/*
 * The Shape Detection API is not in TypeScript's DOM lib yet; this is the
 * slice of it used here.
 */
interface BarcodeDetectorLike {
    detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

declare global {
    interface HTMLElementTagNameMap {
        'aim-signin-qr': AimSignInQr;
    }
}
