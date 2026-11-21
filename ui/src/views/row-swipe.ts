import { AXIS_RATIO, REST_MS, SLOP_PX } from './swipe-close.js';

/**
 * The chat list's sideways touch gestures: the tags' tabs switched, and a
 * row's actions revealed.
 *
 * The user, 2026-11-21: "swipe from left to right always switches page
 * clockwise (all -> unread -> group). When swipe to the left on some
 * contact, among 'close' there should be 'mute' and 'pin'. This phantom
 * swipe which sometimes switches pages for now - completely remove. Left
 * to right switch page (with switch animation); right to left - chat
 * menu: close / mute / pin (pin will be around corner and last)."
 *
 * - A swipe toward the row's start (left to right; right to left in a
 *   right-to-left language), on a row or between them, is the next tab,
 *   always forward, from the last back to the first (`tabStep`), once it
 *   went `TAB_FRACTION` of the list's width or was a fling that way. It is
 *   the only swipe that switches a tab; with the tag bar away it is
 *   nothing.
 * - A swipe toward the row's end on a row, from anywhere on it, follows
 *   the finger over the row's actions, Close, Mute and Pin from its
 *   content outward (the self chat's Mute alone), and let go past half of
 *   them (or flung that way) stays so, Telegram's and iOS Mail's way; a
 *   tap on one runs it as the row's menu does. A tap anywhere else, the
 *   list scrolled, the header or the tag bar pressed, the row dragged
 *   back, or another row revealed puts them away; one row at a time. The
 *   same swipe between the rows is nothing.
 * - A drag on a revealed row moves that row, back or on.
 *
 * A drag is sideways once the finger has moved `SLOP_PX` clearly so (|dx|
 * at least `AXIS_RATIO` times |dy|) before it rested `REST_MS` (a long
 * press, the row's menu); a vertical one is the list's scroll and stays
 * so. Touch only (a mouse or a pen keeps the menus and Ctrl+drag), never
 * with a second finger down, and on Android never from the bands along
 * either edge, which are the system's back gesture (`SYSTEM_EDGE_PX`).
 *
 * The decisions are plain functions, for the tests; `ListSwipe` is the
 * gesture, one for the list.
 */

/** On Android, the bands along the edges where a drag is the system's back gesture. */
export const SYSTEM_EDGE_PX = 24;
/** How wide each of a row's revealed buttons is. */
export const ACTION_PX = 80;
/** A tab swipe switches past this share of the list's width ... */
export const TAB_FRACTION = 0.22;
/** ... or on a fling this fast (px per ms) ... */
export const TAB_FLING_PX_PER_MS = 0.5;
/** ... that went this far at least. */
export const TAB_FLING_MIN_PX = 40;
/** A reveal flung this fast (px per ms) settles the way it was flung. */
const REVEAL_FLING_PX_PER_MS = 0.3;

/** What stands against a sideways swipe starting at all. */
export interface RowSwipeStart {
    pointerType: string;
    primary: boolean;
    /** The Android app, whose system back gesture owns both edges. */
    android: boolean;
    /** Where the finger went down, and the window's width. */
    x: number;
    width: number;
}

export function rowSwipeMayStart(s: RowSwipeStart): boolean {
    if (s.pointerType !== 'touch' || !s.primary) return false;
    if (!s.android || !(s.width > 0)) return true;
    return s.x > SYSTEM_EDGE_PX && s.x < s.width - SYSTEM_EDGE_PX;
}

export type ListAxis = 'pending' | 'side' | 'none';

/** What a drag is, `elapsed` ms after the finger went down and (dx, dy) from where it did: undecided, sideways, or anything else. */
export function listAxis(dx: number, dy: number, elapsed: number): ListAxis {
    const moved = Math.hypot(dx, dy) >= SLOP_PX;
    if (!moved) return elapsed >= REST_MS ? 'none' : 'pending';
    if (elapsed >= REST_MS) return 'none';
    return Math.abs(dx) >= AXIS_RATIO * Math.abs(dy) ? 'side' : 'none';
}

