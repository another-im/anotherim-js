import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { deliveryOf, type Delivery } from '../state/delivery.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * The warning at the top of the chat list while messages may not arrive
 * (`state/delivery.ts`: the path is `none`, or a background the system may
 * still stop, or notices are not allowed): one line, "Fix…" opens the
 * delivery step, the cross closes the banner for this page's life. Nothing
 * while the answer is good or still being found. Over one account's list
 * (`acc`) it warns for this device's reasons and that account's own push
 * registration, not another account's (`Delivery.warnsFor`).
 */
@customElement('aim-delivery-banner')
export class AimDeliveryBanner extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            :host([hidden]) {
                display: none;
            }

            .banner {
                display: flex;
                align-items: center;
                gap: 10px;
                margin: 8px var(--list-gutter, 12px) 4px;
                padding: 8px 8px 8px 12px;
                border-radius: var(--radius-card);
                background: var(--surface);
                border: 1px solid var(--warning);
                font-size: var(--font-size-small);
                color: var(--text-primary);
            }

            .text {
                flex: 1;
                min-width: 0;
                line-height: 1.35;
            }

            button.fix {
                flex: none;
                padding: 4px 10px;
                border-radius: var(--radius-card);
                border: 1px solid var(--accent);
                color: var(--accent);
                background: transparent;
                font: inherit;
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            button.fix:hover {
                background: var(--menu-hover);
            }

            button.dismiss {
                flex: none;
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: transparent;
                color: var(--text-dim);
                cursor: pointer;
            }

            button.dismiss:hover {
                background: var(--menu-hover);
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    /** The account whose chat list this is; empty for a list of several. */
    @property({ type: String }) acc = '';

    @state() private rev = 0;

    #delivery: Delivery | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        if (this.store) {
            this.#delivery = deliveryOf(this.store);
            this.#off = this.#delivery.subscribe(() => this.rev++);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#delivery = null;
    }

    /** Whether the banner has something to say right now. */
    get showing(): boolean {
        const d = this.#delivery;
        return !!d && d.warnsFor(this.acc) && !d.dismissed;
    }

    override willUpdate() {
        this.hidden = !this.showing;
    }

    override render() {
        if (!this.showing) return nothing;
        return html`<div class="banner" role="status">
            <span class="text">${t('Messages may not arrive while another.im is closed.')}</span>
            <button type="button" class="fix" @click=${() => this.store?.ui.open('delivery')}>${t('Fix')}</button>
            <button type="button" class="dismiss" title=${t('Dismiss')} aria-label=${t('Dismiss')} @click=${() => this.#delivery?.dismiss()}>
                ${icon('close', 16)}
            </button>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-delivery-banner': AimDeliveryBanner;
    }
}
