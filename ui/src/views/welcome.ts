import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import { encryptionOffer, type EncryptionOffer } from '../state/encryption-offer.js';
import { sharedStyles } from './shared-styles.js';
import { t } from '../i18n/index.js';
import logo from './anotherim-logo.svg';
import './signin-card.js';
import './encryption-offer.js';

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
 * The first thing on screen: the brand while the backend boots, then the
 * sign-in card (`<aim-signin-card>`: the address and OAuth first, the QR
 * code, the restore of a backup, the options, the provider and the sign-up,
 * each a screen of the card) for a store that lists no account, and gone the
 * moment one connects. The host keeps it up while a sign-in it started is
 * being watched (`sign-in-pending`), so the card can show the outcome.
 *
 * In the theme in force (2026-10-12: the welcome screen kept
 * WelcomeScreen.qml's blue gradient whatever the palette): the theme's
 * background with a soft light of the accent, the logo on an accent tile,
 * the words in the theme's ink, the card a surface. Narrow, one column; wide
 * (a desktop window), the brand on the left and the card on the right.
 *
 * On a first start where the device can hold the store's key in hardware,
 * the card is preceded by the offer to encrypt the store
 * (`<aim-encryption-offer>`, `state/encryption-offer.ts`).
 *
 * The card's screens end in events the shell handles, bubbling and composed
 * through this element: `qr-login`, `invite`, `restore-backup` (with `busy`
 * and `restoreError` reporting back), and the sign-in's own.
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
                    radial-gradient(ellipse 110% 60% at 50% -12%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 70%),
                    radial-gradient(ellipse 70% 50% at 100% 110%, color-mix(in srgb, var(--accent2) 12%, transparent), transparent 70%),
                    var(--background);
                color: var(--text-primary);
            }

            .safe {
                position: relative;
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                grid-template-rows: auto auto 1fr auto;
                justify-items: center;
                min-height: 100%;
                padding: max(16px, env(safe-area-inset-top)) var(--gutter) max(20px, env(safe-area-inset-bottom));
                box-sizing: border-box;
            }

            .brand {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 10px;
                margin-top: 6vh;
                transition: margin-top 420ms ease-in-out;
            }

            :host([phase='boot']) .brand {
                margin-top: calc(50vh - 150px);
            }

            /* The silver logo on a tile of the accent, so it stands on Day's
               white as on Night's black. */
            .tile {
                display: grid;
                place-items: center;
                width: min(28vw, 96px);
                aspect-ratio: 1;
                border-radius: 26%;
                background: linear-gradient(160deg, var(--accent2), var(--accent-deep));
                box-shadow: 0 6px 24px color-mix(in srgb, var(--accent) 35%, transparent);
                transition: width 420ms ease-in-out;
                animation: breathe 700ms ease-out both;
            }

            :host([phase='boot']) .tile {
                width: min(42vw, 160px);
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
                font-family:
                    'PT Sans Narrow', 'Roboto Condensed', 'Noto Sans Display Condensed', 'DejaVu Sans Condensed', 'Liberation Sans Narrow',
                    sans-serif;
                font-stretch: condensed;
                font-weight: 700;
                font-size: 20px;
                letter-spacing: 0.5px;
            }

            :host([phase='boot']) .wordmark {
                font-size: 26px;
            }

            .tagline {
                margin: 4px 0 0;
                max-width: 340px;
                text-align: center;
                font-size: 15px;
                line-height: 1.4;
                color: var(--text-dim);
            }

            .card {
                width: min(420px, 100%);
                margin-top: 20px;
                padding: 20px;
                box-sizing: border-box;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
                box-shadow: var(--shadow-raised);
            }

            footer {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 6px;
                margin-top: 24px;
                font-size: 12px;
                color: var(--text-dim);
            }

            footer nav {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px 18px;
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

            /* A phone: the card is the screen's, edge to edge inside the gutter. */
            @media (max-width: 480px) {
                .brand {
                    margin-top: 3vh;
                }

                .card {
                    padding: 16px;
                    box-shadow: none;
                }
            }

            /* A desktop window: the brand on the left, the card on the right. */
            @media (min-width: 860px) and (min-height: 520px) {
                :host(:not([phase='boot'])) .safe {
                    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
                    grid-template-rows: 1fr auto;
                    column-gap: 48px;
                    align-items: center;
                }

                /* Level with a short card, and kept in view beside a long one
                   (a server's registration form) as it scrolls. */
                :host(:not([phase='boot'])) .brand {
                    grid-column: 1;
                    grid-row: 1;
                    justify-self: end;
                    align-self: start;
                    position: sticky;
                    top: max(24px, calc(50vh - 170px));
                    margin-top: 0;
                    max-width: 360px;
                }

                :host(:not([phase='boot'])) .tile {
                    width: 120px;
                }

                :host(:not([phase='boot'])) .wordmark {
                    font-size: 28px;
                }

                :host(:not([phase='boot'])) .card {
                    grid-column: 2;
                    grid-row: 1;
                    justify-self: start;
                    margin: 24px 0;
                }

                :host(:not([phase='boot'])) footer {
                    grid-column: 1 / -1;
                    grid-row: 2;
                }

                .grow {
                    display: none;
                }
            }
        `,
    ];

    /** The store, handed to the card; without one the card only draws. */
    @property({ attribute: false }) store: Store | null = null;
    /** boot: the brand alone; signin: the card; the host takes the element down for `done`. */
    @property({ type: String, reflect: true }) phase: WelcomePhase = 'signin';
    /** What the last restore was refused for, in the backend's words; set by the owner. */
    @property({ type: String }) restoreError = '';
    /** True while a restore is running. */
    @property({ type: Boolean }) busy = false;

    #offer: EncryptionOffer | null = null;
    #offOffer: (() => void) | undefined;
    #offStore: (() => void) | undefined;

    override willUpdate() {
        if (this.store && !this.#offer) {
            this.#offer = encryptionOffer(this.store);
            this.#offOffer = this.#offer.subscribe(() => this.requestUpdate());
            this.#offStore = this.store.subscribe(() => this.requestUpdate());
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offOffer?.();
        this.#offStore?.();
        this.#offOffer = this.#offStore = undefined;
        this.#offer = null;
    }

    override render() {
        const boot = this.phase === 'boot';
        const offer = this.#offer?.visible ? this.#offer : null;
        return html`<div class="safe" role="region" aria-label=${t('Welcome')}>
            <div class="brand">
                <div class="tile"><img src=${logo} alt="" /></div>
                <p class="wordmark">another.im</p>
                ${boot ? nothing : html`<p class="tagline">${t('Messaging with the people you know, on servers no one owns.')}</p>`}
            </div>
            ${boot
                ? nothing
                : html`<div class="card">
                          ${offer
                              ? html`<aim-encryption-offer .offer=${offer}></aim-encryption-offer>`
                              : html`<aim-signin-card
                                    .store=${this.store}
                                    .restoreError=${this.restoreError}
                                    ?restoreBusy=${this.busy}
                                ></aim-signin-card>`}
                      </div>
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
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-welcome': AimWelcome;
    }
}
