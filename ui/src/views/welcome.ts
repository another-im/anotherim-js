import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { deviceLoginFromUri, invitationFromUri, type DeviceLoginUri, type InvitationUri } from '../protocol/xmpp-uri.js';
import type { AppState, Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { RESTORE_ACCEPT } from '../state/backup.js';
import { t } from '../i18n/index.js';
import { edition, modules } from '../edition.js';
import logo from './anotherim-logo.svg';
import './signin-card.js';

/** boot | signin | done, as `WelcomeScreen.qml` phases it (its `locked` is `<aim-app-lock>`'s). */
export type WelcomePhase = 'boot' | 'signin' | 'done';

/**
 * Which phase the window is in. The store has to have spoken first: the
 * storage status and then the account list. A gating status is the storage
 * gate's to draw (`StorageGate` pops over the welcome screen in Qt too), so
 * the welcome screen steps aside for it.
 */
export function welcomePhase(s: AppState): WelcomePhase {
    if (s.fatal) return 'done';
    if (s.storageStatus === '') return 'boot';
    if (s.storageBlocked) return 'done';
    if (!s.accountsKnown) return 'boot';
    return s.accounts.length === 0 ? 'signin' : 'done';
}

/** The website's pages the footer links to. */
export const SITE = 'https://another.im';

/**
 * The first thing on screen: `WelcomeScreen.qml` for both products. The
 * brand while the backend boots, then the sign-in card (`<aim-signin-card>`,
 * the flow both clients share: the ways in as buttons, each a process
 * screen with a Back arrow) for a store that lists no account, and gone the
 * moment one connects. The host keeps it up while a sign-in it started is
 * being watched (`sign-in-pending`), so the card can show the outcome.
 *
 * Under the card, the two ways that are not a way in: a code from a device
 * that is signed in (or an invitation), and the restore of a backup. Both
 * were here before the card and end in events the shell handles, bubbling
 * and composed as the card's:
 *
 * - `qr-login` `{ jid, token, ua, mech, ws?, uri }` -- a device-link code was
 *   scanned or pasted (`protocol/xmpp-uri.ts`, `DeviceLoginUri`); `uri` is
 *   the text as it came, what `account add_from_uri` takes.
 * - `invite` `{ jid, token, uri }` -- a XEP-0379 invitation before there is an
 *   account to accept it with; the shell keeps it for after the sign-in.
 * - `restore-backup` `{ file: File, passphrase: string }` -- an `.aimbak`
 *   archive and its passphrase, or a plain XEP-0227 `.xml` and a passphrase
 *   to lock this device's storage with; `busy` and `restoreError` report back.
 *
 * One screen for every build since 0.14 (docs/one-client.md): the Estonian
 * gradient went with the edition. Which buttons the card shows is
 * `AUTH_SOURCES` (`edition.sources`).
 */
@customElement('aim-welcome')
export class AimWelcome extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* Over the shell, under the sheets (10) and the lock (70). The
               picture is WelcomeScreen.qml's whatever the palette: the deep
               blue gradient, a soft light from the top, the logo and the
               words in ink on it, and the card the one light surface. */
            :host {
                --welcome-ink: #eeeeee;
                --welcome-start: #014c8a;
                --welcome-end: #00294c;
                position: fixed;
                inset: 0;
                z-index: 5;
                display: block;
                overflow-y: auto;
                background:
                    radial-gradient(ellipse 120% 55% at 50% -10%, rgb(255 255 255 / 20%), rgb(255 255 255 / 4%) 55%, transparent 100%),
                    linear-gradient(180deg, var(--welcome-start) 0%, var(--welcome-end) 100%);
                color: var(--welcome-ink);
            }

            .safe {
                position: relative;
                display: flex;
                flex-direction: column;
                align-items: center;
                min-height: 100%;
                padding: max(16px, env(safe-area-inset-top)) var(--gutter) max(20px, env(safe-area-inset-bottom));
                box-sizing: border-box;
            }

            .brand {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 8px;
                margin-top: 8vh;
                transition: margin-top 420ms ease-in-out;
            }

            :host([phase='boot']) .brand {
                margin-top: calc(50vh - 150px);
            }

            .brand img {
                display: block;
                width: min(42vw, 132px);
                height: auto;
                transition: width 420ms ease-in-out;
                animation: breathe 700ms ease-out both;
            }

            :host([phase='boot']) .brand img {
                width: min(42vw, 220px);
            }

            @keyframes breathe {
                from {
                    opacity: 0;
                    transform: scale(0.92);
                }

                to {
                    opacity: 1;
                    transform: scale(1);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .brand img {
                    animation: none;
                }
            }

            .wordmark {
                margin: 0;
                font-family:
                    'PT Sans Narrow', 'Roboto Condensed', 'Noto Sans Display Condensed', 'DejaVu Sans Condensed', 'Liberation Sans Narrow',
                    sans-serif;
                font-stretch: condensed;
                font-weight: 700;
                font-size: 19px;
                letter-spacing: 0.5px;
            }

            :host([phase='boot']) .wordmark {
                font-size: 26px;
            }

            .tagline {
                margin: 16px 0 0;
                max-width: 360px;
                text-align: center;
                font-size: 16px;
                line-height: 1.35;
                opacity: 0.9;
            }

            /* The card: WelcomeScreen.qml's welcomeCard -- 420 wide at most, a
               surface with a hairline and the card radius, 20 px inside, no
               shadow; the one light thing on the gradient. */
            .card {
                width: min(420px, 100%);
                margin-top: 20px;
                padding: 20px;
                box-sizing: border-box;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
            }

            .others {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px 18px;
                width: min(420px, 100%);
                margin-top: 14px;
            }

            .others .way {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 0;
                border: 0;
                background: none;
                color: var(--welcome-ink);
                font: inherit;
                font-size: 14px;
                text-decoration: underline;
                text-underline-offset: 2px;
                cursor: pointer;
                opacity: 0.9;
            }

            .others .way:hover {
                opacity: 1;
            }

            .others .way[aria-expanded='true'] {
                opacity: 1;
                font-weight: 600;
            }

            .panel {
                display: grid;
                gap: 10px;
                width: min(420px, 100%);
                margin-top: 12px;
                padding: 14px;
                box-sizing: border-box;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-primary);
                border: var(--hairline-width) solid var(--hairline);
            }

            .preview {
                position: relative;
                aspect-ratio: 1;
                overflow: hidden;
                border-radius: var(--radius-control);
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

            .grow {
                flex: 1;
            }

            footer {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
                margin-top: 24px;
                font-size: var(--font-size-small);
                color: var(--welcome-ink);
                opacity: 0.7;
            }

            footer nav {
                display: flex;
                gap: 18px;
            }

            footer a {
                color: inherit;
                text-decoration: none;
            }

            footer a:hover {
                text-decoration: underline;
            }

            footer .version b {
                font-weight: 700;
            }
        `,
    ];

    /** The store, handed to the card; without one the card only draws. */
    @property({ attribute: false }) store: Store | null = null;
    /** boot: the brand alone; signin: the card; the host takes the element down for `done`. */
    @property({ type: String, reflect: true }) phase: WelcomePhase = 'signin';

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
        const boot = this.phase === 'boot';
        return html`<div class="safe" role="region" aria-label=${t('Welcome')}>
            <div class="brand">
                <img src=${logo} alt="" />
                <p class="wordmark">another.im</p>
            </div>
            ${boot
                ? nothing
                : html`<p class="tagline">${t('Messaging with the people you know, on servers no one owns.')}</p>
                      <div class="card">
                          <aim-signin-card .store=${this.store}></aim-signin-card>
                      </div>
                      <div class="others">
                          ${edition.auth.modern
                              ? html`<button
                                    type="button"
                                    class="way scan"
                                    aria-expanded=${this.panel === 'scan' ? 'true' : 'false'}
                                    aria-controls="scan-panel"
                                    @click=${() => this.#toggle('scan')}
                                >
                                    ${icon('qrCode', 14)} ${t('Scan a QR code')}
                                </button>`
                              : nothing}
                          ${modules.backup
                              ? html`<button
                                    type="button"
                                    class="way restore"
                                    aria-expanded=${this.panel === 'restore' ? 'true' : 'false'}
                                    aria-controls="restore-panel"
                                    @click=${() => this.#toggle('restore')}
                                >
                                    ${t('Restore from a backup')}
                                </button>`
                              : nothing}
                      </div>
                      ${this.panel === 'scan' ? this.#scanPanel() : nothing}
                      ${this.panel === 'restore' ? this.#restorePanel() : nothing}
                      <div class="grow"></div>
                      <footer>
                          <nav>
                              <a href="${SITE}/#about" target="_blank" rel="noopener noreferrer">${t('About')}</a>
                              <a href="${SITE}/#source" target="_blank" rel="noopener noreferrer">${t('Source code')}</a>
                              <a href="${SITE}/#privacy" target="_blank" rel="noopener noreferrer">${t('Privacy policy')}</a>
                          </nav>
                          <span class="version"><b>another.im</b> ${__APP_VERSION__} · <a href=${SITE} target="_blank" rel="noopener noreferrer">another.im</a></span>
                      </footer>`}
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
