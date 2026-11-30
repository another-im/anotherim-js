import { LitElement, css } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { cssPerWindowPx } from '../state/scale.js';

/**
 * The draggable left edge of a column docked at the window's right (the XML
 * console's, views/app-shell.ts; the right column's; views/attached-columns.ts):
 * dragging it left widens the column. It does not size anything itself --
 * it fires `resize-column` with the width asked for, kept within `min` and
 * `max`, and its owner sets it; a double-click fires `reset-column`, for
 * the column's own width again. Arrow keys move it by 16px, as the chat
 * list's divider (pane-divider.ts). With `grows="right"` it is the right
 * edge of something at the left (the drawer), which dragging right widens.
 */
@customElement('aim-column-divider')
export class AimColumnDivider extends LitElement {
    static override styles = css`
        :host {
            display: block;
            flex: 0 0 auto;
            width: 7px;
            margin: 0 -3px;
            position: relative;
            z-index: 2;
            cursor: col-resize;
            touch-action: none;
        }

        :host(:hover),
        :host(.dragging),
        :host(:focus-visible) {
            background: var(--selection);
            outline: none;
        }
    `;

    /** The column's width now, in the shell's CSS pixels. */
    @property({ type: Number }) width = 0;
    @property({ type: Number }) min = 0;
    @property({ type: Number }) max = Infinity;
    /** The separator's name for a screen reader. */
    @property({ type: String }) label = '';
    /** Which way a drag widens: `left` for a column at the right, `right` for one at the left. */
    @property({ type: String }) grows: 'left' | 'right' = 'left';

    #startX = 0;
    #startWidth = 0;
    /** CSS pixels per window pixel while a drag lasts, signed by the way it widens. */
    #k = 1;

    override connectedCallback() {
        super.connectedCallback();
        this.tabIndex = 0;
        this.setAttribute('role', 'separator');
        this.setAttribute('aria-orientation', 'vertical');
        this.addEventListener('pointerdown', this.#down);
        this.addEventListener('keydown', this.#key);
        this.addEventListener('dblclick', this.#reset);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.removeEventListener('pointerdown', this.#down);
        this.removeEventListener('keydown', this.#key);
        this.removeEventListener('dblclick', this.#reset);
    }

    /** +1 when moving the pointer right widens, -1 when left does (in a right-to-left page the other way). */
    #sign(): number {
        const rtl = getComputedStyle(this).direction === 'rtl';
        return (this.grows === 'right') !== rtl ? 1 : -1;
    }

    #reset = () => {
        this.dispatchEvent(new CustomEvent('reset-column', { bubbles: true, composed: true }));
    };

    override updated() {
        this.setAttribute('aria-label', this.label);
        this.setAttribute('aria-valuenow', String(Math.round(this.width)));
    }

    #ask(px: number): number {
        const w = Math.round(Math.max(this.min, Math.min(px, this.max)));
        this.dispatchEvent(new CustomEvent('resize-column', { detail: { width: w }, bubbles: true, composed: true }));
        return w;
    }

    #down = (e: PointerEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        this.#startX = e.clientX;
        this.#startWidth = this.width;
        this.#k = cssPerWindowPx(this) * this.#sign();
        this.classList.add('dragging');
        this.setPointerCapture?.(e.pointerId);
        this.addEventListener('pointermove', this.#move);
        this.addEventListener('pointerup', this.#up);
        this.addEventListener('pointercancel', this.#up);
    };

    /** At a limit the drag starts over from the pointer, so turning back moves the edge at once. */
    #move = (e: PointerEvent) => {
        const want = this.#startWidth + (e.clientX - this.#startX) * this.#k;
        const w = this.#ask(want);
        if (Math.abs(w - want) >= 1) {
            this.#startX = e.clientX;
            this.#startWidth = w;
        }
    };

    #up = (e: PointerEvent) => {
        this.classList.remove('dragging');
        this.releasePointerCapture?.(e.pointerId);
        this.removeEventListener('pointermove', this.#move);
        this.removeEventListener('pointerup', this.#up);
        this.removeEventListener('pointercancel', this.#up);
    };

    #key = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        this.#ask(this.width + this.#sign() * (e.key === 'ArrowRight' ? 16 : -16));
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-column-divider': AimColumnDivider;
    }
}
