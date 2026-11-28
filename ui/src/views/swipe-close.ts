/**
 * Swipe the open chat to the left to close it: at phone width, by touch, a deliberate leftward drag on
 * the chat takes it back to the chat list, as Back does. The chat follows
 * the finger and springs back when let go short.
 *
 * Not by accident:
 * - the drag must be clearly sideways (|dx| at least twice |dy|, under
 *   about 27 degrees) and to the left, settled once on the first clear
 *   movement (`SLOP_PX`): one that starts vertical is the feed's scroll and
 *   stays so;
 * - it closes only past `CLOSE_FRACTION` of the chat's width, or on a fling
 *   (`FLING_PX_PER_MS`) that went at least `FLING_MIN_FRACTION` of it;
 * - a finger that rests first (`REST_MS`) is a long press, not a swipe;
 * - never with text selected, messages being picked, the composer or any
 *   field holding the caret (the keyboard up), a sheet, a menu, a dialog or
 *   the media viewer over the chat, a second finger down;
 * - never from something with a sideways gesture of its own.
 *
 * The reply swipe (message-row.ts: a bubble dragged sideways, either way,
 * as Conversations' and Telegram's) shares the leftward direction, so the
 * two are told apart by where the finger lands: on a bubble it is the
 * reply; off one (the gutter beside it, the gaps and day lines between
 * messages, the header) it is this. A rightward drag on a bubble is only
 * the reply. A bubble reaching the right edge leaves that edge to this
 * one: a drag that starts within `EDGE_PX` of it closes, and the bubble's
 * reply swipe stands aside there (`inCloseEdge`). The same band along the
 * left edge is the system's back gesture (Android), so no reply starts
 * there either (`backEdgeTakes`).
 *
 * The decisions are plain functions, for the tests; `SwipeClose` is the
 * gesture on a chat view.
 */

/** How far the finger must travel before the drag is judged sideways or not. */
export const SLOP_PX = 12;
/** Sideways means |dx| at least this many times |dy|. */
export const AXIS_RATIO = 2;
/** Let go past this share of the width, the chat closes. */
export const CLOSE_FRACTION = 0.38;
/** A fling this fast to the left (px per ms) closes too ... */
export const FLING_PX_PER_MS = 0.8;
/** ... once it went this share of the width at least. */
export const FLING_MIN_FRACTION = 0.15;
/** A finger that rests this long before moving is a long press. */
export const REST_MS = 450;
/** The band along the right edge where a drag closes even over a bubble. */
export const EDGE_PX = 28;

export type SwipeAxis = 'pending' | 'close' | 'none';

/**
 * What a drag is, `elapsed` ms after the finger went down and (dx, dy)
 * from where it did: undecided yet, the close swipe, or anything else
 * (scroll, a rightward drag, a long press), which it then stays.
 */
export function swipeAxis(dx: number, dy: number, elapsed: number): SwipeAxis {
    const moved = Math.hypot(dx, dy) >= SLOP_PX;
    if (!moved) return elapsed >= REST_MS ? 'none' : 'pending';
    if (elapsed >= REST_MS) return 'none';
    return dx < 0 && -dx >= AXIS_RATIO * Math.abs(dy) ? 'close' : 'none';
}

/** Whether a close swipe let go at `dx`, moving at `velocity` px/ms (negative is leftward), closes a chat `width` wide. */
export function swipeCommits(dx: number, velocity: number, width: number): boolean {
    if (!(width > 0)) return false;
    const travelled = -dx;
    if (travelled >= CLOSE_FRACTION * width) return true;
    return velocity <= -FLING_PX_PER_MS && travelled >= FLING_MIN_FRACTION * width;
}

/** How far the chat is drawn to the left for a drag at `dx`: with the finger, never to the right. */
export function swipeOffset(dx: number, width: number): number {
    return Math.max(-Math.max(0, width), Math.min(0, dx));
}

/** Whether a press at `x` is in the band along the right edge of a window `width` wide. */
export function inCloseEdge(x: number, width: number): boolean {
    return width > 0 && x >= width - EDGE_PX;
}

/**
 * Whether a press at `x` belongs to the close swipe whatever it is on: the
 * right edge's band, at phone width (the only width the swipe closes at).
 * The bubble's reply swipe asks this and stands aside.
 */
