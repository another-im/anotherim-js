import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { PIN_LENGTH } from '../state/app-lock.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * Six dots over a numeric keypad: `PinPad.qml`. Fills from taps and from the
 * keyboard (digits, Backspace), and fires `completed` the moment the last
 * digit is in -- there is no OK button, as on the phone. A wrong answer
 * shakes the dots and empties them (`reject`).
 *
 * The keyboard is heard on the host, which takes focus, so the pad works
 * whether or not a key button has the focus.
 */
@customElement('aim-pin-pad')
export class AimPinPad extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                justify-items: center;
                gap: 24px;
                outline: none;
            }

            .dots {
                display: flex;
                gap: 14px;
            }

            .dots span {
                display: block;
                width: 14px;
                height: 14px;
                border-radius: 50%;
                border: 2px solid currentColor;
                opacity: 0.8;
            }

            .dots span.on {
                background: currentColor;
                opacity: 1;
            }

            .dots.shake {
                animation: shake 360ms;
            }

            @keyframes shake {
                0%,
                100% {
                    transform: translateX(0);
                }
                20%,
                60% {
                    transform: translateX(-8px);
                }
                40%,
                80% {
                    transform: translateX(8px);
                }
            }

            .keys {
                display: grid;
                grid-template-columns: repeat(3, 64px);
                gap: 14px;
            }

            .keys button {
                display: grid;
                place-items: center;
                width: 64px;
                height: 64px;
                border-radius: 50%;
                font-size: 24px;
                background: var(--field);
                color: inherit;
            }

            .keys button:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            .keys button:disabled {
                opacity: 0.4;
                cursor: default;
            }

            .keys .zero {
                grid-column: 2;
            }

            .keys .back {
                background: none;
            }
        `,
    ];

    @property({ type: Number }) length = PIN_LENGTH;

    /** Gates entry only, as the QML's `entryEnabled` (a wait is running, a check is out). */
    @property({ type: Boolean }) disabled = false;

    @state() private entry = '';
    @state() private shaking = false;

    override connectedCallback() {
        super.connectedCallback();
        if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
        this.addEventListener('keydown', this.#onKey);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.removeEventListener('keydown', this.#onKey);
    }

    reset(): void {
        this.entry = '';
    }

    reject(): void {
        this.entry = '';
        this.shaking = false;
        // Restarted on the next frame, so a second miss shakes again.
        requestAnimationFrame(() => (this.shaking = true));
        setTimeout(() => (this.shaking = false), 400);
    }

    override render() {
        const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
        return html`
            <div class="dots ${this.shaking ? 'shake' : ''}" aria-label=${t('{n} of {total} digits', { n: this.entry.length, total: this.length })}>
                ${Array.from({ length: this.length }, (_, i) => html`<span class=${i < this.entry.length ? 'on' : ''}></span>`)}
            </div>
            <div class="keys">
                ${digits.map(
                    (d) => html`<button type="button" tabindex="-1" ?disabled=${this.disabled} @click=${() => this.push(d)}>
                        ${d}
                    </button>`,
                )}
                <button
                    type="button"
                    class="zero"
                    tabindex="-1"
                    ?disabled=${this.disabled}
                    @click=${() => this.push('0')}
                >
                    0
                </button>
                <button type="button" class="back" tabindex="-1" title=${t('Backspace')} @click=${() => this.pop()}>
                    ${icon('backspace', 24)}<span class="sr-only">${t('Backspace')}</span>
                </button>
            </div>
        `;
    }

    push(digit: string): void {
        if (this.disabled || this.entry.length >= this.length) return;
        this.entry += digit;
        if (this.entry.length === this.length) {
            const pin = this.entry;
            this.dispatchEvent(new CustomEvent('completed', { detail: { pin }, bubbles: true, composed: true }));
        }
    }

    pop(): void {
        this.entry = this.entry.slice(0, -1);
    }

    #onKey = (e: KeyboardEvent) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (/^[0-9]$/.test(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            this.push(e.key);
        } else if (e.key === 'Backspace') {
            e.preventDefault();
            e.stopPropagation();
            this.pop();
        }
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-pin-pad': AimPinPad;
    }
}