export interface ListSwipeChoice {
    /** The drag started on a row with actions to reveal. */
    actions: boolean;
    /** That row's actions are out already. */
    revealed: boolean;
    /** The drag goes toward the row's end (leftward, or rightward right to left). */
    towardEnd: boolean;
    /** The tag bar is out: there are tabs to switch. */
    tabs: boolean;
}

export type ListSwipeKind = 'reveal' | 'tabs' | 'none';

/** Which gesture a sideways drag is (see the module's comment). */
export function listSwipeKind(c: ListSwipeChoice): ListSwipeKind {
    if (c.actions && c.revealed) return 'reveal';
    if (c.towardEnd) return c.actions ? 'reveal' : 'none';
    return c.tabs ? 'tabs' : 'none';
}

/** How far a row is drawn toward its end for a drag at `dist` (toward the end, from its rest) over buttons `full` wide: with the finger up to them, slower past. */
export function revealOffset(dist: number, full: number): number {
    if (dist <= 0) return 0;
    if (dist <= full) return dist;
    return Math.min(full + ACTION_PX / 2, full + (dist - full) * 0.3);
}

/** Whether a reveal of buttons `full` wide let go at `dist`, moving at `velocity` px/ms toward the end (negative is back), stays out. */
export function revealStays(dist: number, velocity: number, full: number): boolean {
    if (velocity >= REVEAL_FLING_PX_PER_MS && dist > 0) return true;
    if (velocity <= -REVEAL_FLING_PX_PER_MS) return false;
    return dist >= full / 2;
}

/**
 * Whether a tab swipe let go at (dx, dy), moving at `velocity` px/ms along
 * x, goes to the next tab: only toward the row's start (rightward, leftward
 * right to left), still sideways, past a share of the width or on a fling
 * that way. Nothing else switches.
 */
export function tabStep(dx: number, dy: number, velocity: number, width: number, rtl: boolean): boolean {
    const forward = rtl ? -dx : dx;
    if (forward <= 0) return false;
    if (Math.abs(dx) < AXIS_RATIO * Math.abs(dy)) return false;
    const far = width > 0 && forward >= TAB_FRACTION * width;
    const flung = (rtl ? -velocity : velocity) >= TAB_FLING_PX_PER_MS && forward >= TAB_FLING_MIN_PX;
    return far || flung;
}

/** The tab after `active` among `ids`, from the last back to the first; '' with fewer than two. */
export function nextTab(ids: readonly string[], active: string): string {
    if (ids.length < 2) return '';
    const at = ids.indexOf(active);
    return ids[(at + 1) % ids.length]!;
}

/** The row a press went down on, as the list gives it. */
export interface RowTarget {
    /** The row's key in the list (its account and JID). */
    key: string;
    /** How wide its revealed buttons are together. */
    width: number;
}

export interface ListSwipeHost {
    /** The row `key` is being dragged or settling (its buttons drawn), or no longer is. */
    sliding(key: string, on: boolean): void;
    /** The row whose buttons are out ('' for none), and putting them out or away. */
    revealed(): string;
    reveal(key: string): void;
    /** Whether the tag bar is out. */
    tabs(): boolean;
    /** Put the next tab in front (from the last, the first), the list sliding the way the finger went. */
    next(): void;
    /** The list's direction is right to left. */
    rtl(): boolean;
    /** The Android app. */
    android(): boolean;
}

/** A tap that put the buttons away opens nothing: its click, within this long of the press, is swallowed. */
const DISMISS_TAP_MS = 1500;
/** How long the snap back, or the slide out to the button, takes. */
const SETTLE_MS = 200;

interface Drag {
    id: number;
    x: number;
    y: number;
    t: number;
    axis: ListAxis;
    kind: ListSwipeKind;
    rtl: boolean;
    /** The row pressed and its target, if it has actions. */
    row: HTMLElement | null;
    target: RowTarget | null;
    /** Where the list's capture goes for a tab swipe. */
    scroller: HTMLElement | null;
    /** The row's buttons were out when the finger went down (their width), else 0. */
    base: number;
    /** How wide the row's buttons are. */
    full: number;
    samples: Array<{ t: number; x: number }>;
}

