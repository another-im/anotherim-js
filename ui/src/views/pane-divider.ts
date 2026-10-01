import { LitElement, css } from 'lit';
import { customElement } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { cssPerWindowPx } from '../state/scale.js';

const KEY = 'anotherim.listWidth';
export const MIN_LIST = 220;
/** The list may take at most this share of the window, as `AppShell.qml` has it. */
export const MAX_SHARE = 0.5;

/** A list width kept within 220px and half the window. */
export function clampListWidth(px: number, windowWidth: number): number {
    return Math.round(Math.max(MIN_LIST, Math.min(px, windowWidth * MAX_SHARE)));
}

function remembered(): number {
    try {
        const n = Number(localStorage.getItem(KEY));
        return Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
        return 0;
    }
}

function remember(px: number): void {
    try {
        localStorage.setItem(KEY, String(px));
    } catch {
        // Blocked storage: the width lasts as long as the page.
    }
}

/**
 * The draggable line between the chat list and the open chat: `AppShell.qml`'s
 * divider. It sets `--list-width` on the shell it sits in (the element whose
 * shadow root holds it), which is what `<aim-chat-list>` is sized by, so
 * neither pane has to know it exists. The width is kept per browser, since it
 * is about this screen. Arrow keys move it too.
 *
 * Hidden at phone width by the shell, where the panes are stacked and there
 * is nothing to divide.
 */
@customElement('aim-pane-divider')
export class AimPaneDivider extends LitElement {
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

    #startX = 0;
    #startWidth = 0;
    /** CSS pixels per window pixel while a drag lasts. */
    #k = 1;

    override connectedCallback() {
        super.connectedCallback();
        this.tabIndex = 0;
        this.setAttribute('role', 'separator');
        this.setAttribute('aria-orientation', 'vertical');
        this.setAttribute('aria-label', t('Resize the chat list'));
        this.addEventListener('pointerdown', this.#down);
        this.addEventListener('keydown', this.#key);
        window.addEventListener('resize', this.#resized);
        this.#resized();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.removeEventListener('pointerdown', this.#down);
        this.removeEventListener('keydown', this.#key);
        window.removeEventListener('resize', this.#resized);
    }

    /** A narrower window pulls a remembered width back under half of it. */
    #resized = () => {
        const w = remembered();
        if (w) this.#apply(w);
    };

    /** The list beside this divider, whose left edge the width is measured from. */
    #list(): HTMLElement | null {
        const prev = this.previousElementSibling;
        return prev instanceof HTMLElement ? prev : null;
    }

    #shell(): HTMLElement | null {
        const root = this.getRootNode();
        return root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : null;
    }

    /*
     * Everything here is in the shell's CSS pixels, the ones --list-width is
     * set in: under the interface scale (state/scale.ts) a pointer's clientX
     * and a rect are window pixels, `zoom` times fewer, and innerWidth too.
     */
    #apply(px: number): number {
        const shell = this.#shell();
        const w = clampListWidth(px, shell?.offsetWidth || window.innerWidth);
        shell?.style.setProperty('--list-width', `${w}px`);
        this.setAttribute('aria-valuenow', String(w));
        return w;
    }

    #down = (e: PointerEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        this.#startX = e.clientX;
        this.#startWidth = this.#list()?.offsetWidth ?? MIN_LIST;
        this.#k = cssPerWindowPx(this.#shell() ?? this);
        this.classList.add('dragging');
        this.setPointerCapture?.(e.pointerId);
        this.addEventListener('pointermove', this.#move);
        this.addEventListener('pointerup', this.#up);
        this.addEventListener('pointercancel', this.#up);
    };

    #move = (e: PointerEvent) => {
        this.#apply(this.#startWidth + (e.clientX - this.#startX) * this.#k);
    };

    #up = (e: PointerEvent) => {
        this.classList.remove('dragging');
        this.releasePointerCapture?.(e.pointerId);
        this.removeEventListener('pointermove', this.#move);
        this.removeEventListener('pointerup', this.#up);
        this.removeEventListener('pointercancel', this.#up);
        remember(this.#apply(this.#startWidth + (e.clientX - this.#startX) * this.#k));
    };

    #key = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const now = this.#list()?.offsetWidth ?? MIN_LIST;
        remember(this.#apply(now + (e.key === 'ArrowRight' ? 16 : -16)));
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-pane-divider': AimPaneDivider;
    }
}
