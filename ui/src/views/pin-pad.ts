import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { holdSecure } from '../state/screen-protect.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The PIN's own keypad (docs/android-pin.md): ten digits, a backspace and
 * OK, the entered digits as dots. No text field, so no system keyboard, no
 * autofill, no clipboard. OK, or Enter on a keyboard, gives the PIN once
 * (`pin-entered`, `detail.pin`) and the pad forgets it. A screen reader
 * hears how many digits are in, never which. While a pad is on screen the
 * Android window is FLAG_SECURE (`holdSecure`).
 */
@customElement('aim-pin-pad')
export class AimPinPad extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                justify-items: center;
                gap: 12px;
            }

            .head {
                display: grid;
                justify-items: center;
                gap: 8px;
                text-align: center;
            }

            .dots {
                display: flex;
                justify-content: center;
                gap: 10px;
                min-height: 14px;
                align-items: center;
            }

            .dot {
                width: 12px;
                height: 12px;
                border: 1px solid var(--text-dim);
                border-radius: 50%;
            }

            .dot.on {
                border-color: var(--accent);
                background: var(--accent);
            }

            .dots.shake {
                animation: shake 320ms;
            }

            @keyframes shake {
                20%,
                60% {
                    transform: translateX(-8px);
                }
                40%,
                80% {
                    transform: translateX(8px);
                }
            }

            p {
                margin: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            /* Always a line high, so the keys do not move under the finger. */
            .lines {
                display: grid;
                gap: 2px;
                align-content: center;
                min-height: 1.5em;
            }

            p.error {
                color: var(--negative);
            }

            .keys {
                display: grid;
                grid-template-columns: repeat(3, minmax(48px, 76px));
                gap: 8px;
                justify-content: center;
            }

            .key {
                display: grid;
                place-items: center;
                height: 52px;
                padding: 0;
                border: none;
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                font-size: 22px;
                cursor: pointer;
                touch-action: manipulation;
                user-select: none;
                -webkit-user-select: none;
                -webkit-tap-highlight-color: transparent;
            }

            .key:active:not(:disabled) {
                background: var(--hover2);
            }

            .key:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .key.back {
                background: none;
            }

            .key.ok {
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font-size: var(--font-size);
                font-weight: 600;
            }

            .key:disabled {
                cursor: default;
                opacity: 0.45;
            }

            /* A phone on its side: the dots beside the keys. */
            @media (max-height: 480px) and (orientation: landscape) {
                :host {
                    grid-template-columns: minmax(0, 1fr) auto;
                    align-items: center;
                }

                .keys {
                    gap: 6px;
                }

                .key {
                    height: 48px;
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .dots.shake {
                    animation: none;
                }
            }
        `,
    ];

    @property({ type: Number }) min = 6;
    @property({ type: Number }) max = 12;
    @property({ type: Boolean }) disabled = false;
    /** What went wrong, one line; the dots shake as it comes. */
    @property({ type: String }) error = '';
    /** A quiet line: the length, the wait. */
    @property({ type: String }) hint = '';

    @state() private count = 0;
    @state() private shaking = false;

    /** The digits so far; gone as they are given, and with the element. */
    #digits = '';
    #release: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#release = holdSecure();
        window.addEventListener('keydown', this.#onKey);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#release?.();
        this.#release = undefined;
        window.removeEventListener('keydown', this.#onKey);
        this.clear();
    }

    /** Forget what was entered. */
    clear() {
        this.#digits = '';
        this.count = 0;
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('error') && this.error) this.shaking = true;
        if (changed.has('disabled') && this.disabled) this.clear();
    }

    #digit(d: string) {
        if (this.disabled || this.#digits.length >= this.max) return;
        this.#digits += d;
        this.count = this.#digits.length;
        this.dispatchEvent(new CustomEvent('pin-typing'));
    }

    #back() {
        if (this.disabled) return;
        this.#digits = this.#digits.slice(0, -1);
        this.count = this.#digits.length;
    }

    #ok() {
        if (this.disabled || this.#digits.length < this.min) return;
        const pin = this.#digits;
        this.clear();
        this.dispatchEvent(new CustomEvent<{ pin: string }>('pin-entered', { detail: { pin } }));
    }

    /** Behind a dialog or another sheet (modal-layer.ts): its keys are not ours. */
    #behind(): boolean {
        for (let n: Node | null = this; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) {
            if (n instanceof HTMLElement && n.hasAttribute('inert')) return true;
        }
        return false;
    }

    #onKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || this.disabled || this.#behind()) return;
        const at = e.composedPath()[0];
        if (at instanceof HTMLElement && at.matches('input, textarea, select, [contenteditable]')) return;
        if (/^[0-9]$/.test(e.key)) this.#digit(e.key);
        else if (e.key === 'Backspace') this.#back();
        // Enter on a button is that button's.
        else if (e.key === 'Enter' && !(at instanceof HTMLElement && at.matches('button, a'))) this.#ok();
        else return;
        e.preventDefault();
    };

    override render() {
        const key = (d: string) =>
            html`<button type="button" class="key" data-key=${d} aria-label=${d} ?disabled=${this.disabled} @click=${() => this.#digit(d)}>${d}</button>`;
        const dots = Array.from({ length: Math.max(this.min, this.count) }, (_, i) => html`<span class="dot ${i < this.count ? 'on' : ''}"></span>`);
        return html`<div class="head">
                <div class="dots ${this.shaking ? 'shake' : ''}" aria-hidden="true" @animationend=${() => (this.shaking = false)}>${dots}</div>
                <span class="sr-only entered" role="status">${tn('{n} digit entered', '{n} digits entered', this.count)}</span>
                <div class="lines">
                    ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
                    ${this.hint ? html`<p class="hint">${this.hint}</p>` : nothing}
                </div>
            </div>
            <div class="keys">
                ${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(key)}
                <button type="button" class="key back" aria-label=${t('Backspace')} ?disabled=${this.disabled || !this.count} @click=${() => this.#back()}>
                    ${icon('backspace', 24)}
                </button>
                ${key('0')}
                <button type="button" class="key ok" aria-label=${t('OK')} ?disabled=${this.disabled || this.count < this.min} @click=${() => this.#ok()}>${t('OK')}</button>
            </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-pin-pad': AimPinPad;
    }
}
