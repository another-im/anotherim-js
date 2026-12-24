import { REST_MS } from './swipe-close.js';

/**
 * The chat list's sideways touch gestures: the tabs switched, and a row's
 * actions revealed.
 *
 * - A sideways swipe that starts anywhere but a row's start zone (its
 *   first `EDGE_SHARE` from its start, the left in a left-to-right
 *   language: the avatar) is a tab switch, both ways as in Telegram: toward the row's end (leftward)
 *   the next tab, toward its start (rightward) the one before; none past
 *   the first or the last. The list follows the finger with that tab's page
 *   beside it, sliding in from the side the finger left (tab-pager.ts), and
 *   let go past `TAB_FRACTION` of the list's width or flung that way it goes
 *   on to that page, else back (`tabStep`). With no tab that way it is
 *   nothing.
 * - A swipe toward the row's start (rightward, the
 *   owner's ruling of 2026-12-14) that starts in its start zone, on a row
 *   with actions, slides the row off its tiles, Close, Mute and Pin from
 *   the start inward (the design's "swipe open"), each fading and growing
 *   in as the row uncovers it; let go past `SNAP_PX` (or flung that way)
 *   it stays open, a tap on a tile runs it as the row's menu does. Dragged
 *   on past the open strip by `FULL_EXTRA_PX` the Close tile takes the whole
 *   strip, and let go there it closes the chat (the owner, 2026-12-24; it
 *   pinned before), a room we are in asking first; a row with no Close has
 *   no full swipe. A tap anywhere else,
 *   the list scrolled, the header or the tag bar pressed, the row dragged
 *   back, or another row revealed puts them away; one row at a time.
 * - A drag on a revealed row moves that row, back or on, from anywhere.
 *
 * Not by accident: a drag is
 * sideways once the finger has moved `LIST_SLOP_PX` clearly so (|dx| at
 * least `LIST_AXIS_RATIO` times |dy|) before it rested `REST_MS` (a long
 * press, the row's menu); one that went `VERTICAL_LOCK_PX` up or down
 * first is the list's scroll and stays so, and so is any press within
 * `SCROLL_REST_MS` of the list's last scroll (a flick's tail, or the
 * finger that stopped it). Both gestures count from where the drag was
 * claimed, so neither jumps by the slop. A mouse or a pen drags a row
 * open as a finger does (its main button, Ctrl+drag being the pins'), but
 * switches no tab (a touchpad's two fingers do, wheel-swipe.ts); never with
 * a second finger down, and on
 * Android never from the bands along either edge, which are the system's
 * back gesture (`SYSTEM_EDGE_PX`).
 *
 * The decisions are plain functions, for the tests; `ListSwipe` is the
 * gesture, one for the list.
 */