export class ListSwipe {
    #drag: Drag | null = null;
    #fingers = new Set<number>();
    #swallowUntil = 0;
    /** The press already taken by a row's handler, which the list's own sees next. */
    #seen: Event | null = null;
    /** The row settling back, with its timer. */
    #settling: { key: string; timer: ReturnType<typeof setTimeout> } | null = null;

    constructor(private readonly host: ListSwipeHost) {}

    /** A sideways drag is going on (the list must not scroll under it). */
    get active(): boolean {
        return !!this.#drag && this.#drag.axis === 'side' && this.#drag.kind !== 'none';
    }

    /**
     * A press on the list: from a row's own handler with its target (null
     * for a row with no actions) and the row, then from the list's with
     * neither, which a press a row took already leaves alone.
     */
    down(e: PointerEvent, target: RowTarget | null = null, row: HTMLElement | null = null) {
        if (this.#seen === e) return;
        this.#seen = e;
        this.#swallowUntil = 0;
        if (e.pointerType === 'touch') this.#fingers.add(e.pointerId);
        if (this.#fingers.size > 1) {
            this.#abort();
            return;
        }
        if (this.#drag) return;
        const open = this.host.revealed();
        const onOpen = !!open && target?.key === open;
        // One of the revealed buttons itself: its click is its action.
        if (open && !onOpen && isActionButton(e)) return;
        // Anywhere else puts it away; a tap that does so opens nothing.
        if (open && !onOpen) {
            this.hide();
            this.#swallowUntil = e.timeStamp + DISMISS_TAP_MS;
        }
        const ok = rowSwipeMayStart({
            pointerType: e.pointerType,
            primary: e.isPrimary !== false,
            android: this.host.android(),
            x: e.clientX,
            width: typeof window === 'undefined' ? 0 : window.innerWidth,
        });
        if (!ok && !onOpen) return;
        this.#unsettle();
        this.#drag = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            t: e.timeStamp,
            axis: 'pending',
            kind: 'none',
            rtl: this.host.rtl(),
            row: target ? row : null,
            target: row ? target : null,
            scroller: row ? null : ((e.currentTarget as HTMLElement | null) ?? null),
            base: onOpen ? (target?.width ?? 0) : 0,
            full: row ? (target?.width ?? 0) : 0,
            samples: [{ t: e.timeStamp, x: e.clientX }],
        };
        if (!ok) this.#drag.axis = 'none';
    }

    move = (e: PointerEvent) => {
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        if (!d.scroller && e.currentTarget !== d.row) d.scroller = (e.currentTarget as HTMLElement | null) ?? null;
        const dx = e.clientX - d.x;
        if (d.axis === 'pending') {
            d.axis = listAxis(dx, e.clientY - d.y, e.timeStamp - d.t);
            if (d.axis === 'side') this.#begin(d, dx);
        }
        if (d.axis !== 'side') return;
        d.samples.push({ t: e.timeStamp, x: e.clientX });
        while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > 100) d.samples.shift();
        if (d.kind === 'reveal' && d.row) {
            const off = revealOffset(d.base + toEnd(dx, d.rtl), d.full);
            d.row.style.transform = off ? `translateX(${d.rtl ? off : -off}px)` : '';
        }
    };

