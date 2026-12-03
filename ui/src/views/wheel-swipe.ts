import { tabStep, width } from './row-swipe.js';

/**
 * The chat list's tab swipe on a touchpad: two fingers moved sideways drag
 * the list and the next tab's page with them (tab-pager.ts), as a finger
 * does on a touch screen and as macOS's desktops follow four fingers; let
 * go, both glide on to that page or back by the touch swipe's own rule
 * (row-swipe.ts `tabStep`).
 *
 * A touchpad's fingers come as `wheel` events in pixels (WebKitGTK and
 * WebView2 on a precision touchpad, WKWebView on a Mac's trackpad), with no
 * word of when the fingers lift: a gesture ends after `WHEEL_END_MS`
 * without one. The momentum a Mac or GTK sends after the lift goes on the
 * same way and is the gesture's tail, swallowed until the events stop, so
 * one flick never switches twice. The way the content moves is the
 * fingers' (natural scrolling): content leftward is the next tab, as the
 * touch swipe's leftward finger, mirrored right to left.
 *
 * Not by accident: the gesture is claimed once it went `WHEEL_SLOP_PX`
 * clearly sideways (|dx| at least `WHEEL_AXIS_RATIO` times |dy|); one that
 * went `WHEEL_VERTICAL_LOCK_PX` up or down first is the list's scroll till
 * it ends. A mouse's wheel (lines or pages, or Shift held), a pinch (Ctrl),
 * and a wheel over something that scrolls sideways itself are left alone.
 */

/** A gesture ends after this long without a wheel event (a touchpad sends one every 5-16 ms while fingers move). */
export const WHEEL_END_MS = 110;
/** A gesture is judged sideways once it went this far ... */
export const WHEEL_SLOP_PX = 14;
/** ... with |dx| at least this many times |dy|. */
export const WHEEL_AXIS_RATIO = 2;
/** A gesture that went this far up or down before it was judged is the list's scroll. */
export const WHEEL_VERTICAL_LOCK_PX = 10;

export interface WheelSwipeHost {
    /** Whether there is a tab `step` away (1 the next, -1 the one before) to switch to. */
    tabs(step: 1 | -1): boolean;
    /** As ListSwipeHost's: the pages follow from now on (false: a switch at the end only). */
    tabDragStart(width: number, step: 1 | -1, way: 1 | -1): boolean;
    tabDragMove(offset: number): void;
    tabDragEnd(next: boolean, velocity: number): void;
    rtl(): boolean;
}

/** What a wheel event is to the swipe: a touchpad's sideways-capable pixels, or not ours. */
export function touchpadWheel(e: Pick<WheelEvent, 'deltaMode' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'altKey'>): boolean {
    return e.deltaMode === 0 && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey;
}

/** What the fingers' first moves make of a gesture: undecided, sideways, or the scroll. */
export function wheelAxis(dx: number, dy: number): 'pending' | 'side' | 'none' {
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ax >= WHEEL_SLOP_PX && ax >= WHEEL_AXIS_RATIO * ay) return 'side';
    if (ay >= WHEEL_VERTICAL_LOCK_PX && ay > ax) return 'none';
    if (Math.hypot(ax, ay) >= WHEEL_SLOP_PX * 2) return 'none';
    return 'pending';
}

/** Whether anything from the event's target up to (not including) `stop` scrolls sideways itself. */
export function scrollsSideways(e: Event, stop: Element | null): boolean {
    for (const n of e.composedPath()) {
        if (n === stop || !(n instanceof HTMLElement)) {
            if (n === stop) return false;
            continue;
        }
        if (n.scrollWidth > n.clientWidth + 1) {
            const o = getComputedStyle(n).overflowX;
            if (o === 'auto' || o === 'scroll') return true;
        }
    }
    return false;
}

