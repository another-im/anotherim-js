import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ConnState } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { accountsState, stateText, stateTone, type AccountsState } from '../state/accounts.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import './avatar.js';

/**
 * The account rail down the left edge, as `AccountRail.qml` has it: one badge
 * per account with its connection state as a dot, and a button to add another.
 *
 * Everything in it is one 40px circle centred in the rail's column -- the
 * badges, the plus, and the "…" pinned to the foot -- with the same 8px
 * between them, so the column reads as one line of buttons rather than as
 * a badge, a box and a stray glyph.
 *
 * The dot is the only place `conn <State>` is visible, so it must never be
 * stale. With a `store` the rail follows `AccountsState` (`state/accounts.ts`):
 * enabled or not, sign-in and connection failures as states of their own,
 * and "checking" until the backend has said. The words go in the badge's
 * tooltip and the account menu's subtitle; the rail is too narrow for
 * `AccountRail.qml`'s label beside the badge. Without a store it falls back
 * to the bare `connState` map.
 */
@customElement('aim-account-rail')
export class AimAccountRail extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 8px;
                width: var(--rail-width);
                flex: 0 0 auto;
                padding: 12px 0;
                background: var(--rail);
                border-right: var(--hairline-width) solid var(--hairline);
            }

            /* One circle for everything in the rail. */
            .slot,
            .add,
            .more {
                position: relative;
                width: 40px;
                height: 40px;
                flex: 0 0 auto;
                border-radius: 50%;
                display: grid;
                place-items: center;
            }

            .slot aim-avatar {
                --size: 40px;
            }

            /* A ring around the badge rather than a tint behind it: the
               avatar fills the circle, so there is nothing to tint. */
            .slot:hover {
                box-shadow:
                    0 0 0 2px var(--rail),
                    0 0 0 4px var(--selection);
            }

            .slot[aria-current='true'] {
                box-shadow:
                    0 0 0 2px var(--rail),
                    0 0 0 4px var(--accent);
            }

            .dot {
                position: absolute;
                right: -1px;
                bottom: -1px;
                width: 12px;
                height: 12px;
                border-radius: 50%;
                border: 2px solid var(--rail);
                background: var(--text-dim);
            }

            .dot--good {
                background: var(--positive);
            }

            .dot--busy {
                background: var(--warning);
            }

            .dot--bad {
                background: var(--negative);
            }

            .slot.disabled aim-avatar {
                opacity: 0.45;
            }

            .add,
            .more {
                color: var(--text-dim);
            }

            .add {
                background: var(--field);
            }

            .add:hover,
            .more:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) accounts: string[] = [];

    @property({ type: String }) active = '';

    @property({ attribute: false }) connState: Record<string, ConnState> = {};

    @property({ attribute: false }) store: Store | null = null;

    @state() private rev = 0;

    #accounts: AccountsState | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#listen();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) this.#listen();
    }

    #listen() {
        this.#off?.();
        this.#off = undefined;
        this.#accounts = this.store ? accountsState(this.store) : null;
        this.#off = this.#accounts?.subscribe(() => this.rev++);
    }

    /** The words and the dot's tone for one account. */
    #status(acc: string): { label: string; tone: string; enabled: boolean } {
        const a = this.#accounts;
        if (!a) {
            const state = this.connState[acc] ?? '';
            return { label: stateText(state, true, true), tone: stateTone(state, true, true), enabled: true };
        }
        const [state, enabled, known] = [a.connState(acc), a.enabled(acc), a.known(acc)];
        return {
            label: stateText(state, enabled, known),
            tone: stateTone(state, enabled, known),
            enabled: enabled || !known,
        };
    }

    override render() {
        return html`
            ${this.accounts.map((acc) => this.#badge(acc))}
            <button class="add" title=${t('Add an account')} @click=${this.#add}>
                ${icon('add')}<span class="sr-only">${t('Add an account')}</span>
            </button>
            <span class="spacer"></span>
            <button class="more" title=${t('Settings')} @click=${this.#settings}>
                ${icon('moreHoriz')}<span class="sr-only">${t('Settings')}</span>
            </button>
        `;
    }

    #badge(acc: string) {
        const { label, tone, enabled } = this.#status(acc);
        return html`<button
            class="slot ${enabled ? '' : 'disabled'}"
            aria-current=${acc === this.active ? 'true' : 'false'}
            title=${`${acc} — ${label}`}
            @click=${(e: MouseEvent) => {
                // The badge already showing is the way to its menu without a
                // right button: AccountRail.qml's "Account actions".
                if (acc === this.active) {
                    const r = (e.currentTarget as Element).getBoundingClientRect();
                    this.#menu(acc, label, r.right + 4, r.top);
                } else {
                    this.#select(acc);
                }
            }}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                this.#menu(acc, label, e.clientX, e.clientY);
            }}
        >
            <aim-avatar .acc=${acc} .jid=${acc} .name=${shortJid(acc)}></aim-avatar>
            <span class="dot dot--${tone}"></span>
            ${nothing}
        </button>`;
    }

    #menu(acc: string, label: string, x: number, y: number) {
        this.dispatchEvent(
            new CustomEvent('account-menu', { detail: { acc, label, x, y }, bubbles: true, composed: true }),
        );
    }

    #select(acc: string) {
        this.dispatchEvent(new CustomEvent('select-account', { detail: { acc }, bubbles: true, composed: true }));
    }

    #add() {
        this.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
    }

    #settings(e: Event) {
        const r = (e.currentTarget as Element).getBoundingClientRect();
        this.dispatchEvent(
            new CustomEvent('open-settings', { detail: { x: r.right + 4, y: r.bottom - 8 }, bubbles: true, composed: true }),
        );
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-account-rail': AimAccountRail;
    }
}