    up = (e: PointerEvent) => {
        this.#fingers.delete(e.pointerId);
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        this.#drag = null;
        if (d.axis !== 'side' || d.kind === 'none') {
            // A tap on the revealed row puts its buttons away and opens nothing.
            if (d.base && d.target && d.axis !== 'side') {
                this.hide();
                this.#swallowUntil = e.timeStamp + 500;
            }
            return;
        }
        // The click a touch may send after its drag is not one.
        this.#swallowUntil = e.timeStamp + 500;
        const dx = e.clientX - d.x;
        const first = d.samples[0]!;
        const dt = e.timeStamp - first.t;
        const velocity = dt > 0 ? (e.clientX - first.x) / dt : 0;
        if (d.kind === 'tabs') {
            if (e.type === 'pointercancel') return;
            if (tabStep(dx, e.clientY - d.y, velocity, width(d.scroller), d.rtl)) this.host.next();
            return;
        }
        if (!d.row || !d.target) return;
        const key = d.target.key;
        const stays = e.type === 'pointercancel' ? d.base > 0 : revealStays(d.base + toEnd(dx, d.rtl), toEnd(velocity, d.rtl), d.full);
        // The row goes from where the finger left it to its place by the list's own transition.
        d.row.style.transition = '';
        d.row.style.transform = '';
        if (stays) {
            this.host.reveal(key);
            this.host.sliding(key, false);
        } else {
            if (this.host.revealed() === key) this.host.reveal('');
            this.#settle(key);
        }
    };

    /** Put the revealed buttons away, the row sliding back over them. */
    hide() {
        const key = this.host.revealed();
        if (!key) return;
        this.host.reveal('');
        this.#settle(key);
    }

    /** Whether a click on a row is the one a drag or a dismissing tap ended with (to be swallowed). */
    swallows(e: Event): boolean {
        const yes = e.timeStamp <= this.#swallowUntil;
        this.#swallowUntil = 0;
        return yes;
    }

    /** The list's touchmove while a sideways drag goes on, cancelled so the list does not scroll under it. */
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
        if (d?.row) {
            d.row.style.transition = '';
            d.row.style.transform = '';
        }
        if (d?.target) this.host.sliding(d.target.key, false);
        this.#unsettle();
        if (this.host.revealed()) this.host.reveal('');
    }

    #begin(d: Drag, dx: number) {
        const actions = !!d.target && d.full > 0;
        const open = this.host.revealed();
        d.kind = listSwipeKind({
            actions,
            revealed: actions && open === d.target!.key,
            towardEnd: toEnd(dx, d.rtl) > 0,
            tabs: this.host.tabs(),
        });
        if (d.kind === 'none') {
            d.axis = 'none';
            return;
        }
        if (d.kind === 'tabs') {
            this.hide();
            capture(d.scroller, d.id);
            return;
        }
        const key = d.target!.key;
        // One row at a time: another's buttons go away.
        if (open && open !== key) this.hide();
        capture(d.row, d.id);
        d.row!.style.transition = 'none';
        this.host.sliding(key, true);
    }

    #abort() {
        const d = this.#drag;
        this.#drag = null;
        if (!d || d.kind !== 'reveal' || !d.row || !d.target) return;
        d.row.style.transition = '';
        d.row.style.transform = '';
        if (d.base) this.host.sliding(d.target.key, false);
        else this.#settle(d.target.key);
    }

    /** The row `key` slides back: its buttons stay drawn under it until it has. */
    #settle(key: string) {
        this.#unsettle();
        this.host.sliding(key, true);
        const timer = setTimeout(() => {
            this.#settling = null;
            this.host.sliding(key, false);
        }, SETTLE_MS + 20);
        this.#settling = { key, timer };
    }

    #unsettle() {
        const s = this.#settling;
        if (!s) return;
        clearTimeout(s.timer);
        this.#settling = null;
        this.host.sliding(s.key, false);
    }
}

/** `v` (a distance or a speed along x) toward the row's end: leftward, or rightward right to left. */
function toEnd(v: number, rtl: boolean): number {
    return rtl ? v : -v;
}

function isActionButton(e: Event): boolean {
    const el = e.target as Element | null;
    return !!el?.closest?.('.row-actions');
}

function capture(el: HTMLElement | null, id: number) {
    try {
        el?.setPointerCapture?.(id);
    } catch {
        // A made-up pointer: the drag goes on uncaptured.
    }
}

function width(el: HTMLElement | null): number {
    return el?.getBoundingClientRect().width || el?.clientWidth || (typeof window === 'undefined' ? 0 : window.innerWidth) || 0;
}
