import { swipeAxis, swipeCommits, swipeOffset, type SwipeAxis } from './swipe-close.js';

/**
 * A chat list row dragged to the left closes its chat (the user,
 * 2026-11-04: "In chat list, using touchscreen (Android Linux Windows)
 * swipe from right to the left should close the chat just like
 * telegram"): by touch, at any width, the row follows the finger over a
 * red "Close" stripe, and let go far enough it runs the row's close verb
 * (`chatActions.closeEntry`); short of it, it springs back.
 *
 * The open chat's swipe (`swipe-close.ts`) decides the same things the
 * same way, and this takes its decisions as they are: the drag is the
 * swipe only when it is clearly leftward once the finger has moved
 * `SLOP_PX` (one that starts vertical is the list's scroll and stays so),
 * a finger that rested first is the row's long press (its menu), and it
 * closes past `CLOSE_FRACTION` of the row's width or on a fling. Never a
 * mouse or a pen, never with a second finger down, never on the self chat
 * (it has no close), and on Android never from the band along the right
 * edge, which is the system's back gesture (`SYSTEM_EDGE_PX`).
 *
 * A room we are in asks first ("Leave and close…"): its row springs back
 * while the question is up, and a No leaves it where it was.
 *
 * The decision is a plain function, for the tests; `RowSwipe` is the
 * gesture, one for the list, taking whichever row the finger went down on.
 */

/** On Android, the band along the right edge where a drag is the system's back gesture. */
export const SYSTEM_EDGE_PX = 24;

/** What stands against a row's swipe starting. */
export interface RowSwipeStart {
    pointerType: string;
    primary: boolean;
    /** The row has a close verb: not the self chat, not a contact or a gateway's chat the search found. */
    closable: boolean;
    /** The Android app, whose system back gesture owns the right edge. */
    android: boolean;
    /** Where the finger went down, and the window's width. */
    x: number;
    width: number;
}

export function rowSwipeMayStart(s: RowSwipeStart): boolean {
    if (s.pointerType !== 'touch' || !s.primary || !s.closable) return false;
    return !(s.android && s.width > 0 && s.x >= s.width - SYSTEM_EDGE_PX);
}

/** The row a press went down on, as the list gives it. */
export interface RowTarget {
    /** The row's key in the list (its account and JID). */
    key: string;
    /** Its close asks first (a room we are in): the row springs back and the question comes up. */
    asks: boolean;
    /** The row's close verb. */
    close(): void;
}

export interface RowSwipeHost {
    /** The row `key` is being dragged (its stripe drawn) or no longer is. */
    sliding(key: string, on: boolean): void;
}

/** How long the snap back, or the slide out, takes (the open chat's). */
const SETTLE_MS = 200;
/** A row slid out stays so until the list drops it; if it has not by then, it comes back. */
const GONE_MS = 2000;

interface Drag {
    id: number;
    x: number;
    y: number;
    t: number;
    axis: SwipeAxis;
    row: HTMLElement;
    target: RowTarget;
    samples: Array<{ t: number; x: number }>;
}

export class RowSwipe {
    #drag: Drag | null = null;
    #fingers = new Set<number>();
    #swallowUntil = 0;
    /** The row being settled (sprung back or slid out), with its timer. */
    #settling: { row: HTMLElement; key: string; timer: ReturnType<typeof setTimeout> } | null = null;

    constructor(
        private readonly host: RowSwipeHost,
        private readonly env: { android: () => boolean } = { android: () => false },
    ) {}

    /** A row is being dragged. */
    get active(): boolean {
        return this.#drag?.axis === 'close';
    }

