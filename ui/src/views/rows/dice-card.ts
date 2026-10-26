import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Message } from '../../protocol/model.js';
import { diceValid } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';

/**
 * A die rolled into the chat (urn:tacky:dice:0, libtacky's content `dice`):
 * the emoji large, rolled in once with a short turn, and what it came up
 * with. In a gateway's chat the network rolls again and corrects the
 * message, so the value is the one the other side sees. A value out of the
 * die's range is drawn as the sender's words instead (message-row.ts).
 */
@customElement('aim-dice-card')
export class AimDiceCard extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            .dice {
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 2px 4px;
            }

            .emoji {
                display: inline-block;
                font-size: 48px;
                line-height: 1.1;
                animation: roll 600ms cubic-bezier(0.2, 0.8, 0.3, 1.2) both;
            }

            .value {
                min-width: 36px;
                padding: 2px 10px;
                border-radius: var(--radius-control);
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                color: var(--accent);
                font-size: 22px;
                font-weight: 700;
                text-align: center;
                font-variant-numeric: tabular-nums;
                animation: show 300ms 450ms ease-out both;
            }

            @keyframes roll {
                from {
                    transform: rotate(-200deg) scale(0.4);
                    opacity: 0;
                }
                to {
                    transform: none;
                    opacity: 1;
                }
            }

            @keyframes show {
                from {
                    opacity: 0;
                    transform: scale(0.6);
                }
                to {
                    opacity: 1;
                    transform: none;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .emoji,
                .value {
                    animation: none;
                }
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    override render() {
        const c = this.message?.content;
        if (c?.type !== 'dice') return nothing;
        const emoji = c.emoji ?? '';
        const value = Number(c.value);
        if (!diceValid(emoji, value)) return nothing;
        return html`<div class="dice" role="img" aria-label=${t('{emoji} came up {value}', { emoji, value })}>
            <span class="emoji" aria-hidden="true">${emoji}</span>
            <span class="value" aria-hidden="true">${value}</span>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-dice-card': AimDiceCard;
    }
}
