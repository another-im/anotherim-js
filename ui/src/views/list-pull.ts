import { PHONE_QUERY } from '../state/dialogs.js';

/*
 * Pulling the chat list past its ends on a phone (the user, 2026-11-26):
 * down at the top brings the search bar out, as anotherim-swift's
 * ChatsListScreen does on iOS (SharedRevealScrollView), and up at the end
 * the workspaces' bar. The feel is the Swift one: the bar follows the
 * finger, slower than it (the rubber band), as a share of its height
 * (`progress`, 0..1); let go at REVEAL_AT of it or more it stays out,
 * short of that it goes back. Tighter than Swift's since the user's
 * 2026-11-27 "we need to make it more tight to open search bar": a short,
 * deliberate pull (`PULL_PX`) is the whole bar; a press that stops a flick
 * at the top (the host's `may` given its time) is no pull.
 *
 * Fed by the touch events (they keep coming after the browser took the
 * gesture for a scroll and cancelled the pointer) and by the pointer
 * events of a finger (all a synthetic drag has): both say where the finger
 * is, so a gesture fed by both is the same gesture. A mouse never pulls,
 * and a desk (wider than the phone breakpoint) never does.
 */

/** The share of the bar's height at which a pull let go keeps it out (SharedRevealScrollView's revealThreshold). */
export const REVEAL_AT = 0.87;
/** The finger's travel that is the whole bar (let go at REVEAL_AT of it, some 63 px, it stays). */
export const PULL_PX = 72;
/** How far the finger goes before the pull is decided: down, up, or not one (a sideways swipe, a scroll). */
export const PULL_SLOP_PX = 8;

export type PullEnd = 'top' | 'end';

export interface PullHost {
    /** Whether a pull at that end may start, the finger down at `at` (its event's timeStamp). */
    may(end: PullEnd, at: number): boolean;
    /** The pull follows the finger: `progress` 0..1 of the bar. */
    progress(end: PullEnd, progress: number): void;
    /** Let go: the bar out (`open`) or back. */
    done(end: PullEnd, open: boolean): void;
}

/** A pull's progress for a finger's travel `px` toward it. */
export function pullProgress(px: number): number {
    return Math.min(1, Math.max(0, px) / PULL_PX);
}

function phone(): boolean {
    return typeof matchMedia === 'function' && matchMedia(PHONE_QUERY).matches;
}

export class ListPull {
    #host: PullHost;
    #start: { x: number; y: number; at: number; top: boolean; end: boolean } | null = null;
    /** '' undecided, 'none' not a pull, else the end pulled at. */
    #mode: '' | 'none' | PullEnd = '';
    #progress = 0;

    constructor(host: PullHost) {
        this.#host = host;
    }

    /** Whether a pull is going on (decided, not let go yet). */
    get pulling(): boolean {
        return this.#mode === 'top' || this.#mode === 'end';
    }

    #begin(x: number, y: number, at: number, scroller: HTMLElement) {
        if (!phone()) {
            this.#start = null;
            return;
        }
        // A second source of the same finger (touchstart after pointerdown) changes nothing.
        if (this.#start && this.#mode !== 'none' && this.#mode !== '') return;
        const top = scroller.scrollTop <= 0;
        const end = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
        this.#start = { x, y, at, top, end };
        this.#mode = '';
        this.#progress = 0;
    }

    /** The finger at (x, y): true when the pull takes the move (the list must not scroll under it). */
    #move(x: number, y: number): boolean {
        const s = this.#start;
        if (!s || this.#mode === 'none') return false;
        const dx = x - s.x;
        const dy = y - s.y;
        if (this.#mode === '') {
            if (Math.hypot(dx, dy) < PULL_SLOP_PX) return false;
            const vertical = Math.abs(dy) > Math.abs(dx);
            if (vertical && dy > 0 && s.top && this.#host.may('top', s.at)) this.#mode = 'top';
            else if (vertical && dy < 0 && s.end && this.#host.may('end', s.at)) this.#mode = 'end';
            else {
                this.#mode = 'none';
                return false;
            }
        }
        const p = pullProgress(this.#mode === 'top' ? dy : -dy);
        if (p !== this.#progress) {
            this.#progress = p;
            this.#host.progress(this.#mode, p);
        }
        return true;
    }

    #end() {
        const mode = this.#mode;
        const p = this.#progress;
        this.#start = null;
        this.#mode = '';
        this.#progress = 0;
        if (mode === 'top' || mode === 'end') this.#host.done(mode, p >= REVEAL_AT);
    }

    /** The scroller's pointer events: a finger's alone. */
    pointerdown = (e: PointerEvent) => {
        if (e.pointerType === 'touch' && e.isPrimary) this.#begin(e.clientX, e.clientY, e.timeStamp, e.currentTarget as HTMLElement);
    };

    pointermove = (e: PointerEvent) => {
        if (e.pointerType === 'touch' && e.isPrimary) this.#move(e.clientX, e.clientY);
    };

    /** The finger lifted. A pointercancel is no end: the browser took the gesture, and the touch events go on. */
    pointerup = (e: PointerEvent) => {
        if (e.pointerType === 'touch' && e.isPrimary) this.#end();
    };

    touchstart = {
        handleEvent: (e: TouchEvent) => {
            const t = e.touches[0];
            if (e.touches.length !== 1 || !t) {
                this.cancel();
                return;
            }
            this.#begin(t.clientX, t.clientY, e.timeStamp, e.currentTarget as HTMLElement);
        },
        passive: true,
    };

    touchmove = {
        handleEvent: (e: TouchEvent) => {
            const t = e.touches[0];
            if (!t) return;
            if (this.#move(t.clientX, t.clientY) && e.cancelable) e.preventDefault();
        },
        passive: false,
    };

    /** The finger lifted; a touchcancel (the system took the touch) puts the bar back instead. */
    touchend = {
        handleEvent: (e?: Event) => (e?.type === 'touchcancel' ? this.cancel() : this.#end()),
        passive: true,
    };

    /** The list went, or a second finger came: the pull goes back. */
    cancel() {
        const mode = this.#mode;
        this.#start = null;
        this.#mode = '';
        this.#progress = 0;
        if (mode === 'top' || mode === 'end') this.#host.done(mode, false);
    }
}