export function closeEdgeTakes(x: number): boolean {
    if (typeof window === 'undefined' || typeof matchMedia !== 'function' || !matchMedia('(max-width: 720px)').matches) return false;
    return inCloseEdge(x, window.innerWidth);
}

/** Whether a press at `x` is in the band along the left edge, where the system's back gesture lives. */
export function inBackEdge(x: number): boolean {
    return x <= EDGE_PX;
}

/**
 * Whether a press at `x` belongs to the system's back gesture (Android's
 * swipe from the left edge), at phone width. The bubble's reply swipe asks
 * this and stands aside.
 */
export function backEdgeTakes(x: number): boolean {
    if (typeof window === 'undefined' || typeof matchMedia !== 'function' || !matchMedia('(max-width: 720px)').matches) return false;
    return inBackEdge(x);
}

/** What stands against a swipe starting, gathered by the chat view. */
export interface SwipeStart {
    pointerType: string;
    primary: boolean;
    /** One pane: the phone layout. */
    narrow: boolean;
    /** Text is selected somewhere. */
    textSelected: boolean;
    /** Messages are being picked. */
    picking: boolean;
    /** A field has the caret: the composer, the search bar (the keyboard is up). */
    typing: boolean;
    /** A sheet, a menu, a dialog or the media viewer is over the chat. */
    covered: boolean;
    /** The press is on the feed or the header, not the composer or a bar of its own. */
    onChat: boolean;
    /** The press is on something with a sideways gesture of its own (a bubble, a slider, a strip that scrolls sideways). */
    ownGesture: boolean;
    /** The press is in the right edge's band, where a bubble's own gesture yields. */
    atEdge: boolean;
}

export function swipeMayStart(s: SwipeStart): boolean {
    if (s.pointerType !== 'touch' || !s.primary || !s.narrow) return false;
    if (s.textSelected || s.picking || s.typing || s.covered || !s.onChat) return false;
    return !s.ownGesture || s.atEdge;
}

/** Elements whose sideways drag is their own. */
const OWN_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'AUDIO', 'VIDEO', 'AIM-COMPOSER']);

/**
 * Whether a press's path, innermost first, crosses something with a
 * sideways gesture of its own before `stop`: a message's bubble (the reply
 * swipe), a field, a player, anything marked `data-own-swipe`, or an
 * element that scrolls sideways.
 */
export function ownHorizontalGesture(path: readonly EventTarget[], stop: EventTarget): boolean {
    for (const n of path) {
        if (n === stop) return false;
        if (!(n instanceof HTMLElement)) continue;
        if (OWN_TAGS.has(n.tagName) || n.isContentEditable) return true;
        if (n.classList.contains('bubble') || n.hasAttribute('data-own-swipe')) return true;
        if (n.scrollWidth > n.clientWidth + 1) {
            const o = getComputedStyle(n).overflowX;
            if (o === 'auto' || o === 'scroll') return true;
        }
    }
    return false;
}

/**
 * Whether a press's path, innermost first, crosses something inside a
 * bubble with a sideways drag of its own before `stop` (the bubble): a
 * slider, a field, a player's own controls, anything marked
 * `data-own-swipe`, or an element that scrolls sideways. A bubble's reply
 * swipe, either way, does not start from one. Unlike
 * `ownHorizontalGesture`, a bare picture, clip or GIF is not one: a
 * video or audio only with its controls showing.
 */
export function innerSidewaysGesture(path: readonly EventTarget[], stop: EventTarget): boolean {
    for (const n of path) {
        if (n === stop) return false;
        if (!(n instanceof HTMLElement)) continue;
        if (n instanceof HTMLInputElement) {
            if (n.type === 'range' || n.type === 'text' || n.type === 'search') return true;
            continue;
        }
        if (n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable) return true;
        if ((n.tagName === 'VIDEO' || n.tagName === 'AUDIO') && n.hasAttribute('controls')) return true;
        if (n.hasAttribute('data-own-swipe')) return true;
        if (n.scrollWidth > n.clientWidth + 1) {
            const o = getComputedStyle(n).overflowX;
            if (o === 'auto' || o === 'scroll') return true;
        }
    }
    return false;
}

export interface SwipeCloseHost {
    /** The element that follows the finger. */
    readonly element: HTMLElement;
    /** Whether a press may start the swipe (`swipeMayStart` over the view's state). */
    mayStart(e: PointerEvent): boolean;
    /** The swipe went through: back to the chat list. */
    close(): void;
}

