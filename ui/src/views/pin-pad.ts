import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { holdSecure } from '../state/screen-protect.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The PIN's own screen (docs/android-pin.md): on top, in the calm part, what
 * it is about (`slot="title"`), the entered digits as dots and one line under
 * them (`slot="note"` for more); under it, in the thumb's reach, the round
 * keys, OK and the quiet links (`slot="under"`). The key in the lower left
 * corner is the owner's (`slot="corner"`: the fingerprint), backspace is in
 * the lower right one. It fills whatever holds it, with no measure taken from
 * the window (state/scale.ts); a phone on its side has the keys beside the rest.
 *
 * No text field, so no system keyboard, no autofill, no clipboard. OK, or
 * Enter on a keyboard, gives the PIN once (`pin-entered`, `detail.pin`) and
 * the pad forgets it. A screen reader hears how many digits are in, never
 * which. A key is lit while the finger is on it and not a moment longer,
 * and takes no focus from a tap. While a pad is on screen the Android window
 * is FLAG_SECURE (`holdSecure`).
 */
@customElement('aim-pin-pad')
export class AimPinPad extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                --key-max: 58px;
                --key-min: 48px;
                --gap: 10px;
                display: flex;
                flex: 1 0 auto;
                flex-direction: column;
                align-items: center;
                width: 100%;
                max-width: 360px;
                margin-inline: auto;
            }

            /* The words and the dots stand at a third of the free height and
               stay there: a line that comes under them takes the lower part. */
            .top {
                display: flex;
                flex: 1 0 auto;
                flex-direction: column;
                align-items: center;
                width: 100%;
                padding-bottom: 12px;
                text-align: center;
            }

            .top::before {
                flex: 1 1 0;
                content: '';
            }

            .head {
                display: grid;
                flex: 0 0 auto;
                justify-items: center;
                gap: 20px;
            }

            .dots {
                display: flex;
                justify-content: center;
                align-items: center;
                gap: 12px;
                min-height: 14px;
            }

            /* Seven and more on a narrow phone still in one row. */
            .dots.many {
                gap: 7px;
            }

            .dot {
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: color-mix(in srgb, var(--text-primary) 36%, transparent);
            }

            .dot.on {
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

            .lines {
                display: grid;
                flex: 2 1 0;
                align-content: start;
                gap: 4px;
                padding-top: 14px;
            }

            p {
                margin: 0;
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            p.error {
                color: var(--negative);
            }

            /* The countdown's width stays as its digits change. */
            p.hint {
                font-variant-numeric: tabular-nums;
            }

            .keys {
                display: grid;
                /* From their smallest the keys grow first, to their largest; the rest is the top's. */
                flex: 1000 0 calc(4 * var(--key-min) + 3 * var(--gap));
                max-height: calc(4 * var(--key-max) + 3 * var(--gap));
                grid-template-columns: repeat(3, minmax(var(--key-min), 88px));
                grid-auto-rows: minmax(var(--key-min), 1fr);
                gap: var(--gap) 4px;
                justify-content: center;
                width: 100%;
            }

            /* The whole cell takes the finger; the round ground in it is what is seen. */
            .key,
            ::slotted([slot='corner']) {
                position: relative;
                z-index: 0;
                display: grid;
                place-items: center;
                min-width: 0;
                padding: 0;
                border: none;
                background: none;
                color: var(--text-primary);
                font: inherit;
                font-size: 26px;
                line-height: 1;
                cursor: pointer;
                touch-action: manipulation;
                user-select: none;
                -webkit-user-select: none;
                -webkit-tap-highlight-color: transparent;
            }

            .key::before {
                position: absolute;
                z-index: -1;
                inset: 0;
                height: 100%;
                margin: auto;
                aspect-ratio: 1;
                border-radius: 50%;
                background: var(--field);
                content: '';
            }

            .key.back::before {
                background: none;
            }

            /* No :hover and no :active: an engine keeps both after the finger is gone. */
            .key.down::before {
                background: color-mix(in srgb, var(--text-primary) 22%, var(--field));
            }

            .key:focus-visible {
                outline: none;
            }

            .key:focus-visible::before {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }

            .key:disabled {
                cursor: default;
                opacity: 0.4;
            }

            .btn.ok {
                flex: 0 0 auto;
                width: 100%;
                max-width: 272px;
                min-height: 48px;
                margin-top: 14px;
                touch-action: manipulation;
            }

            /* Kept free where there is nothing under OK, so the keys stand where they stood on the step before. */
            .under {
                display: grid;
                flex: 0 0 auto;
                align-content: center;
                justify-items: center;
                width: 100%;
                min-height: 48px;
            }

            /* Little height: everything closer, the lines small. At the app's
               usual 125 % the smallest key is still 50 pixels of the screen. */
            @media (max-height: 640px) {
                :host {
                    --key-min: 40px;
                    --gap: 6px;
                }

                .top {
                    padding-bottom: 6px;
                }

                .head {
                    gap: 10px;
                }

                .lines {
                    gap: 0;
                    padding-top: 6px;
                    font-size: var(--font-size-small);
                }

                .btn.ok {
                    min-height: 40px;
                    margin-top: 8px;
                }

                .under {
                    min-height: 0;
                }
            }

            /* A phone on its side: the words, OK and the links beside the keys. */
            @media (max-height: 480px) and (orientation: landscape) {
                :host {
                    display: grid;
                    grid-template-columns: minmax(0, 1fr) auto;
                    grid-template-rows: minmax(min-content, 1fr) auto auto;
                    column-gap: 24px;
                    max-width: 640px;
                }

                .keys {
                    grid-area: 1 / 2 / 4 / 3;
                    grid-template-columns: repeat(3, 72px);
                    align-self: center;
                    height: 100%;
                }

                .lines {
                    flex-grow: 1;
                }

                .btn.ok {
                    justify-self: center;
                    margin-top: 0;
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
        if (changed.has('disabled') && this.disabled) {
            this.clear();
            // A key turned off under the finger may never hear it leave.
            for (const k of this.renderRoot.querySelectorAll('.down')) k.classList.remove('down');
        }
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
        // Going from key to key by the keyboard, Enter presses the key.
        if (e.key === 'Tab' || e.key.startsWith('Arrow')) this.#typed = false;
        if (/^[0-9]$/.test(e.key)) {
            this.#digit(e.key);
            this.#typed = true;
        } else if (e.key === 'Backspace') this.#back();
        // Enter on a button is that button's, but not on the first key, which Android's WebView focuses by itself at a keyboard's first press.
        else if (e.key === 'Enter' && !(at instanceof HTMLElement && at.matches(this.#typed ? 'button:not(.key), a' : 'button, a'))) this.#ok();
        else return;
        e.preventDefault();
    };

    /** The digits came from a keyboard: Enter is then OK's, wherever the engine put the focus. */
    #typed = false;
    /** The key whose touch was taken as the finger left it: its click, if one follows, is not a second press. */
    #taken: EventTarget | null = null;

    /** The key under a finger, lit by the page itself: `:active` lasts 150 ms and more after a short tap in Chromium. */
    #down = (e: PointerEvent) => {
        const key = e.currentTarget as HTMLElement;
        this.#taken = null;
        this.#typed = false;
        key.classList.add('down');
        // A touch belongs to its key wherever it goes; let go, a finger that slides off is heard to leave.
        if (key.hasPointerCapture?.(e.pointerId)) key.releasePointerCapture(e.pointerId);
    };
    #up = (e: PointerEvent) => (e.currentTarget as HTMLElement).classList.remove('down');
    /**
     * A touch presses as the finger leaves the key, not at the click: an
     * engine gives none for two thumbs of which one comes down before the
     * other is up, and a digit typed fast was lost.
     */
    #lift = (e: PointerEvent, press: () => void) => {
        const key = e.currentTarget as HTMLElement;
        const on = key.classList.contains('down');
        this.#up(e);
        if (!on || e.pointerType !== 'touch') return;
        this.#taken = key;
        press();
    };
    #click = (e: Event, press: () => void) => {
        const taken = this.#taken === e.currentTarget;
        this.#taken = null;
        if (!taken) press();
    };
    /** A tap leaves the focus where it was: the last key pressed is not marked. */
    #noFocus = (e: MouseEvent) => e.preventDefault();

    override render() {
        const button = (cls: string, name: string, off: boolean, press: () => void, face: unknown, digit?: string) =>
            html`<button
                type="button"
                class=${cls}
                data-key=${digit ?? nothing}
                aria-label=${name}
                ?disabled=${off}
                @pointerdown=${this.#down}
                @pointerup=${(e: PointerEvent) => this.#lift(e, press)}
                @pointercancel=${this.#up}
                @pointerleave=${this.#up}
                @mousedown=${this.#noFocus}
                @click=${(e: Event) => this.#click(e, press)}
            >
                ${face}
            </button>`;
        const key = (d: string) => button('key', d, this.disabled, () => this.#digit(d), d, d);
        const n = Math.max(this.min, this.count);
        const dots = Array.from({ length: n }, (_, i) => html`<span class="dot ${i < this.count ? 'on' : ''}"></span>`);
        return html`<div class="top">
                <div class="head">
                    <slot name="title"></slot>
                    <div class="dots ${n > 8 ? 'many' : ''} ${this.shaking ? 'shake' : ''}" aria-hidden="true" @animationend=${() => (this.shaking = false)}>${dots}</div>
                    <span class="sr-only entered" role="status">${tn('{n} digit entered', '{n} digits entered', this.count)}</span>
                </div>
                <div class="lines">
                    ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
                    ${this.hint ? html`<p class="hint">${this.hint}</p>` : nothing}
                    <slot name="note"></slot>
                </div>
            </div>
            <div class="keys">
                ${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(key)}
                <slot name="corner"><span></span></slot>
                ${key('0')} ${button('key back', t('Backspace'), this.disabled || !this.count, () => this.#back(), icon('backspace', 24))}
            </div>
            <button type="button" class="btn ok" aria-label=${t('OK')} ?disabled=${this.disabled || this.count < this.min} @mousedown=${this.#noFocus} @click=${() => this.#ok()}>${t('OK')}</button>
            <div class="under"><slot name="under"></slot></div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-pin-pad': AimPinPad;
    }
}
