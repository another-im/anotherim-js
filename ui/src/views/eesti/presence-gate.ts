import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { sharedStyles } from '../shared-styles.js';
import { t } from '../../i18n/index.js';

/**
 * In place of the composer while they have not let us in: `ChatPage.qml`'s
 * `presenceGate` Rectangle, a line and "Send request". What it says and
 * whether it may ask are its owner's (`state/presence-gate.ts`); it only
 * fires `request-presence`.
 */
@customElement('aim-presence-gate')
export class AimPresenceGate extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* The composer's bar, so the page does not jump when one replaces the other. */
            :host {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 12px 12px 12px var(--gutter);
                background: var(--surface);
                border-top: var(--hairline-width) solid var(--hairline);
            }

            p {
                flex: 1;
                min-width: 0;
                margin: 0;
                color: var(--text-dim);
                font-size: 13px;
                overflow-wrap: anywhere;
            }

            .btn {
                flex: 0 0 auto;
            }
        `,
    ];

    @property({ type: String }) text = '';

    /** False while our request is out: there is nothing more to ask. */
    @property({ type: Boolean }) canAsk = false;

    override render() {
        return html`<p class="text" role="status">${this.text}</p>
            ${this.canAsk
                ? html`<button
                      type="button"
                      class="btn ask"
                      @click=${() =>
                          this.dispatchEvent(new CustomEvent('request-presence', { bubbles: true, composed: true }))}
                  >
                      ${t('Send request')}
                  </button>`
                : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-presence-gate': AimPresenceGate;
    }
}
