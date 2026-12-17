/**
 * What keeps a finger scrolling a list from being taken for a long press
 * (the tester, rc6: scrolling a chat, the message menu opened now and then
 * though her finger never rested). A long press is a finger at rest on
 * still content; it is none:
 *
 * - once the finger travels past `TOUCH_SLOP_PX` from where it went down;
 * - once something it lies in scrolls (`watchScrolls`);
 * - when it lands on content still moving, a flick's coasting that the touch
 *   stops: what the touch is for is the next flick (`scrolledLately`).
 *
 * Only a finger's scrolls count: one while a finger is down, the coasting
 * of a flick it let go of (`FLING_MS`), or any scroll that carries on a
 * finger's with no pause of `MOMENTUM_MS` (a long drag and its coasting can
 * outlast `FLING_MS`: the engine's pointercancel comes when the pan starts,
 * RVL-2). The app's own (the feed following the newest message, a jump) are
 * no scrolling of the user's, and a press right after one is a press.
 *
 * `scroll` does not bubble and is not composed, so it is heard in the capture
 * phase on each root a pressed element lies in: the document and every shadow
 * root on the way up, each listened to once and for good, as rows come and go.
 */

/**
 * How far a touch may wander and still be a press: Android's touch slop, 8 dp,
 * which is 10 of the page's px at the app's default 125% (state/scale.ts: a
 * `zoom` on <html>, which pointer events' coordinates are not scaled by).
 */
export const TOUCH_SLOP_PX = 10;

/** A scroll this recent means the content is still moving (a frame or two of a fling's coasting, with room to spare). */
export const MOMENTUM_MS = 150;

/** How long after the last finger lifts a scroll can still be its flick coasting. */
export const FLING_MS = 3000;

/** A finger down longer than this is taken as one whose lift was lost (no scroll is held that long). */
const STUCK_MS = 10_000;

/** Fingers down now, each with when it went down, and when the last one lifted (`performance.now()`). */
const fingers = new Map<number, number>();
let liftedAt = -Infinity;

/** Whether a scroll now is a finger's: one is down, or one let go of a flick lately. */
function fingerScrolls(now: number): boolean {
    for (const [id, at] of fingers) {
        if (now - at < STUCK_MS) return true;
        fingers.delete(id);
    }
    return now - liftedAt < FLING_MS;
}

// On the window, in the capture phase: ahead of everything, and a lift sent
// to the window itself is heard too.
if (typeof window !== 'undefined') {
    const down = (e: Event) => {
        if ((e as PointerEvent).pointerType === 'touch') fingers.set((e as PointerEvent).pointerId, performance.now());
    };
    const lift = (e: Event) => {
        const { pointerType, pointerId } = e as PointerEvent;
        if (pointerType !== 'touch' && !fingers.has(pointerId)) return;
        if (e.type === 'pointercancel') touchGen++;
        fingers.delete(pointerId);
        liftedAt = performance.now();
    };
    window.addEventListener('pointerdown', down, { capture: true, passive: true });
    window.addEventListener('pointerup', lift, { capture: true, passive: true });
    window.addEventListener('pointercancel', lift, { capture: true, passive: true });
}

/**
 * The app's own scrolls under way (`ownScroll`): until when a scroller's
 * scroll events are the app's, and the touch generation that set it. A
 * touch the engine takes for a pan (pointercancel) starts a new one, so
 * from then on the finger's scrolls count again.
 */
const own = new WeakMap<EventTarget, { until: number; gen: number }>();
let touchGen = 0;

/** When each scroller last scrolled under a finger, by `performance.now()`. */
const lastScroll = new WeakMap<EventTarget, number>();
/** The roots listened to. */
const heard = new WeakSet<Node>();
/** The presses under way, each with what stands it down. */
const presses = new Map<Element, () => void>();

/** The node above `n`, across a shadow root to its host. */
function up(n: Node): Node | null {
    return n.parentNode ?? ((n as ShadowRoot).host || null);
}

/** Whether `target` (an element, or the document scrolling the page) holds `el`. */
function holds(target: EventTarget, el: Element): boolean {
    if (target === document || target === window) return true;
    for (let n: Node | null = el; n; n = up(n)) if (n === target) return true;
    return false;
}

const onScroll = (e: Event) => {
    const target = e.target;
    if (!target) return;
    const now = performance.now();
    // Still moving from a finger's scroll (no pause since): the same motion.
    const last = lastScroll.get(target);
    const momentum = last !== undefined && now - last < MOMENTUM_MS;
    if (!momentum) {
        // The app moving the feed (it follows a new message, or keeps to the
        // bottom as the box changes): a press under way is still one (RVL-3).
        const mine = own.get(target);
        if (mine && mine.gen === touchGen && now < mine.until) return;
        if (!fingerScrolls(now)) return;
    }
    lastScroll.set(target, now);
    for (const [el, cancel] of [...presses]) if (holds(target, el)) cancel();
};

/** Listen for scrolls on every root `el` lies in (the document and each shadow root up from it). */
function hear(el: Element): void {
    for (let root: Node | null = el.getRootNode(); root; root = (root as ShadowRoot).host?.getRootNode() ?? null) {
        if (!heard.has(root)) {
            heard.add(root);
            root.addEventListener('scroll', onScroll, { capture: true, passive: true });
        }
        if (root === document || !(root as ShadowRoot).host) break;
    }
}

/** Start hearing the scrolls around `el` ahead of any touch on it (a row that comes onto the page). */
export function heedScrolls(el: Element): void {
    hear(el);
}

/** Whether anything `el` lies in scrolled within `MOMENTUM_MS`: the content under a touch is still moving. */
export function scrolledLately(el: Element, now = performance.now()): boolean {
    hear(el);
    const page = lastScroll.get(document) ?? lastScroll.get(window);
    if (page !== undefined && now - page < MOMENTUM_MS) return true;
    for (let n: Node | null = el; n; n = up(n)) {
        const at = lastScroll.get(n);
        if (at !== undefined && now - at < MOMENTUM_MS) return true;
    }
    return false;
}

/**
 * Stand the press on `el` down (`cancel`) at the first scroll of anything it
 * lies in. Returns the unwatch, for the press's end; a new watch on the same
 * element replaces the old.
 */
export function watchScrolls(el: Element, cancel: () => void): () => void {
    hear(el);
    presses.set(el, cancel);
    return () => {
        if (presses.get(el) === cancel) presses.delete(el);
    };
}

/**
 * The app is about to move `el` itself (it sets `scrollTop`, or glides with
 * `scrollTo`): its scroll events for the next `ms` are not a finger's, so
 * they stand no press down and leave no momentum behind. A touch the engine
 * takes for a pan meanwhile ends that. Call it where the app follows the
 * newest message or holds a feed to its bottom.
 */
export function ownScroll(el: EventTarget, ms = OWN_SCROLL_MS): void {
    const until = performance.now() + ms;
    const was = own.get(el);
    own.set(el, { until: was && was.gen === touchGen ? Math.max(was.until, until) : until, gen: touchGen });
}

/** How long a scroll the app sets is taken as its own: the engine's scroll event comes a frame or so later. */
export const OWN_SCROLL_MS = 250;

/** Whether a touch that went down at (x0, y0) and is now at (x, y) has left the slop. */
export function pastSlop(x0: number, y0: number, x: number, y: number): boolean {
    return Math.hypot(x - x0, y - y0) > TOUCH_SLOP_PX;
}
