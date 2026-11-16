import { LitElement, css } from 'lit';
import { customElement } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { cssPerWindowPx } from '../state/scale.js';
import { TRAFFIC_LIGHTS_INSET, windowFrame } from '../state/window-frame.js';

const KEY = 'anotherim.listWidth';
export const MIN_LIST = 220;
/** The list may take at most this share of the window, as `AppShell.qml` has it. */
export const MAX_SHARE = 0.5;

/** A list width kept within `min` (220px) and half the window. */
export function clampListWidth(px: number, windowWidth: number, min = MIN_LIST): number {
    return Math.round(Math.max(min, Math.min(px, windowWidth * MAX_SHARE)));
}

/**
 * The narrowest list whose header still fits: 220px when the traffic lights
 * take the room `MIN_LIST` was set with (78px) or none at all, and wider by
 * as much as they take more -- macOS 27's are larger and further apart
 * (`trafficLightsInset`), and at 220px the account's picture ran into the
 * search tool (the user, 2026-10-10: "the roster instantly goes
 * over-minimized").
 */
export function minListWidth(trafficLights: number): number {
    return MIN_LIST + Math.max(0, Math.ceil(trafficLights) - parseFloat(TRAFFIC_LIGHTS_INSET));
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
        // The traffic lights' room is known once the shell has answered.
        this.#offFrame = windowFrame()?.subscribe(this.#resized);
        this.#resized();
    }

    #offFrame: (() => void) | undefined;

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.removeEventListener('pointerdown', this.#down);
        this.removeEventListener('keydown', this.#key);
        window.removeEventListener('resize', this.#resized);
        this.#offFrame?.();
        this.#offFrame = undefined;
    }

    /** A narrower window pulls a remembered width back under half of it; wider traffic lights push it over their minimum. */
    #resized = () => {
        const w = remembered();
        if (w) this.#apply(w);
    };

    /** `minListWidth` for the room the leftmost header leaves the traffic lights (--traffic-lights), if any. */
    #min(): number {
        const el = this.#shell() ?? this;
        const lights = parseFloat(getComputedStyle(el).getPropertyValue('--traffic-lights'));
        return Number.isFinite(lights) ? minListWidth(lights) : MIN_LIST;
    }

    /**
     * The list beside this divider, whose left edge the width is measured
     * from. The shell wraps it in a box of `display: contents` (its
     * `.list-column`, a column only at phone width), which has no width of
     * its own: the list is then the first box inside it that has one, else
     * every grab started from 0 and the list snapped to its narrowest.
     */
    #list(): HTMLElement | null {
        let el: Element | null = this.previousElementSibling;
        while (el instanceof HTMLElement && el.offsetWidth === 0 && el.firstElementChild) el = el.firstElementChild;
        return el instanceof HTMLElement && el.offsetWidth > 0 ? el : null;
    }

    /** The list's width now: as laid out, else as --list-width says, else the narrowest. */
    #now(): number {
        const measured = this.#list()?.offsetWidth;
        if (measured) return measured;
        const shell = this.#shell();
        const set = shell ? parseFloat(getComputedStyle(shell).getPropertyValue('--list-width')) : NaN;
        return Number.isFinite(set) && set > 0 ? set : MIN_LIST;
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
        const w = clampListWidth(px, shell?.offsetWidth || window.innerWidth, this.#min());
        shell?.style.setProperty('--list-width', `${w}px`);
        this.setAttribute('aria-valuenow', String(w));
        return w;
    }

    #down = (e: PointerEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        this.#startX = e.clientX;
        this.#startWidth = this.#now();
        this.#k = cssPerWindowPx(this.#shell() ?? this);
        this.classList.add('dragging');
        this.setPointerCapture?.(e.pointerId);
        this.addEventListener('pointermove', this.#move);
        this.addEventListener('pointerup', this.#up);
        this.addEventListener('pointercancel', this.#up);
    };

    /*
     * At a limit the drag starts over from where the pointer is, so turning
     * back moves the line at once rather than only once the pointer has come
     * all the way back to it (the user: "it is impossible to restore it from
     * 1st try").
     */
    #move = (e: PointerEvent) => {
        const want = this.#startWidth + (e.clientX - this.#startX) * this.#k;
        const w = this.#apply(want);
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
        remember(this.#apply(this.#startWidth + (e.clientX - this.#startX) * this.#k));
    };

    #key = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const now = this.#now();
        remember(this.#apply(now + (e.key === 'ArrowRight' ? 16 : -16)));
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-pane-divider': AimPaneDivider;
    }
}
