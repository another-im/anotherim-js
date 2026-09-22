import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { ConnState } from '../protocol/model.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './avatar.js';

/**
 * The account rail down the left edge, as `AccountRail.qml` has it: one badge
 * per account with its connection state as a dot, and a button to add another.
 *
 * The dot is the only place `conn <State>` is visible, so it must never be
 * stale: the state comes from the store, which re-reads on every `conn State`
 * frame, and `conn.pull` is what a user's "why am I offline" click asks.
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
                gap: 10px;
                width: var(--rail-width);
                flex: 0 0 auto;
                padding: 10px 0;
                background: var(--rail);
                border-right: var(--hairline-width) solid var(--hairline);
            }

            .slot {
                position: relative;
                width: 44px;
                height: 44px;
                border-radius: var(--radius-control);
                display: grid;
                place-items: center;
            }

            .slot:hover {
                background: var(--menu-hover);
            }

            .slot[aria-current='true'] {
                background: var(--selection);
            }

            .dot {
                position: absolute;
                right: 2px;
                bottom: 2px;
                width: 10px;
                height: 10px;
                border-radius: 50%;
                border: 2px solid var(--rail);
                background: var(--text-dim);
            }

            .dot--connected {
                background: var(--positive);
            }

            .dot--connecting,
            .dot--waiting {
                background: var(--warning);
            }

            .dot--disconnected {
                background: var(--negative);
            }

            .add {
                width: 44px;
                height: 44px;
                border-radius: var(--radius-control);
                border: 1px dashed var(--hairline);
                color: var(--text-dim);
                font-size: 22px;
                line-height: 1;
            }

            .add:hover {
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

    override render() {
        return html`
            ${this.accounts.map((acc) => this.#badge(acc))}
            <button class="add" title="Add an account" @click=${this.#add}>
                ${icon('add', 22)}<span class="sr-only">Add an account</span>
            </button>
            <span class="spacer"></span>
            <button class="add" title="Settings" @click=${this.#settings}>
                ${icon('moreHoriz', 22)}<span class="sr-only">Settings</span>
            </button>
        `;
    }

    #badge(acc: string) {
        const state = this.connState[acc] ?? 'disconnected';
        return html`<button
            class="slot"
            aria-current=${acc === this.active ? 'true' : 'false'}
            title=${`${acc} — ${state}`}
            @click=${() => this.#select(acc)}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                this.dispatchEvent(
                    new CustomEvent('account-menu', {
                        detail: { acc, x: e.clientX, y: e.clientY },
                        bubbles: true,
                        composed: true,
                    }),
                );
            }}
        >
            <aim-avatar style="--size:34px" .acc=${acc} .jid=${acc} .name=${shortJid(acc)}></aim-avatar>
            <span class="dot dot--${state}"></span>
            ${nothing}
        </button>`;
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