/** On Android, the bands along the edges where a drag is the system's back gesture. */
export const SYSTEM_EDGE_PX = 24;
/** A row's revealed tile: this wide, ... */
export const TILE_PX = 72;
/** ... this far from the next, ... */
export const TILE_GAP_PX = 6;
/** ... the strip inset this far from the row's start, ... */
export const STRIP_PAD_PX = 8;
/** ... and the row's content this far past the last tile when open. */
export const OPEN_PAST_PX = 10;
/** How far a row with `n` tiles slides open. */
export function revealWidth(n: number): number {
    return n > 0 ? STRIP_PAD_PX + n * TILE_PX + (n - 1) * TILE_GAP_PX + OPEN_PAST_PX : 0;
}
/** Dragged this far past open, the first tile (Close) takes the strip, and let go there it runs. */
export const FULL_EXTRA_PX = 34;
/** A full swipe stops this short of the row's far side. */
export const FULL_STOP_PX = 60;
/** Let go past this, the row stays open (the design's 70 px). */
export const SNAP_PX = 70;
/** How far the finger must travel before a drag is judged sideways or not. */
export const LIST_SLOP_PX = 24;
/** Sideways means |dx| at least this many times |dy| (under about 18 degrees). */
export const LIST_AXIS_RATIO = 3;
/** A drag that went this far up or down before it was judged is the scroll. */
export const VERTICAL_LOCK_PX = 10;
/** A press this soon after the list last scrolled starts no sideways drag. */
export const SCROLL_REST_MS = 150;
/** A row's start zone, where a swipe toward the start reveals its actions: this share of its width ... */
export const EDGE_SHARE = 0.2;
/** ... and never narrower than this. */
export const EDGE_MIN_PX = 64;
/** A tab swipe goes on to the next page past this share of the list's width ... */
export const TAB_FRACTION = 0.35;
/** ... or on a fling this fast (px per ms) ... */
export const TAB_FLING_PX_PER_MS = 0.6;
/** ... that went this far at least. */
export const TAB_FLING_MIN_PX = 48;
/** A reveal flung this fast (px per ms) settles the way it was flung ... */
export const REVEAL_FLING_PX_PER_MS = 0.6;
/** ... once out by this share of its tiles at least. */
const REVEAL_FLING_MIN_SHARE = 0.25;
/** Past the open strip with no full swipe to make, the row follows the finger this much slower ... */
const RUBBER = 0.3;
/** ... and no further than this past it. */
const RUBBER_MAX_PX = 40;

/** What stands against a sideways swipe starting at all. */
export interface RowSwipeStart {
    pointerType: string;
    primary: boolean;
    /** The button pressed (a mouse's main one is 0). */
    button?: number;
    /** The Android app, whose system back gesture owns both edges. */
    android: boolean;
    /** Where the finger went down, and the window's width. */
    x: number;
    width: number;
}

export function rowSwipeMayStart(s: RowSwipeStart): boolean {
    if (!s.primary) return false;
    if (s.pointerType !== 'touch') return (s.pointerType === 'mouse' || s.pointerType === 'pen') && !s.button;
    if (!s.android || !(s.width > 0)) return true;
    return s.x > SYSTEM_EDGE_PX && s.x < s.width - SYSTEM_EDGE_PX;
}

/** Whether a press at `x` on a row from `left` to `left + width` is in its start zone (the left, or the right right to left). */
export function inStartZone(x: number, left: number, width: number, rtl: boolean): boolean {
    if (!(width > 0)) return false;
    const zone = Math.max(EDGE_MIN_PX, EDGE_SHARE * width);
    return rtl ? left + width - x <= zone : x - left <= zone;
}

export type ListAxis = 'pending' | 'side' | 'none';

/** What a drag is, `elapsed` ms after the finger went down and (dx, dy) from where it did: undecided, sideways, or anything else (which it then stays). */
export function listAxis(dx: number, dy: number, elapsed: number): ListAxis {
    if (elapsed >= REST_MS) return 'none';
    if (Math.hypot(dx, dy) >= LIST_SLOP_PX) return Math.abs(dx) >= LIST_AXIS_RATIO * Math.abs(dy) ? 'side' : 'none';
    // Started up or down: the scroll's, whatever it does next.
    return Math.abs(dy) >= VERTICAL_LOCK_PX ? 'none' : 'pending';
}

export interface ListSwipeChoice {
    /** The drag started on a row with actions to reveal. */
    actions: boolean;
    /** That row's actions are out already. */
    revealed: boolean;
    /** The drag goes toward the row's start (rightward, or leftward right to left). */
    towardStart: boolean;
    /** It started in the row's start zone (`inStartZone`). */
    edge: boolean;
    /** There is a tab that way to switch to. */
    tabs: boolean;
}

export type ListSwipeKind = 'reveal' | 'tabs' | 'none';

/** Which gesture a sideways drag is (see the module's comment). */
export function listSwipeKind(c: ListSwipeChoice): ListSwipeKind {
    if (c.actions && c.revealed) return 'reveal';
    if (c.towardStart && c.edge && c.actions) return 'reveal';
    return c.tabs ? 'tabs' : 'none';
}

