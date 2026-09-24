import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { deviceLoginFromUri, invitationFromUri, type DeviceLoginUri, type InvitationUri } from '../protocol/xmpp-uri.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { RESTORE_ACCEPT } from '../state/backup.js';
import { t } from '../i18n/index.js';
import { edition } from '../edition.js';

/**
 * The first run: the "signin" phase of `WelcomeScreen.qml`, for a store that
 * lists no account. The brand, the tagline, and the ways in.
 *
 * It owns nothing but its own panels: every way in ends in an event, and
 * whoever mounts it (the shell, when the account list is empty) does the
 * signing in and takes it down. Bubbling, composed `CustomEvent`s, all of
 * them, as `<aim-add-account>` fires `sign-in`:
 *
 * - `open-account` `{ mode: 'signin' | 'register' }` -- open the add-account
 *   sheet on that tab.
 * - `sso-login` `{}` -- start the state sign-in (`state/sso.ts`); the button
 *   is there when the build has gov.SSO on (`edition.auth.sso`), as the
 *   Jabber ID pair is when it has the password on and the scanner when it
 *   has the device link (`edition.auth`, docs/eesti-edition.md).
 * - `qr-login` `{ jid, token, ua, mech, ws?, uri }` -- a device-link code was
 *   scanned or pasted: sign in with the FAST token it carries
 *   (`protocol/xmpp-uri.ts`, `DeviceLoginUri`). `uri` is the text as it
 *   came, which is what the backend's `account addFromUri` takes.
 * - `invite` `{ jid, token, uri }` -- a XEP-0379 invitation was scanned or
 *   pasted before there is an account to accept it with; the shell decides
 *   whether to keep it for after the sign-in.
 * - `restore-backup` `{ file: File, passphrase: string }` -- an `.aimbak`
 *   archive and the passphrase that opens it, or a plain XEP-0227 `.xml`
 *   and the passphrase this device's storage is to be locked with. The
 *   restore itself is the shell's; it reports back through the two
 *   properties: `busy` while the backend works, `restoreError` when it
 *   refused.
 *
 * The scanner is the browser's own `BarcodeDetector` over a camera preview
 * (Chromium and Safari have it; Firefox does not, and neither does a desktop
 * without a camera), so the same panel always carries a paste field, and
 * says so where there is nothing to scan with. The camera is released the
 * moment the panel folds or the element leaves the page: a preview nobody is
 * looking at keeps the camera light on.
 */
