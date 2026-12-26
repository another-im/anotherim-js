import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { accountInvitationFromUri, deviceLoginFromUri, invitationFromUri, type DeviceLoginUri, type InvitationUri } from '../protocol/xmpp-uri.js';
import { siteLogin } from '../state/site.js';
import { signUpHere } from '../state/account-invite.js';
import { uriInText } from '../state/deep-link.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { QrScanner } from './qr-scanner.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * "Sign in with a QR code": the sign-in card's screen for a code a device
 * that is signed in shows (its account page, "Link a device"), or an
 * invitation. The camera reads it where it can (qr-scanner.ts, the
 * Android app among them); the link it stands for can always
 * be pasted or typed, which is the desktop's way.
 *
 * Events, bubbling and composed (the shell handles them, `app-shell.ts`):
 * - `qr-login` `{ jid, token, ua, mech, ws?, uri }` -- a device-link code
 *   (`protocol/xmpp-uri.ts`, `DeviceLoginUri`); `uri` is the text as it
 *   came, what `account add_from_uri` takes, so whatever else the link
 *   carries reaches libtacky untouched.
 * - `invite` `{ jid, token, uri }` -- a XEP-0379 invitation before there is
 *   an account to accept it with.
 * - `account-invite` `{ uri, token? }` -- an invitation to make an account
 *   (state/account-invite.ts); a token alone, without its link, as `token`.
 *
 * The camera starts when the screen is shown and stops when it goes. With
 * `invitation`, the sign-up's own field, only such an invitation is taken,
 * and the camera waits for its button.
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

    /** The sign-up's "I have an invitation": takes nothing else. */
    @property({ type: Boolean }) invitation = false;

    /** What the screen has to say about the last code or camera, '' when nothing. */
    @state() private scanError = '';
    /** Off until the screen opens it, on while it shows, failed when the engine would not give it. */
    @state() private cameraState: 'off' | 'on' | 'failed' = 'off';
    @state() private pasted = '';

    @query('video') private video!: HTMLVideoElement | null;

    #scanner = new QrScanner(
        (text) => this.#accept(text),
        () => this.video,
    );

    /** Whether this engine can read a QR code off a camera at all. */
    get canScan(): boolean {
        return QrScanner.supported;
    }

    override connectedCallback() {
        super.connectedCallback();
        if (!this.invitation) void this.#startCamera();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#stopCamera();
    }

    override updated() {
        // The <video> exists only once rendered, so the stream is attached
        // here, after the render that made it.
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
        const preview = html`<div class="preview"><video autoplay muted playsinline></video></div>`;
        return html`${this.invitation
                ? this.cameraState === 'on'
                    ? preview
                    : nothing
                : html`<p class="caption how">
                          ${t('On a signed-in device, choose Link a device, then scan the code it shows or paste its link.')}
                      </p>
                      ${this.canScan
                          ? this.cameraState === 'failed'
                              ? nothing
                              : preview
                          : html`<p class="caption no-scanner">${t('This browser cannot scan codes. Paste the link instead.')}</p>`}`}
            <form class="field paste" @submit=${this.#onPaste}>
                <label class="top" for="scan-paste">${this.invitation ? t('Invitation link') : this.canScan ? t('Or paste the link') : t('Link')}</label>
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
                    ${this.invitation && this.canScan
                        ? html`<button type="button" class="tool scan" title=${t('Scan a code')} aria-pressed=${this.cameraState === 'on' ? 'true' : 'false'} @click=${this.#toggleCamera}>
                              ${icon('qrScan', 20)}<span class="sr-only">${t('Scan a code')}</span>
                          </button>`
                        : nothing}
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
    #accept(given: string): boolean {
        const text = uriInText(given);
        if (signUpHere() && accountInvitationFromUri(text)) return this.#took('account-invite', { uri: text });
        if (this.invitation) {
            // The token alone, copied out of its link.
            if (/^[\w.~-]{8,1024}$/.test(text)) return this.#took('account-invite', { uri: '', token: text });
            this.scanError = t('That is not an invitation to make an account.');
            return false;
        }
        const login: DeviceLoginUri | null = deviceLoginFromUri(text);
        if (login) {
            return this.#took('qr-login', siteLogin(login, text));
        }
        const invite: InvitationUri | null = invitationFromUri(text);
        if (invite) {
            return this.#took('invite', { ...invite, uri: text });
        }
        this.scanError = t('That is not a sign-in code or an invitation link.');
        return false;
    }

    #took(name: string, detail: unknown): true {
        this.scanError = '';
        this.#stopCamera();
        this.#emit(name, detail);
        return true;
    }

    #toggleCamera = () => {
        if (this.cameraState === 'on') this.#stopCamera();
        else void this.#startCamera();
    };

    async #startCamera() {
        if (!this.canScan) return;
        const got = await this.#scanner.start();
        if (got === 'stopped') return;
        this.cameraState = got;
        if (got === 'failed') this.scanError = t('The camera could not be opened. Paste the link instead.');
    }

    #stopCamera() {
        this.#scanner.stop();
        if (this.cameraState === 'on') this.cameraState = 'off';
    }

    #emit(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-signin-qr': AimSignInQr;
    }
}
