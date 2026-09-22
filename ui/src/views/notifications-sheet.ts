import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { Push, type PushState, type PushStatus } from '../state/push.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { TauriTransport } from '../protocol/tauri-transport.js';

/**
 * Notifications and push, per browser: whether this browser may show
 * notices, and whether each account's messages reach it while no tab is open.
 *
 * Asking for permission is a button, not something done at start: browsers
 * refuse a prompt that no click caused, and a prompt before the reader knows
 * what it is for is one they learn to dismiss.
 */

/** The page's one Push controller. */
export function pushOf(store: Store): Push {
    return store.feature('push', (s) => new Push(s));
}

const STATUS: Record<PushStatus, string> = {
    unsupported: 'Not available in this browser',
    denied: 'Blocked in the browser',
    off: 'Off',
    'no-service': 'Not offered by this server',
    working: 'Setting up…',
    on: 'On',
    error: 'Failed',
};

@customElement('aim-notifications-sheet')
export class AimNotificationsSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* The box is the <aim-sheet> inside, which is fixed to the window. */
            :host {
                display: contents;
            }

            section + section {
                margin-top: 20px;
            }

            h3 {
                margin: 0 0 6px;
                font-size: var(--font-size-small);
                text-transform: uppercase;
                letter-spacing: 0.04em;
                color: var(--text-dim);
            }

            p {
                margin: 0 0 10px;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            li {
                display: flex;
                align-items: baseline;
                gap: 12px;
                padding: 8px 0;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .acc {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .status--on {
                color: var(--positive);
            }

            .status--error,
            .status--denied {
                color: var(--negative);
            }

            .detail {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: normal;
            }

            .row {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private push!: PushState;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const push = pushOf(this.store);
        this.push = push.state;
        this.#off = push.subscribe((s) => (this.push = s));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const desktop = TauriTransport.available();
        return html`<aim-sheet heading="Notifications">
            ${desktop ? this.#desktop() : nothing}
            ${!desktop || this.push.permission !== 'unsupported' ? this.#browser() : this.#noDistributor()}
        </aim-sheet>`;
    }

    #desktop() {
        return html`<section>
            <p>
                New messages are announced by your desktop while another.im is running, one notice per
                conversation, and withdrawn once you have read them here or on another device.
            </p>
        </section>`;
    }

    /** The desktop without a UnifiedPush distributor: nothing wakes a closed app. */
    #noDistributor() {
        return html`<section>
            <h3>While another.im is closed</h3>
            <p>
                To hear about messages while the app is closed, install a UnifiedPush distributor — KUnifiedPush on
                KDE, or ntfy — and open this again.
            </p>
        </section>`;
    }

    #browser() {
        const p = this.push;
        const accounts = this.store.state.accounts;
        if (p.permission === 'unsupported') {
            return html`<section>
                <p>
                    This browser cannot show notifications for another.im${window.isSecureContext
                        ? ''
                        : ' on a page that is not served over https'}.
                </p>
            </section>`;
        }
        return html`<section>
                <h3>${TauriTransport.available() ? 'This device' : 'This browser'}</h3>
                ${p.permission === 'denied'
                    ? html`<p>
                          Notifications are blocked for this site. Allow them in the browser's site settings,
                          then come back here.
                      </p>`
                    : p.enabled && p.permission === 'granted'
                      ? html`<p>
                                New messages are announced while this page is open, and — where the server offers
                                it — while it is closed. Summaries are sealed to this browser: neither the push
                                service nor the browser's vendor can read them.
                            </p>
                            <div class="row">
                                <button class="btn btn--quiet" @click=${() => void pushOf(this.store).disable()}>
                                    Turn off
                                </button>
                            </div>`
                      : html`<p>Be told about new messages, including while this page is closed.</p>
                            <div class="row">
                                <button class="btn" @click=${() => void pushOf(this.store).enable(accounts)}>
                                    Turn on notifications
                                </button>
                            </div>`}
            </section>
            ${p.enabled && accounts.length
                ? html`<section>
                      <h3>While this page is closed</h3>
                      <ul>
                          ${accounts.map((acc) => {
                              const a = p.accounts[acc] ?? { status: 'off' as const, detail: '' };
                              return html`<li>
                                  <span class="acc"
                                      >${acc}${a.detail ? html`<span class="detail">${a.detail}</span>` : nothing}</span
                                  >
                                  <span class="status status--${a.status}">${STATUS[a.status]}</span>
                                  ${a.status === 'error' || a.status === 'no-service'
                                      ? html`<button class="btn btn--quiet" @click=${() => void pushOf(this.store).register(acc)}>
                                            Retry
                                        </button>`
                                      : nothing}
                              </li>`;
                          })}
                      </ul>
                  </section>`
                : nothing}`;
    }
}

registerSheet('notifications', (_props, { store }) => html`<aim-notifications-sheet .store=${store}></aim-notifications-sheet>`);

contribute('app', 60, (_ctx, store) => [
    { label: 'Notifications…', icon: 'volumeUp', run: () => store.ui.open('notifications') },
]);

declare global {
    interface HTMLElementTagNameMap {
        'aim-notifications-sheet': AimNotificationsSheet;
    }
}
