import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { connectivity, type Connectivity, type Trouble } from '../state/connectivity.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import './relink-sheet.js';
// The menus' Offline mode switch registers itself with the bubble that tells of it.
import './offline-menu.js';
import { offlineMode } from '../state/offline.js';

/**
 * The small bubble in the bottom-right corner while an account is not
 * simply online: "Reconnecting in 5 s" counting down, with a "Retry now"
 * that ends the wait; "Connecting…" once a connect has dragged on; "No
 * network", grey and still, while the host says there is none (nothing to
 * count down, nothing to retry: the network's return does it); "Sign-in
 * failed" for a refused password -- or, for an account linked by a code
 * whose token the server refused (`relink`), that the device must be
 * linked again, with "Link this device again" opening the sheet that takes
 * a new code (`relink-sheet.ts`). `ConnectionNotice.qml` in the Qt client.
 * Nothing at all while every enabled account is connected -- the rail's
 * dots carry the quiet state. While offline mode is on (state/offline.ts)
 * it says so instead, grey and still, from the start and for as long as it
 * lasts, with "Go online", which turns it off.
 */
@customElement('aim-connection-notice')
export class AimConnectionNotice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                right: 16px;
                bottom: 16px;
                z-index: 44;
                max-width: min(380px, calc(100% - 32px));
            }

            .bubble {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 12px 8px 14px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: 1px solid var(--warning);
                box-shadow: var(--shadow-raised);
                font-size: 13px;
                color: var(--text-primary);
            }

            .bubble.refused {
                border-color: var(--negative);
            }

            .bubble.offline {
                border-color: var(--text-dim);
            }

            .dot {
                flex: none;
                width: 9px;
                height: 9px;
                border-radius: 50%;
                background: var(--warning);
                animation: pulse 1.2s ease-in-out infinite;
            }

            .refused .dot {
                background: var(--negative);
                animation: none;
            }

            .offline .dot {
                background: var(--text-dim);
                animation: none;
            }

            @keyframes pulse {
                0%,
                100% {
                    opacity: 1;
                }
                50% {
                    opacity: 0.35;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .dot {
                    animation: none;
                }
            }

            .words {
                display: flex;
                flex-direction: column;
                min-width: 0;
            }

            .account {
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            button.retry {
                flex: none;
                padding: 4px 10px;
                border-radius: var(--radius-card);
                border: 1px solid var(--accent);
                color: var(--accent);
                background: transparent;
                font-size: 12px;
                cursor: pointer;
            }

            button.retry:hover {
                background: var(--menu-hover);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #conn: Connectivity | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#conn = connectivity(this.store);
        this.#off = this.#conn.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate() {
        this.hidden = !this.#conn?.trouble;
    }

    /** The bubble's main line, as the Qt notice words it. */
    static text(trouble: Trouble): string {
        switch (trouble.kind) {
            case 'reconnecting':
                return trouble.seconds > 0
                    ? tn('Reconnecting in {n} second…', 'Reconnecting in {n} seconds…', trouble.seconds)
                    : t('Reconnecting…');
            case 'connecting':
                return trouble.attempt > 0 ? t('Reconnecting…') : t('Connecting…');
            case 'offline':
                return t('No network');
            case 'auth-error':
                return trouble.relink ? t('This device needs to be linked again') : t('Sign-in failed');
            case 'offline-mode':
                return t('Offline mode');
        }
    }

    override render() {
        const trouble = this.#conn?.trouble ?? null;
        if (!trouble) return nothing;
        const refused = trouble.kind === 'auth-error';
        const held = trouble.kind === 'offline-mode';
        const offline = trouble.kind === 'offline' || held;
        // Past one account the bubble says which; with one, the reader knows.
        // Offline mode is every account's: no account named, its consequence instead.
        const named = !held && ((this.#conn?.accountsSeen ?? 0) > 1 || trouble.count > 1);
        const more = trouble.count - 1;
        return html`<div
            class="bubble ${refused ? 'refused' : offline ? 'offline' : ''}"
            role="status"
            aria-live="polite"
            title=${trouble.error}
        >
            <span class="dot"></span>
            <span class="words">
                <span class="line">${AimConnectionNotice.text(trouble)}</span>
                ${named
                    ? html`<span class="account"
                          >${more > 0
                              ? tn('{account} and {n} more', '{account} and {n} more', more, {
                                    account: shortJid(trouble.acc),
                                })
                              : shortJid(trouble.acc)}</span
                      >`
                    : nothing}
                ${held ? html`<span class="account">${t('Nothing is sent or received.')}</span>` : nothing}
            </span>
            ${held
                ? html`<button type="button" class="retry go-online" @click=${() => offlineMode(this.store).setOffline(false)}>
                      ${t('Go online')}
                  </button>`
                : nothing}
            ${trouble.kind === 'reconnecting'
                ? html`<button type="button" class="retry" @click=${() => this.#conn?.retryNow(trouble.acc)}>
                      ${t('Retry now')}
                  </button>`
                : nothing}
            ${trouble.kind === 'auth-error' && trouble.relink
                ? html`<button
                      type="button"
                      class="retry relink"
                      @click=${() => this.store.ui.open('relink-device', { acc: trouble.acc })}
                  >
                      ${t('Link this device again')}
                  </button>`
                : nothing}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-connection-notice': AimConnectionNotice;
    }
}
