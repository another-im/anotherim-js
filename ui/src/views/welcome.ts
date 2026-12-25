import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { t } from '../i18n/index.js';
import { buildConfig, modules } from '../build-config.js';
import logo from './anotherim-logo.svg';
import type { AimSignInCard, SignInStage } from './signin-card.js';
import './signin-card.js';
import { oauthSignIn } from '../state/oauth-signin.js';
import { ssoLogin } from '../state/sso.js';

/** boot | signin | done, as `WelcomeScreen.qml` phases it (its `locked` is the storage gate's here). */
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
 * The first thing on screen (Unstoppable's pattern with our logo and
 * colours), one column in the theme in force on a phone and a desktop
 * alike:
 *
 * - the brand alone while the backend boots;
 * - no "Protect your data" step (encryption is on by default with the
 *   platform's key store, no recovery key): the store
 *   is encrypted at start where the device keeps a key (state/storage.ts);
 *   there is no app lock to offer (the messages lock with the device,
 *   state/device-lock.ts);
 * - the welcome: the logo, "another.im", the slogan, *I have an account*,
 *   *Create an account*, a quiet *Restore a backup*, and "Don't trust the
 *   words, read the code" under them;
 * - then the card (`<aim-signin-card intro>`) opened on Sign in, Create an
 *   account or the restore, whose Back comes here again.
 *
 * Gone the moment an account connects. The host keeps it up while a sign-in
 * it started is being watched (`sign-in-pending`), so the card can show the
 * outcome. The card's screens end in events the shell handles, bubbling and
 * composed through this element: `qr-login`, `invite`, `restore-backup`
 * (with `busy` and `restoreError` reporting back), and the sign-in's own.
 */
@customElement('aim-welcome')
export class AimWelcome extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* Over the shell, under the sheets (10) and the lock (70). */
            :host {
                position: fixed;
                inset: 0;
                z-index: 5;
                display: block;
                overflow-y: auto;
                background:
                    radial-gradient(ellipse 90% 55% at 50% 22%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 70%),
                    radial-gradient(ellipse 70% 45% at 100% 105%, color-mix(in srgb, var(--accent2) 12%, transparent), transparent 70%),
                    var(--background);
                color: var(--text-primary);
            }

            .safe {
                display: flex;
                flex-direction: column;
                width: min(420px, 100%);
                min-height: 100%;
                margin: 0 auto;
                /* Below the strip the window is dragged by while no header
                   bar is on screen (--bare-bar, state/window-frame.ts): it
                   lies over the page and took the press on the card's Back. */
                padding: max(16px, env(safe-area-inset-top), var(--bare-bar, 0px)) var(--gutter) max(20px, env(safe-area-inset-bottom));
                box-sizing: border-box;
            }

            /* A desktop window: the column a phone's height, centred. */
            @media (min-height: 760px) and (min-width: 600px) {
                .safe {
                    min-height: 0;
                    height: min(800px, 100%);
                    margin-top: max(0px, calc((100vh - 800px) / 2));
                    padding-top: max(16px, env(safe-area-inset-top), calc(var(--bare-bar, 0px) - max(0px, (100vh - 800px) / 2)));
                }
            }

            .grow {
                flex: 1;
                min-height: 16px;
            }

            .tile {
                align-self: center;
                display: grid;
                place-items: center;
                width: min(34vw, 128px);
                aspect-ratio: 1;
                border-radius: 26%;
                background: linear-gradient(160deg, var(--accent2), var(--accent-deep));
                box-shadow: 0 12px 48px color-mix(in srgb, var(--accent) 40%, transparent);
                animation: breathe 700ms ease-out both;
            }

            .tile img {
                display: block;
                width: 72%;
                height: auto;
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
                .tile {
                    animation: none;
                }
            }

            .wordmark {
                margin: 0;
                text-align: center;
                font-size: 26px;
                font-weight: 700;
                letter-spacing: 0.2px;
            }

            .boot .wordmark {
                margin-top: 18px;
            }

            .slogan {
                margin: 8px 0 22px;
                text-align: center;
                font-size: 16px;
                line-height: 1.45;
                color: var(--text-dim);
            }

            .ways {
                display: grid;
                gap: 10px;
            }

            .ways .btn {
                width: 100%;
                min-height: 50px;
                border-radius: var(--radius-control);
                font-size: 16px;
                font-weight: 700;
            }

            .ways .create {
                border: 0;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .ways .create:hover {
                background: color-mix(in srgb, var(--accent) 22%, transparent);
            }

            .link {
                justify-self: center;
                margin: 4px 0 0;
                padding: 8px 12px;
                border: 0;
                border-radius: var(--radius-control);
                background: none;
                color: var(--accent);
                font: inherit;
                font-weight: 700;
                cursor: pointer;
            }

            footer {
                display: grid;
                justify-items: center;
                gap: 4px;
                margin-top: 18px;
                font-size: 12px;
                color: var(--text-dim);
            }

            footer a {
                color: inherit;
            }

            aim-signin-card {
                flex: 1;
            }
        `,
    ];

    /** The store, handed to the card; without one the card only draws. */
    @property({ attribute: false }) store: Store | null = null;
    /** boot: the brand alone; signin: the welcome and its card; the host takes the element down for `done`. */
    @property({ type: String, reflect: true }) phase: WelcomePhase = 'signin';
    /** What the last restore was refused for, in the backend's words; set by the owner. */
    @property({ type: String }) restoreError = '';
    /** True while a restore is running. */
    @property({ type: Boolean }) busy = false;

    /**
     * A way in to open on, once (the guest page's Sign in or Create an
     * account, views/guest.ts), and the server a sign-up starts on.
     */
    @property({ attribute: false }) startStage: SignInStage | null = null;
    @property({ type: String }) startServer = '';

    /** The card's screen when it is up, or null for the welcome itself. */
    @state() private way: SignInStage | null = null;

    @query('aim-signin-card') private card!: AimSignInCard | null;

    #offOAuth: (() => void) | undefined;
    #offSso: (() => void) | undefined;
    #resumeShown = false;

    override willUpdate(changed: PropertyValues<this>) {
        if (changed.has('startStage') && this.startStage) this.way = this.startStage;
        this.#ssoBack();
        if (!this.store || !buildConfig.auth.password) return;
        const o = oauthSignIn(this.store);
        this.#offOAuth ??= o.subscribe(() => this.requestUpdate());
        // Back from the provider's page in this same window (an installed
        // app): the card on that sign-in, once, for its outcome.
        if (!this.#resumeShown && o.resumed && o.stage !== 'idle' && this.phase === 'signin' && this.way === null) {
            this.#resumeShown = true;
            this.way = 'oauth';
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offOAuth?.();
        this.#offOAuth = undefined;
        this.#offSso?.();
        this.#offSso = undefined;
    }

    /** Back from the organisation's broker in this same tab with a refusal: its card, once, which says it (issue #310). */
    #ssoBack(): void {
        if (!this.store || !buildConfig.auth.sso) return;
        const sso = ssoLogin(this.store);
        this.#offSso ??= sso.subscribe(() => this.requestUpdate());
        if (this.#resumeShown || !sso.resumed || sso.stage !== 'error' || this.phase !== 'signin' || this.way !== null) return;
        this.#resumeShown = true;
        this.way = 'sso';
    }

    /** A step back (Esc, the Android back gesture): the card's screen first, then the welcome. False on the welcome. */
    back(): boolean {
        if (this.way === null) return false;
        if (this.card?.back()) return true;
        if (this.card?.pendingAccount) return false;
        this.way = null;
        return true;
    }

    override render() {
        if (this.phase === 'boot') {
            return html`<div class="safe boot" role="region" aria-label=${t('Welcome')}>
                <div class="grow"></div>
                <div class="tile"><img src=${logo} alt="" /></div>
                <p class="wordmark">another.im</p>
                <div class="grow"></div>
            </div>`;
        }
        if (this.way) {
            return html`<div class="safe" role="region" aria-label=${t('Welcome')}>
                <aim-signin-card
                    intro
                    .store=${this.store}
                    .stage=${this.way}
                    .presetServer=${this.startServer}
                    .restoreError=${this.restoreError}
                    ?restoreBusy=${this.busy}
                    @back=${() => (this.way = null)}
                ></aim-signin-card>
            </div>`;
        }
        return html`<div class="safe" role="region" aria-label=${t('Welcome')}>
            <div class="grow"></div>
            <div class="tile"><img src=${logo} alt="" /></div>
            <div class="grow"></div>
            <h1 class="wordmark">another.im</h1>
            <p class="slogan">${t('Nobody runs this network.')}<br />${t('Everybody does.')}</p>
            <div class="ways">
                <button type="button" class="btn have" @click=${() => (this.way = 'menu')}>${t('I have an account')}</button>
                ${buildConfig.sources.includes('xmpp') && buildConfig.auth.password
                    ? html`<button type="button" class="btn create" @click=${() => (this.way = 'register')}>${t('Create an account')}</button>`
                    : nothing}
                ${modules.backup
                    ? html`<button type="button" class="link restore" @click=${() => (this.way = 'restore')}>${t('Restore a backup')}</button>`
                    : nothing}
            </div>
            <footer>
                <a class="source" href="${SITE}/#source" target="_blank" rel="noopener noreferrer">${t('Don’t trust the words, read the code')}</a>
                <span class="version">another.im ${__APP_VERSION__}</span>
            </footer>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-welcome': AimWelcome;
    }
}