/**
 * How far a row is drawn toward its start for a drag at `dist` (toward the
 * start, from its rest) over tiles `full` wide: with the finger up to them;
 * past them with the finger still where a full swipe can be made (`stop`,
 * the furthest it may go, past `full`), else a rubber band, slower and
 * held short.
 */
export function revealOffset(dist: number, full: number, stop = 0): number {
    if (dist <= 0) return 0;
    if (dist <= full) return dist;
    if (stop > full) return Math.min(dist, stop);
    return Math.min(full + RUBBER_MAX_PX, full + (dist - full) * RUBBER);
}

/** Whether a row drawn `offset` open over tiles `full` wide is a full swipe (its first tile takes the strip). */
export function revealFull(offset: number, full: number): boolean {
    return full > 0 && offset > full + FULL_EXTRA_PX;
}

/** Whether a reveal of tiles `full` wide let go at `dist`, moving at `velocity` px/ms toward the start (negative is back), stays open. */
export function revealStays(dist: number, velocity: number, full: number): boolean {
    if (velocity >= REVEAL_FLING_PX_PER_MS && dist >= full * REVEAL_FLING_MIN_SHARE) return true;
    if (velocity <= -REVEAL_FLING_PX_PER_MS) return false;
    return dist > Math.min(SNAP_PX, full / 2);
}

/**
 * Whether a tab swipe claimed going `way` (1 rightward, -1 leftward), let go
 * at (dx, dy) from where it was claimed and moving at `velocity` px/ms along
 * x, goes on to that way's tab: still that way, not ended more up or down
 * than sideways, past a share of the width or on a fling that way; a fling
 * back is back however far it went.
 */
export function tabStep(dx: number, dy: number, velocity: number, width: number, way: 1 | -1): boolean {
    const forward = way * dx;
    const speed = way * velocity;
    if (forward <= 0) return false;
    if (Math.abs(dx) < Math.abs(dy)) return false;
    if (speed <= -TAB_FLING_PX_PER_MS) return false;
    const far = width > 0 && forward >= TAB_FRACTION * width;
    const flung = speed >= TAB_FLING_PX_PER_MS && forward >= TAB_FLING_MIN_PX;
    return far || flung;
}

/** The tab `step` (1 the next, -1 the one before) from `active` among `ids`; '' past either end. */
export function neighbourTab(ids: readonly string[], active: string, step: 1 | -1): string {
    const at = ids.indexOf(active);
    if (at < 0) return '';
    return ids[at + step] ?? '';
}

/** The row a press went down on, as the list gives it. */
export interface RowTarget {
    /** The row's key in the list (its account and JID). */
    key: string;
    /** How far it slides open over its tiles (`revealWidth`). */
    width: number;
    /** What a full swipe runs (the first tile's action), if it can be made. */
    full?: () => void;
}

export interface ListSwipeHost {
    /** The row `key` is being dragged or settling (its buttons drawn), or no longer is. */
    sliding(key: string, on: boolean): void;
    /** The row whose buttons are out ('' for none), and putting them out or away. */
    revealed(): string;
    reveal(key: string): void;
    /** Whether there is a tab `step` away (1 the next, -1 the one before) to switch to. */
    tabs(step: 1 | -1): boolean;
    /**
     * A tab swipe toward the tab `step` away was claimed on a list `width`
     * wide, the finger going `way` (1 rightward, -1 leftward): that tab's
     * page drawn beside it, to follow the finger; false when there is no
     * page to draw (reduced motion), the swipe then decided on release alone.
     */
    tabDragStart(width: number, step: 1 | -1, way: 1 | -1): boolean;
    /** The tab swipe is `offset` px forward of where it was claimed (0 at most back). */
    tabDragMove(offset: number): void;
    /** Let go: on to that tab or back, moving `velocity` px/ms forward. */
    tabDragEnd(next: boolean, velocity: number): void;
    /** When the list last scrolled (an event's timeStamp), for `SCROLL_REST_MS`. */
    scrolledAt(): number;
    /** The list's direction is right to left. */
    rtl(): boolean;
    /** The Android app. */
    android(): boolean;
}