    /** A finger down on a row; `target` null for a row with no close. */
    down(e: PointerEvent, target: RowTarget | null) {
        if (e.pointerType === 'touch') this.#fingers.add(e.pointerId);
        if (this.#fingers.size > 1) {
            this.#abort();
            return;
        }
        if (this.#drag) return;
        const ok = rowSwipeMayStart({
            pointerType: e.pointerType,
            primary: e.isPrimary !== false,
            closable: !!target,
            android: this.env.android(),
            x: e.clientX,
            width: typeof window === 'undefined' ? 0 : window.innerWidth,
        });
        if (!ok || !target) return;
        const row = e.currentTarget as HTMLElement | null;
        if (!row) return;
        this.#drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, axis: 'pending', row, target, samples: [{ t: e.timeStamp, x: e.clientX }] };
    }

    move = (e: PointerEvent) => {
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        const dx = e.clientX - d.x;
        if (d.axis === 'pending') {
            d.axis = swipeAxis(dx, e.clientY - d.y, e.timeStamp - d.t);
            if (d.axis === 'none') {
                this.#drag = null;
                return;
            }
            if (d.axis === 'close') {
                this.#unsettle();
                try {
                    d.row.setPointerCapture?.(d.id);
                } catch {
                    // A made-up pointer: the drag goes on uncaptured.
                }
                d.row.style.transition = 'none';
                this.host.sliding(d.target.key, true);
            }
        }
        if (d.axis !== 'close') return;
        d.samples.push({ t: e.timeStamp, x: e.clientX });
        while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > 100) d.samples.shift();
        const off = swipeOffset(dx, width(d.row));
        d.row.style.transform = off ? `translateX(${off}px)` : '';
    };

    up = (e: PointerEvent) => {
        this.#fingers.delete(e.pointerId);
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        this.#drag = null;
        if (d.axis !== 'close') return;
        // The click a touch may send after its drag is not one.
        this.#swallowUntil = e.timeStamp + 500;
        const first = d.samples[0]!;
        const dt = e.timeStamp - first.t;
        const velocity = dt > 0 ? (e.clientX - first.x) / dt : 0;
        const w = width(d.row);
        if (e.type === 'pointercancel' || !swipeCommits(e.clientX - d.x, velocity, w)) {
            this.#back(d.row, d.target.key);
            return;
        }
        if (d.target.asks) {
            // The question comes up over the row back in its place.
            this.#back(d.row, d.target.key);
            d.target.close();
            return;
        }
        this.#out(d.row, d.target, w);
    };

    /** Whether a click on a row is the one a drag ended with (to be swallowed). */
    swallows(e: Event): boolean {
        const yes = e.timeStamp <= this.#swallowUntil;
        this.#swallowUntil = 0;
        return yes;
    }

    /** The list's touchmove while a row is dragged, cancelled so the list does not scroll under it. */
    touchmove = {
        handleEvent: (e: TouchEvent) => {
            if (this.active && e.cancelable) e.preventDefault();
        },
        passive: false,
    };

    /** The list goes: nothing left drawn or pending. */
    cancel() {
        const d = this.#drag;
        this.#drag = null;
        this.#fingers.clear();
        if (d?.axis === 'close') this.#reset(d.row, d.target.key);
        this.#unsettle();
    }

    #abort() {
        const d = this.#drag;
        this.#drag = null;
        if (d?.axis === 'close') this.#back(d.row, d.target.key);
    }

    #back(row: HTMLElement, key: string) {
        if (reducedMotion()) {
            this.#reset(row, key);
            return;
        }
        row.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.33, 1, 0.68, 1)`;
        row.style.transform = '';
        this.#settle(row, key, SETTLE_MS + 20, () => this.#reset(row, key));
    }

    #out(row: HTMLElement, target: RowTarget, w: number) {
        if (reducedMotion()) {
            target.close();
            this.#settle(row, target.key, GONE_MS, () => this.#reset(row, target.key));
            return;
        }
        row.style.transition = `transform ${SETTLE_MS}ms ease-out`;
        row.style.transform = `translateX(${-w}px)`;
        // Out of sight it stays until the list drops the chat; back if it never does.
        this.#settle(row, target.key, SETTLE_MS, () => {
            target.close();
            this.#settle(row, target.key, GONE_MS, () => this.#reset(row, target.key));
        });
    }

    #settle(row: HTMLElement, key: string, ms: number, then: () => void) {
        if (this.#settling) clearTimeout(this.#settling.timer);
        const timer = setTimeout(() => {
            this.#settling = null;
            then();
        }, ms);
        this.#settling = { row, key, timer };
    }

    /** A new drag while the last row is still settling: that one is put back at once. */
    #unsettle() {
        const s = this.#settling;
        if (!s) return;
        clearTimeout(s.timer);
        this.#settling = null;
        this.#reset(s.row, s.key);
    }

    #reset(row: HTMLElement, key: string) {
        row.style.transition = '';
        row.style.transform = '';
        this.host.sliding(key, false);
    }
}

function width(row: HTMLElement): number {
    return row.getBoundingClientRect().width || row.clientWidth || (typeof window === 'undefined' ? 0 : window.innerWidth) || 0;
}

function reducedMotion(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