/** How long the snap back, or the slide out, takes. */
const SETTLE_MS = 200;

/**
 * The gesture on a chat view: pointer events on its element, the
 * element's transform while the finger drags it, the snap back or the
 * slide out on letting go.
 */
export class SwipeClose {
    #drag: { id: number; x: number; y: number; t: number; axis: SwipeAxis; dx: number; samples: Array<{ t: number; x: number }> } | null = null;
    #fingers = new Set<number>();
    #swallowUntil = 0;
    #settle: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly host: SwipeCloseHost) {}

    /** A swipe is under way: the view keeps the feed from scrolling meanwhile. */
    get active(): boolean {
        return this.#drag?.axis === 'close';
    }

    down = (e: PointerEvent) => {
        if (e.pointerType === 'touch') this.#fingers.add(e.pointerId);
        if (this.#fingers.size > 1) {
            this.#abort();
            return;
        }
        if (this.#drag || !this.host.mayStart(e)) return;
        this.#drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, axis: 'pending', dx: 0, samples: [{ t: e.timeStamp, x: e.clientX }] };
    };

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
                try {
                    this.host.element.setPointerCapture?.(d.id);
                } catch {
                    // A made-up pointer: the drag goes on uncaptured.
                }
                this.host.element.style.transition = 'none';
            }
        }
        if (d.axis !== 'close') return;
        d.dx = dx;
        d.samples.push({ t: e.timeStamp, x: e.clientX });
        while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > 100) d.samples.shift();
        this.#draw(dx);
    };

    up = (e: PointerEvent) => {
        this.#fingers.delete(e.pointerId);
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        this.#drag = null;
        if (d.axis !== 'close') return;
        // The click a touch sends after its drag lands on whatever was under it: it is not one.
        this.#swallowUntil = e.timeStamp + 500;
        const first = d.samples[0]!;
        const dt = e.timeStamp - first.t;
        const velocity = dt > 0 ? (e.clientX - first.x) / dt : 0;
        const width = this.#width();
        const dx = e.clientX - d.x;
        if (e.type !== 'pointercancel' && swipeCommits(dx, velocity, width)) this.#out(width);
        else this.#back();
    };

    /** A click right after a drag, swallowed (a capture listener on the view). */
    click = (e: MouseEvent) => {
        if (e.timeStamp <= this.#swallowUntil) {
            e.preventDefault();
            e.stopPropagation();
        }
        this.#swallowUntil = 0;
    };

    /** The feed's touchmove, cancelled while the chat is being dragged. */
    touchmove = (e: TouchEvent) => {
        if (this.active && e.cancelable) e.preventDefault();
    };

    /** The view goes: nothing left drawn or pending. */
    cancel() {
        this.#drag = null;
        this.#fingers.clear();
        clearTimeout(this.#settle);
        this.#reset();
    }

    #abort() {
        const was = this.active;
        this.#drag = null;
        if (was) this.#back();
    }

    #width(): number {
        return this.host.element.getBoundingClientRect().width || this.host.element.clientWidth || window.innerWidth || 0;
    }

    #draw(dx: number) {
        const width = this.#width();
        const off = swipeOffset(dx, width);
        const s = this.host.element.style;
        s.transform = off ? `translateX(${off}px)` : '';
        s.opacity = off && width ? String(1 - 0.35 * Math.min(1, -off / width)) : '';
    }

    #back() {
        const s = this.host.element.style;
        if (reducedMotion()) {
            this.#reset();
            return;
        }
        s.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.33, 1, 0.68, 1), opacity ${SETTLE_MS}ms ease-out`;
        s.transform = '';
        s.opacity = '';
        clearTimeout(this.#settle);
        this.#settle = setTimeout(() => this.#reset(), SETTLE_MS + 20);
    }

    #out(width: number) {
        const s = this.host.element.style;
        if (reducedMotion()) {
            this.host.close();
            this.#reset();
            return;
        }
        s.transition = `transform ${SETTLE_MS}ms ease-out, opacity ${SETTLE_MS}ms ease-out`;
        s.transform = `translateX(${-width}px)`;
        s.opacity = '0.4';
        clearTimeout(this.#settle);
        this.#settle = setTimeout(() => {
            this.host.close();
            this.#reset();
        }, SETTLE_MS);
    }

    #reset() {
        const s = this.host.element.style;
        s.transition = '';
        s.transform = '';
        s.opacity = '';
    }
}

function reducedMotion(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