/** A tap that put the buttons away opens nothing: its click, within this long of the press, is swallowed. */
const DISMISS_TAP_MS = 1500;
/** How long the snap back, or the slide out to the tiles, takes. */
const SETTLE_MS = 220;

interface Drag {
    id: number;
    x: number;
    y: number;
    t: number;
    /** Where the drag was claimed sideways: both gestures count from there. */
    x0: number;
    y0: number;
    /** A tab swipe's page follows the finger. */
    follows: boolean;
    /** A finger's (a mouse's or a pen's switches no tab). */
    touch: boolean;
    /** The way a tab swipe goes (1 rightward, -1 leftward), and to which tab (1 the next, -1 the one before). */
    way: 1 | -1;
    step: 1 | -1;
    /** The press was in its row's start zone. */
    edge: boolean;
    width: number;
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
    /** How wide the row's tiles are. */
    full: number;
    /** How far the row is drawn now, for a full swipe. */
    offset: number;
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
            button: e.button,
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
            x0: e.clientX,
            y0: e.clientY,
            follows: false,
            touch: e.pointerType === 'touch',
            way: 1,
            step: 1,
            edge: startZone(row ?? ((e.currentTarget as HTMLElement | null) ?? null), e.clientX, this.host.rtl()),
            width: 0,
            axis: 'pending',
            kind: 'none',
            rtl: this.host.rtl(),
            row: target ? row : null,
            target: row ? target : null,
            scroller: row ? null : ((e.currentTarget as HTMLElement | null) ?? null),
            base: onOpen ? (target?.width ?? 0) : 0,
            full: row ? (target?.width ?? 0) : 0,
            offset: 0,
            samples: [{ t: e.timeStamp, x: e.clientX }],
        };
        // Not the press that stops a flick, nor one just after it.
        const scrolled = this.host.scrolledAt();
        if (!ok || (scrolled > 0 && e.timeStamp - scrolled < SCROLL_REST_MS)) this.#drag.axis = 'none';
    }

    move = (e: PointerEvent) => {
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        if (!d.scroller && e.currentTarget !== d.row) d.scroller = (e.currentTarget as HTMLElement | null) ?? null;
        const dx = e.clientX - d.x;
        if (d.axis === 'pending') {
            d.axis = listAxis(dx, e.clientY - d.y, e.timeStamp - d.t);
            if (d.axis === 'side') {
                d.x0 = e.clientX;
                d.y0 = e.clientY;
                d.samples = [{ t: e.timeStamp, x: e.clientX }];
                this.#begin(d, dx);
            }
        }
        if (d.axis !== 'side') return;
        d.samples.push({ t: e.timeStamp, x: e.clientX });
        while (d.samples.length > 2 && e.timeStamp - d.samples[0]!.t > 100) d.samples.shift();
        const moved = e.clientX - d.x0;
        if (d.kind === 'reveal' && d.row) {
            const stop = d.target?.full ? width(d.row) - FULL_STOP_PX : 0;
            const off = revealOffset(d.base + toStart(moved, d.rtl), d.full, stop);
            d.offset = off;
            d.row.style.transform = off ? `translateX(${d.rtl ? -off : off}px)` : '';
            drawTiles(d.row, off, revealFull(off, d.full) && !!d.target?.full);
        } else if (d.kind === 'tabs' && d.follows) {
            this.host.tabDragMove(Math.min(d.width, Math.max(0, d.way * moved)));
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
        const dx = e.clientX - d.x0;
        const first = d.samples[0]!;
        const dt = e.timeStamp - first.t;
        const velocity = dt > 0 ? (e.clientX - first.x) / dt : 0;
        if (d.kind === 'tabs') {
            const next = e.type !== 'pointercancel' && tabStep(dx, e.clientY - d.y0, velocity, d.width, d.way);
            if (d.follows || next) this.host.tabDragEnd(next, d.way * velocity);
            return;
        }
        if (!d.row || !d.target) return;
        const key = d.target.key;
        const cancelled = e.type === 'pointercancel';
        // Flung back it is a change of mind, however far out the row still is.
        const full = !cancelled && !!d.target.full && revealFull(d.offset, d.full) && toStart(velocity, d.rtl) > -REVEAL_FLING_PX_PER_MS;
        const stays = !full && (cancelled ? d.base > 0 : revealStays(d.base + toStart(dx, d.rtl), toStart(velocity, d.rtl), d.full));
        // The row goes from where the finger left it to its place by the list's own transition.
        d.row.style.transition = '';
        d.row.style.transform = '';
        drawTiles(d.row, null, false);
        if (full) {
            if (this.host.revealed() === key) this.host.reveal('');
            this.#settle(key);
            d.target.full!();
        } else if (stays) {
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
            drawTiles(d.row, null, false);
        }
        if (d?.target) this.host.sliding(d.target.key, false);
        if (d?.kind === 'tabs' && d.follows) this.host.tabDragEnd(false, 0);
        this.#unsettle();
        if (this.host.revealed()) this.host.reveal('');
    }

    #begin(d: Drag, dx: number) {
        const actions = !!d.target && d.full > 0;
        const open = this.host.revealed();
        const towardStart = toStart(dx, d.rtl) > 0;
        // Telegram's way: toward the end (leftward) the next tab, toward the start the one before.
        d.way = dx < 0 ? -1 : 1;
        d.step = towardStart ? -1 : 1;
        d.kind = listSwipeKind({
            actions,
            revealed: actions && open === d.target!.key,
            towardStart,
            edge: d.edge,
            tabs: d.touch && this.host.tabs(d.step),
        });
        if (d.kind === 'none') {
            d.axis = 'none';
            return;
        }
        if (d.kind === 'tabs') {
            this.hide();
            capture(d.scroller, d.id);
            d.width = width(d.scroller);
            d.follows = this.host.tabDragStart(d.width, d.step, d.way);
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
        if (d?.kind === 'tabs' && d.follows) this.host.tabDragEnd(false, 0);
        if (!d || d.kind !== 'reveal' || !d.row || !d.target) return;
        d.row.style.transition = '';
        d.row.style.transform = '';
        drawTiles(d.row, null, false);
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

/** `v` (a distance or a speed along x) toward the row's start: rightward, or leftward right to left. */
function toStart(v: number, rtl: boolean): number {
    return rtl ? -v : v;
}

/**
 * The tiles under a dragged row (its list item's `--dx`, which the
 * stylesheet fades and grows each tile in by, and `full`, the first tile
 * across the strip), or (`offset` null) back to the stylesheet's.
 */
function drawTiles(row: HTMLElement, offset: number | null, full: boolean) {
    const li = row.parentElement;
    if (!li) return;
    if (offset === null) li.style.removeProperty('--dx');
    else li.style.setProperty('--dx', String(Math.round(offset)));
    // An attribute of its own: the list's re-render rewrites its class.
    li.toggleAttribute('data-full', full);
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

/** Whether a press at `x` is in the start zone of `el` (the row, or the list between rows). */
function startZone(el: HTMLElement | null, x: number, rtl: boolean): boolean {
    const box = el?.getBoundingClientRect();
    const w = box?.width || (typeof window === 'undefined' ? 0 : window.innerWidth);
    return inStartZone(x, box?.width ? box.left : 0, w, rtl);
}

export function width(el: HTMLElement | null): number {
    return el?.getBoundingClientRect().width || el?.clientWidth || (typeof window === 'undefined' ? 0 : window.innerWidth) || 0;
}