@customElement('aim-welcome')
export class AimWelcome extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* Over the shell, under the sheets (10) and the lock (70): the
               add-account sheet opens on top of this, the PIN pad on top of
               everything. */
            :host {
                position: fixed;
                inset: 0;
                z-index: 5;
                display: grid;
                place-items: center;
                overflow-y: auto;
                padding: var(--gutter);
                background: var(--background);
                color: var(--text-primary);
            }

            .column {
                display: grid;
                gap: 12px;
                width: min(360px, 100%);
            }

            .brand {
                display: grid;
                justify-items: center;
                gap: 10px;
                margin-bottom: 8px;
                text-align: center;
            }

            .brand img {
                width: 96px;
                height: 96px;
            }

            .wordmark {
                margin: 0;
                font-size: 19px;
                font-weight: 700;
                letter-spacing: 0.5px;
            }

            .tagline {
                margin: 0 0 16px;
                color: var(--text-dim);
                text-align: center;
            }

            .way {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                width: 100%;
                min-height: 44px;
                padding: 10px 14px;
                border-radius: 22px;
                font-weight: 600;
            }

            .way.secondary {
                background: transparent;
                border: var(--hairline-width) solid var(--accent);
                color: var(--text-primary);
            }

            .way.secondary:hover {
                background: var(--menu-hover);
            }

            .way[aria-expanded='true'] {
                background: var(--field);
            }

            .panel {
                display: grid;
                gap: 10px;
                padding: 14px;
                border-radius: 12px;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
            }

            .preview {
                position: relative;
                aspect-ratio: 1;
                overflow: hidden;
                border-radius: 8px;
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
                border-radius: 12px;
                pointer-events: none;
            }

            .field {
                margin-bottom: 0;
            }

            .error {
                margin: 0;
            }

            .caption {
                margin: 0;
            }

            input[type='file'] {
                width: 100%;
                font: inherit;
                color: var(--text-primary);
            }
        `,
    ];

    /** The open panel, if any: one at a time, both fold when the other opens. */
    @state() private panel: 'scan' | 'restore' | null = null;
    /** What the scan panel has to say about the last code or camera, '' when nothing. */
    @state() private scanError = '';
    /** Off until the panel opens it, on while it shows, failed when the browser would not give it. */
    @state() private cameraState: 'off' | 'on' | 'failed' = 'off';
    @state() private pasted = '';
    @state() private backupFile: File | null = null;
    @state() private passphrase = '';
    /** What the last restore was refused for, in the backend's words; set by the owner. */
    @property({ type: String }) restoreError = '';
    /** True while a restore is running: the button says so and does not fire twice. */
    @property({ type: Boolean }) busy = false;

    @query('video') private video!: HTMLVideoElement | null;

    #stream: MediaStream | null = null;
    #detector: BarcodeDetectorLike | null = null;
    #ticker: ReturnType<typeof setInterval> | undefined;
    /** Bumped each time the camera is asked for, so a late answer to a closed panel is dropped. */
    #cameraGen = 0;

    /** Whether this browser can read a QR code off a camera at all. */
    get canScan(): boolean {
        return 'BarcodeDetector' in globalThis && !!navigator.mediaDevices?.getUserMedia;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#stopCamera();
    }

    override updated() {
        // The <video> exists only once the panel is rendered, so the stream
        // is attached here, after the render that made it.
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
        return html`<div class="column" role="region" aria-label=${t('Welcome')}>
            <div class="brand">
                <img src="./icons/icon.svg" alt="" />
                <h1 class="wordmark">another.im</h1>
            </div>
            <p class="tagline">${t('Messaging with the people you know, on servers no one owns.')}</p>

            ${edition.auth.sso
                ? html`<button class="btn way sso" @click=${() => this.#emit('sso-login', {})}>
                      ${t('Sign in with Estonian ID')}
                  </button>`
                : nothing}
            ${edition.auth.password
                ? html`<button
                          class="${edition.auth.sso ? 'way secondary' : 'btn way'} signin"
                          @click=${() => this.#openAccount('signin')}
                      >
                          ${t('Sign in with a Jabber ID')}
                      </button>
                      <button class="way secondary register" @click=${() => this.#openAccount('register')}>
                          ${t('Create a new account')}
                      </button>`
                : nothing}
            ${edition.auth.modern
                ? html`<button
                class="way secondary scan"
                aria-expanded=${this.panel === 'scan' ? 'true' : 'false'}
                aria-controls="scan-panel"
                @click=${() => this.#toggle('scan')}
            >
                ${icon('qrCode', 18)} ${t('Scan a QR code')}
            </button>
            ${this.panel === 'scan' ? this.#scanPanel() : nothing}`
                : nothing}
            <button
                class="way secondary restore"
                aria-expanded=${this.panel === 'restore' ? 'true' : 'false'}
                aria-controls="restore-panel"
                @click=${() => this.#toggle('restore')}
            >
                ${t('Restore from a backup')}
            </button>
            ${this.panel === 'restore' ? this.#restorePanel() : nothing}
        </div>`;
    }

    #scanPanel() {
        return html`<section id="scan-panel" class="panel scan-panel" aria-label=${t('Scan a QR code')}>
            ${this.canScan
                ? html`<p class="caption">
                          ${t('Point the camera at the code a signed-in device shows to link this one, or at an invitation.')}
                      </p>
                      ${this.cameraState === 'failed'
                          ? nothing
                          : html`<div class="preview"><video autoplay muted playsinline></video></div>`}`
                : html`<p class="caption no-scanner">
                      ${t('This browser cannot scan codes. Paste the link the code stands for instead.')}
                  </p>`}
            <form class="field paste" @submit=${this.#onPaste}>
                <label class="top" for="scan-paste">${t('Or paste the link')}</label>
                <span class="row-inline">
                    <input
                        id="scan-paste"
                        type="text"
                        placeholder="xmpp:…"
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.pasted}
                        @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn use" type="submit" ?disabled=${!this.pasted.trim()}>${t('Use')}</button>
                </span>
            </form>
            ${this.scanError ? html`<p class="error" role="alert">${this.scanError}</p>` : nothing}
        </section>`;
    }

    #restorePanel() {
        const ready = !!this.backupFile && !!this.passphrase && !this.busy;
        return html`<section id="restore-panel" class="panel restore-panel" aria-label=${t('Restore from a backup')}>
            <p class="caption">
                ${t(
                    "A backup made by this application on another device (.aimbak) and the passphrase it was sealed with, or a portable XMPP document (.xml, XEP-0227) from this or other software and a passphrase to lock this device's storage with.",
                )}
            </p>
            <form @submit=${this.#onRestore}>
                <div class="field">
                    <label class="top" for="backup-file">${t('Backup file')}</label>
                    <input
                        id="backup-file"
                        type="file"
                        accept=${RESTORE_ACCEPT}
                        @change=${(e: Event) => {
                            this.backupFile = (e.target as HTMLInputElement).files?.[0] ?? null;
                            this.restoreError = '';
                        }}
                    />
                </div>
                <div class="field">
                    <label class="top" for="backup-passphrase">${t('Passphrase')}</label>
                    <input
                        id="backup-passphrase"
                        type="password"
                        autocomplete="off"
                        .value=${this.passphrase}
                        @input=${(e: Event) => {
                            this.passphrase = (e.target as HTMLInputElement).value;
                            this.restoreError = '';
                        }}
                    />
                </div>
                ${this.restoreError ? html`<p class="error" role="alert">${this.restoreError}</p>` : nothing}
                <div class="row-inline" style="justify-content: flex-end">
                    <button class="btn restore-go" type="submit" ?disabled=${!ready}>
                        ${this.busy ? t('Restoring…') : t('Restore')}
                    </button>
                </div>
            </form>
        </section>`;
    }

    #openAccount(mode: 'signin' | 'register') {
        this.#emit('open-account', { mode });
    }

    #toggle(which: 'scan' | 'restore') {
        const next = this.panel === which ? null : which;
        this.panel = next;
        this.scanError = '';
        this.restoreError = '';
        if (next === 'scan') void this.#startCamera();
        else this.#stopCamera();
    }

    #onPaste = (e: Event) => {
        e.preventDefault();
        const text = this.pasted.trim();
        if (!text) return;
        if (this.#accept(text)) this.pasted = '';
    };

    #onRestore = (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        if (!this.backupFile || !this.passphrase) {
            // The button is disabled for this, but Enter in the field is not.
            this.restoreError = !this.backupFile
                ? t('Choose the backup file first.')
                : t('A passphrase is needed: the one the backup was sealed with, or one to lock this device with.');
            return;
        }
        this.#emit('restore-backup', { file: this.backupFile, passphrase: this.passphrase });
    };

    /**
     * A decoded or pasted text becomes an event, or an error line. True when
     * it was one of the two shapes and went out.
     */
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
            if (gen !== this.#cameraGen || this.panel !== 'scan') {
                // The panel folded while the permission prompt was up.
                for (const t of stream.getTracks()) t.stop();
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
        if (this.#stream) for (const t of this.#stream.getTracks()) t.stop();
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
        'aim-welcome': AimWelcome;
    }
}