interface Gesture {
    /** The content's travel since the gesture began (the fingers', natural scrolling), and up/down. */
    dx: number;
    dy: number;
    /** Where it was when claimed. */
    x0: number;
    y0: number;
    axis: 'pending' | 'side' | 'none';
    follows: boolean;
    way: 1 | -1;
    step: 1 | -1;
    width: number;
    samples: Array<{ t: number; x: number }>;
    timer: ReturnType<typeof setTimeout> | null;
    /** Let go: the rest is momentum, swallowed. */
    ended: boolean;
}

export class WheelSwipe {
    #g: Gesture | null = null;

    constructor(private readonly host: WheelSwipeHost) {}

    /** A wheel on the list `scroller` (its width the pages'): handled (and its default cancelled) or left to scroll. */
    wheel(e: WheelEvent, scroller: HTMLElement | null) {
        // A pinch, a mouse's wheel or Shift's sideways scroll is never ours, mid-gesture either.
        if (!touchpadWheel(e)) return;
        let g = this.#g;
        if (!g) {
            if (!e.deltaX || scrollsSideways(e, scroller)) return;
            g = this.#g = {
                dx: 0,
                dy: 0,
                x0: 0,
                y0: 0,
                axis: 'pending',
                follows: false,
                way: 1,
                step: 1,
                width: 0,
                samples: [],
                timer: null,
                ended: false,
            };
        }
        this.#arm(g);
        if (g.axis === 'none') return;
        if (g.ended) {
            // Momentum after the lift: no second swipe, no sideways scroll.
            if (e.cancelable) e.preventDefault();
            return;
        }
        // Content moves against the delta (a positive deltaX scrolls right, the content left).
        g.dx -= e.deltaX;
        g.dy -= e.deltaY;
        if (g.axis === 'pending') {
            g.axis = wheelAxis(g.dx, g.dy);
            if (g.axis !== 'side') return;
            g.way = g.dx < 0 ? -1 : 1;
            // Leftward content the next tab, rightward the one before; mirrored right to left.
            const towardEnd = this.host.rtl() ? g.dx > 0 : g.dx < 0;
            g.step = towardEnd ? 1 : -1;
            if (!this.host.tabs(g.step)) {
                g.axis = 'none';
                return;
            }
            g.x0 = g.dx;
            g.y0 = g.dy;
            g.width = width(scroller);
            g.follows = this.host.tabDragStart(g.width, g.step, g.way);
        }
        if (e.cancelable) e.preventDefault();
        g.samples.push({ t: e.timeStamp, x: g.dx });
        while (g.samples.length > 2 && e.timeStamp - g.samples[0]!.t > 100) g.samples.shift();
        if (g.follows) this.host.tabDragMove(Math.min(g.width, Math.max(0, g.way * (g.dx - g.x0))));
    }

    /** The list is gone or another gesture took over: back, now. */
    cancel() {
        const g = this.#g;
        this.#g = null;
        if (!g) return;
        if (g.timer) clearTimeout(g.timer);
        if (g.axis === 'side' && !g.ended && g.follows) this.host.tabDragEnd(false, 0);
    }

    #arm(g: Gesture) {
        if (g.timer) clearTimeout(g.timer);
        g.timer = setTimeout(() => this.#quiet(g), WHEEL_END_MS);
    }

    /** No wheel for a while: the fingers lifted (let go), or the momentum after them is over. */
    #quiet(g: Gesture) {
        if (this.#g !== g) return;
        g.timer = null;
        if (g.axis !== 'side' || g.ended) {
            this.#g = null;
            return;
        }
        this.#release(g);
        // Wait out the momentum: it ends the gesture by going quiet too.
        this.#arm(g);
    }

    #release(g: Gesture) {
        g.ended = true;
        const first = g.samples[0];
        const last = g.samples[g.samples.length - 1];
        const dt = first && last ? last.t - first.t : 0;
        // The fingers' speed as they lifted: the last 100 ms of travel.
        const velocity = first && last && dt > 0 ? (last.x - first.x) / dt : 0;
        const next = tabStep(g.dx - g.x0, g.dy - g.y0, velocity, g.width, g.way);
        if (g.follows || next) this.host.tabDragEnd(next, g.way * velocity);
    }
}
