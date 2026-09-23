import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { AppState, Store } from '../../state/store.js';
import { ssoLogin, type SsoLogin } from '../../state/sso.js';
import { sharedStyles } from '../shared-styles.js';
import logo from './anotherim-logo.svg';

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

/**
 * The first thing on screen in the Estonian edition: `WelcomeScreen.qml`.
 * The boot picture while the backend comes up, the sign-in choices while
 * there is no account -- "Sign in with Estonian ID" leading, "Use an XMPP
 * account" beside it -- and gone the moment an account exists.
 *
 * The picture is the Estonian state app's boot screen with our logo where
 * its three lions were (another-im-qt docs/android-features.md §2): a
 * diagonal gradient from #014C8A at the top left to #00294C at the bottom
 * right, with a slow light drifting through it. Qt blends two axis-aligned
 * gradients half and half to get a colour linear in (x/w + y/h)/2; CSS's
 * `to bottom right` is that line exactly, since it puts the other two corners
 * on the midpoint.
 */
@customElement('aim-welcome')
export class AimWelcome extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                --welcome-start: #014c8a;
                --welcome-end: #00294c;
                --welcome-ink: #eeeeee;
                position: fixed;
                inset: 0;
                /* Over the panes and the banner, under every sheet and the app lock. */
                z-index: 8;
                display: block;
                overflow: hidden;
                background: linear-gradient(to bottom right, var(--welcome-start), var(--welcome-end));
                color: var(--welcome-ink);
            }

            /*
             * The light: a soft radial glow that wanders slowly. Faint on
             * purpose -- it is what keeps the picture from reading as a flat
             * fill, not a feature. A transform, so it costs no repaint.
             */
            .glow {
                position: absolute;
                left: -40%;
                top: -40%;
                width: 180%;
                height: 180%;
                background: radial-gradient(
                    circle at 38% 36%,
                    rgb(255 255 255 / 20%) 0,
                    rgb(255 255 255 / 4%) 30%,
                    rgb(255 255 255 / 0%) 55%
                );
                animation: drift 28s ease-in-out infinite alternate;
                pointer-events: none;
            }

            @keyframes drift {
                from {
                    transform: translate(0, 0);
                }
                50% {
                    transform: translate(25%, 18%);
                }
                to {
                    transform: translate(-8%, 6%);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .glow {
                    animation: none;
                }
            }

            .safe {
                position: relative;
                display: flex;
                flex-direction: column;
                align-items: center;
                height: 100%;
                padding: max(24px, env(safe-area-inset-top)) 24px max(28px, env(safe-area-inset-bottom));
                box-sizing: border-box;
            }

            .brand {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 10px;
                margin-top: 12vh;
                flex: 0 0 auto;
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

            /*
             * A narrow bold face under the mark, from what the system has:
             * the same preference list WelcomeScreen.qml walks, with no
             * font bundled for one word.
             */
            .wordmark {
                margin: 0;
                font-family: 'PT Sans Narrow', 'Roboto Condensed', 'Noto Sans Display Condensed', 'DejaVu Sans Condensed',
                    'Liberation Sans Narrow', sans-serif;
                font-stretch: condensed;
                font-weight: 700;
                font-size: 19px;
                letter-spacing: 0.5px;
            }

            :host([phase='boot']) .wordmark {
                font-size: 26px;
            }

            .signin {
                display: flex;
                flex-direction: column;
                flex: 1;
                gap: 12px;
                width: min(100%, 360px);
                margin-top: 36px;
                min-height: 0;
            }

            .blurb {
                margin: 0;
                font-size: 15px;
                text-align: center;
                opacity: 0.9;
            }

            .grow {
                flex: 1;
            }

            .status {
                margin: 0;
                font-size: 13px;
                text-align: center;
            }

            .status.error {
                color: #ffd0c8;
            }

            .again {
                align-self: center;
                padding: 0;
                border: 0;
                background: none;
                color: var(--welcome-ink);
                font: inherit;
                font-size: 12px;
                text-decoration: underline;
                cursor: pointer;
            }

            .caption {
                margin: -6px 0 0;
                font-size: var(--font-size-small);
                text-align: center;
                opacity: 0.7;
            }

            /* WelcomeScreen.qml's WelcomeButton: a pill, filled when it leads. */
            .wb {
                display: block;
                width: 100%;
                height: 52px;
                padding: 0 20px;
                border-radius: 26px;
                border: 1.5px solid var(--welcome-ink);
                background: transparent;
                color: var(--welcome-ink);
                font: inherit;
                font-size: 15px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                cursor: pointer;
            }

            .wb.primary {
                border-color: transparent;
                background: var(--welcome-ink);
                color: var(--welcome-end);
                font-weight: 700;
            }

            .wb:hover {
                opacity: 0.92;
            }

            .wb:active {
                opacity: 0.8;
            }

            .wb:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .wb:focus-visible,
            .again:focus-visible {
                outline: 2px solid var(--welcome-ink);
                outline-offset: 2px;
            }

            @media (max-height: 560px) {
                .brand {
                    margin-top: 6vh;
                }

                .signin {
                    margin-top: 16px;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ reflect: true }) phase: WelcomePhase = 'boot';

    /** The JID and password sheet, which lives in the shell. */
    @property({ attribute: false }) openAddAccount: () => void = () => undefined;

    @state() private rev = 0;

    #sso: SsoLogin | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#sso = ssoLogin(this.store);
        this.#off = this.#sso.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        return html`<div class="glow"></div>
            <div class="safe">
                <div class="brand">
                    <img src=${logo} alt="" width="220" height="201" />
                    <p class="wordmark">another.im</p>
                </div>
                ${this.phase === 'signin' ? this.#signin() : nothing}
            </div>`;
    }

    #signin() {
        const sso = this.#sso!;
        const busy = sso.busy;
        let status = '';
        if (sso.stage === 'browser') status = 'Finish signing in in your browser, then come back here.';
        else if (sso.stage === 'exchanging') status = 'Setting up your account…';
        else if (sso.stage === 'error') status = sso.error;
        return html`<div class="signin">
            <p class="blurb">Messaging with the people you know, on servers no one owns.</p>
            <div class="grow"></div>
            ${status
                ? html`<p class="status ${sso.stage === 'error' ? 'error' : ''}" role="status">${status}</p>`
                : nothing}
            ${sso.canReopen
                ? html`<button type="button" class="again" @click=${() => sso.reopen()}>
                      Open the sign-in page again
                  </button>`
                : nothing}
            <button type="button" class="wb primary sso" ?disabled=${busy} @click=${() => void sso.start()}>
                Sign in with Estonian ID
            </button>
            <p class="caption">Mobile-ID, Smart-ID or ID-card, through the state's own sign-in page.</p>
            ${busy
                ? html`<button type="button" class="wb cancel" @click=${() => sso.cancel()}>Cancel</button>`
                : html`<button type="button" class="wb xmpp" @click=${() => this.openAddAccount()}>
                      Use an XMPP account
                  </button>`}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-welcome': AimWelcome;
    }
}
