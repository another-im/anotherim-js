import { countText, mutedBadge } from './badge.js';
import { css, html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from 'lit';
import { keyOf } from '../protocol/message-key.js';
import { isDark, isNotice, type Message } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { icon } from './icon.js';
import { ownScroll } from './touch-press.js';

/*
 * The feed's following rules, shared by the chat's timeline and a thread's
 * pane (the owner, 2026-12-03: "the thread needs all the same rules as a
 * normal chat"). The pieces both draw the same way are here: what counts as
 * news on the arrow (`countsUnread`, `arrivals`), the row at the top of the
 * viewport a page landing above keeps in place (`topRow`), and the round
 * arrow to the newest with its badge (`latestArrow`, grey in a muted chat).
 * `FeedFollow` puts them together for a feed with none of the timeline's
 * other duties (a kept viewport, the pinned strip): the thread pane's. A
 * jump there may leave the window off the thread's newest rows: the feed
 * then pages forward near its end, and the arrow reads the newest again.
 */

/**
 * Whether libtacky counts a row in the chat's unread (messagestore's
 * unreadTally): someone else's message, not a call's line, an unreadable
 * placeholder or run, a notice or a tombstone. What the "New messages"
 * divider counts back over, and the arrow's badge counts.
 */
export function countsUnread(m: Message): boolean {
    return !m.is_outgoing && !m.retracted && !isDark(m) && m.content?.type !== 'call' && m.content?.type !== 'unreadable' && !isNotice(m);
}

/**
 * The stamp of our newest line the server has, 0 for none: what stands above
 * it is read, whichever device of ours wrote it (libtacky since 1.5-rc7).
 */
export function answeredTo(rows: readonly Message[]): number {
    for (let i = rows.length - 1; i >= 0; i--) {
        const m = rows[i]!;
        if (m.is_outgoing && !m.server_status && m.content?.type !== 'call' && !isNotice(m)) return m.timestamp;
    }
    return 0;
}

/**
 * `answeredTo` of `now` where that line came since `before`, else 0: one the
 * window held already is in libtacky's read point.
 */
export function newlyAnswered(before: readonly Message[], now: readonly Message[]): number {
    const ts = before.length ? answeredTo(now) : 0;
    return ts > answeredTo(before) ? ts : 0;
}

/**
 * The rows of `now` past the newest of `before` that are news on the
 * arrow's badge: incoming ones, not a tombstone stored as a row of its own
 * (an archive's retracted `<New>`) nor a notice.
 */
export function arrivals(before: readonly Message[], now: readonly Message[]): number {
    return arrivalStamps(before, now).length;
}

/** The stamps of `arrivals`' rows, oldest first: the chat's arrow counts each off as it comes into view. */
export function arrivalStamps(before: readonly Message[], now: readonly Message[]): number[] {
    if (!before.length) return [];
    const last = before[before.length - 1]!.timestamp;
    const out: number[] = [];
    for (let i = now.length - 1; i >= 0; i--) {
        const m = now[i]!;
        if (m.timestamp <= last) break;
        if (!m.is_outgoing && !m.retracted && !isNotice(m)) out.push(m.timestamp);
    }
    return out.reverse();
}

/**
 * The row at the top of the viewport, and how far below the top its own
 * top is, for a placement to keep it there when rows are put in above
 * from it. The rows stand in one column, oldest first, so their bottoms
 * only grow down the list and the first one past the top is found by
 * halving: asked before every redraw of the feed, a walk from the oldest
 * read two offsets of every row above the viewport -- all of them, in a
 * feed held to the bottom -- and a catch-up redraws the feed it is
 * growing time after time.
 */
export function topRow(el: HTMLElement): { key: string; ts: number; offset: number } | null {
    const top = el.scrollTop;
    const rows = el.querySelectorAll<HTMLElement>('[data-key]');
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const row = rows[mid]!;
        if (row.offsetTop + row.offsetHeight > top) hi = mid;
        else lo = mid + 1;
    }
    const row = rows[lo];
    return row ? { key: row.dataset.key ?? '', ts: Number(row.dataset.ts) || 0, offset: row.offsetTop - top } : null;
}

/**
 * A row brought into the feed's view, and nothing else moved: a jump's
 * `scrollIntoView` scrolls every box up the tree that can scroll, an
 * `overflow: hidden` one too, so a row the feed could not centre (one near
 * its end) took the window's shell up by whatever hung under its bottom
 * edge, the headers went off the top and an empty strip showed under the
 * composer. The feed keeps where the jump put it; every box outside it
 * goes back to where it was, in the same task, before anything is painted.
 */
export function revealIn(feed: HTMLElement, row: HTMLElement, block: ScrollLogicalPosition): void {
    const outer: [Element, number, number][] = [];
    for (let n: Node | null = feed.parentNode; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) {
        if (n instanceof Element) outer.push([n, n.scrollTop, n.scrollLeft]);
    }
    row.scrollIntoView({ block });
    for (const [box, top, left] of outer) {
        if (box.scrollTop !== top) box.scrollTop = top;
        if (box.scrollLeft !== left) box.scrollLeft = left;
    }
}

/**
 * The round arrow to the newest row, 44 px, what arrived since on its
 * badge (shortened past 999, countText): the accent's, or grey in a muted chat,
 * as its row's badge in the list and Telegram's arrow have it.
 */
export function latestArrow(o: { n: number; muted: boolean; back?: boolean; onClick: () => void }): TemplateResult {
    const { n } = o;
    const label = o.back
        ? n
            ? tn('Back to where you were reading, {n} new', 'Back to where you were reading, {n} new', n)
            : t('Back to where you were reading')
        : n
          ? tn('Jump to the latest message, {n} new', 'Jump to the latest message, {n} new', n)
          : t('Jump to the latest message');
    return html`<button class="latest" title=${label} aria-label=${label} @click=${o.onClick}>
        ${icon('keyboardArrowDown', 24)}${n ? html`<span class="badge ${o.muted ? 'badge--muted' : ''}" aria-hidden="true">${countText(n)}</span>` : nothing}
    </button>`;
}

/** The arrow's look (`latestArrow`): over the feed's bottom end, clear of its scrollbar (`--feed-bar`). */
export const latestArrowStyles = css`
    .latest {
        position: absolute;
        inset-inline-end: max(16px, calc(var(--feed-bar, 0px) + 10px));
        bottom: 14px;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        background: var(--surface);
        border: var(--hairline-width) solid var(--hairline);
        box-shadow: var(--shadow-raised);
        color: var(--text-dim);
        z-index: 2;
    }

    .latest:hover {
        color: var(--text-primary);
    }

    /* What arrived while the reader was up in the history: centred on
       the button's top, never wider than the button (#157). */
    .latest .badge {
        position: absolute;
        top: -9px;
        left: 50%;
        transform: translateX(-50%);
        box-sizing: border-box;
        min-width: 18px;
        max-width: 100%;
        overflow: hidden;
        height: 18px;
        padding: 0 5px;
        border-radius: var(--radius-control);
        background: var(--accent-fill);
        color: var(--text-on-accent);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        line-height: 18px;
        text-align: center;
        pointer-events: none;
    }

    /* A muted chat's count: grey, as its row's badge in the list (badge.ts). */
    ${mutedBadge}
`;

/** Within this many pixels of the end, the feed is at the newest row. */
const AT_BOTTOM = 10;
/** Within this many before a redraw, the reader was following. */
const FOLLOWING = 40;
/** An own row this soon after a send from here is that send. */
const SENT_MS = 15_000;
/**
 * A finger lifted, the feed counts as still moving until it has sent no
 * scroll event for this long: the fling's momentum, which a write to
 * `scrollTop` would stop dead or throw back.
 */
const SETTLE_MS = 150;
/** The keys that scroll a feed up (Space only with Shift). */
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home', ' ']);

export interface FeedFollowSource {
    /** The feed's scroller. */
    scroller(): HTMLElement | null;
    /** The rows it draws, oldest first, a key and a stamp each. */
    rows(): readonly Message[];
    /** The window holds the newest rows (no newer page to read). */
    atTail(): boolean;
    /** Scrolled near the top: the next older page. */
    loadOlder(): void;
    /** Scrolled near the end of a window off the tail (a jump's): the next newer page. */
    loadNewer?(): void;
    /** The arrow pressed in a window off the tail: the newest page read again. */
    toTail?(): void;
    /** The field holds words being typed: an answer is on its way, so the reader follows. */
    typing?(): boolean;
    /** The arrow's state changed: draw it again. */
    changed?(): void;
}

/**
 * The timeline's following rules for a feed of its own (the thread pane's):
 * held to the newest row while the reader is there, the content growing
 * under it (a picture decoding, a row going up) or not; a row arriving
 * while they read further up leaves the viewport alone and counts on the
 * arrow; our own message sent from here takes the feed down whatever the
 * reader was doing (`sent`); a page of older rows landing above keeps the
 * row at the top where it was; the newest row reached clears the count.
 *
 * The reader's own hand is never fought (the owner, 2026-12-05, a phone:
 * the thread "trembles and doesn't scroll"), as the timeline's
 * `#unpinListener` has it: their finger, wheel or key moving the feed up
 * lets go of the newest row at once, before any scroll event says so, and
 * while a finger is on the feed or its fling is still running nothing here
 * writes `scrollTop` -- no hold to the bottom as the content or the box
 * changes size (the soft keyboard, the visual viewport), no arrival taken
 * down to, no page kept in place (the engine's own scroll anchoring keeps
 * that). What was owed is settled once the feed is still. A redraw that
 * brings no newer row leaves a reader who is not held where they are,
 * however near the bottom.
 */
export class FeedFollow implements ReactiveController {
    #host: ReactiveControllerHost;
    #src: FeedFollowSource;
    /** Held to the newest row. */
    #pinned = true;
    #wasFollowing = true;
    /** The window held the newest rows before this draw: a newer row then is an arrival, not a page read forward. */
    #wasAtTail = true;
    #anchor: { key: string; offset: number } | null = null;
    /** The rows the last draw showed. */
    #before: readonly Message[] = [];
    #drawnNewest = '';
    #drawnOldest = '';
    #lastTop = 0;
    #sentAt = 0;
    #resize: ResizeObserver | null = null;
    #observed: HTMLElement | null = null;
    /** The scroller the hand's listeners are on. */
    #handled: HTMLElement | null = null;
    /** A finger is on the feed. */
    #touching = false;
    /** Until when a lifted finger's fling may still be moving the feed (`SETTLE_MS` past its last scroll); 0 when none is. */
    #settleUntil = 0;
    #settleTimer: ReturnType<typeof setTimeout> | undefined;
    /** What arrived while the reader was up in the feed. */
    unseen = 0;
    /** The newest row is on screen. */
    atBottom = true;

    constructor(host: ReactiveControllerHost, src: FeedFollowSource) {
        this.#host = host;
        this.#src = src;
        host.addController(this);
    }

    hostConnected(): void {
        if (typeof ResizeObserver !== 'undefined') this.#resize = new ResizeObserver(() => this.#grew());
    }

    hostDisconnected(): void {
        this.#resize?.disconnect();
        this.#resize = null;
        this.#observed = null;
        this.#listen(null);
        clearTimeout(this.#settleTimer);
        this.#touching = false;
        this.#settleUntil = 0;
    }

    /** A finger is on the feed now. */
    get touching(): boolean {
        return this.#touching;
    }

    /** A finger on the feed, or its fling still running: nothing here moves the feed. */
    get handsOn(): boolean {
        return this.#touching || (this.#settleUntil > 0 && performance.now() < this.#settleUntil);
    }

    /** The hand's listeners onto `el` (off the last scroller). */
    #listen(el: HTMLElement | null): void {
        if (el === this.#handled) return;
        const old = this.#handled;
        if (old) {
            old.removeEventListener('touchstart', this.#hand);
            old.removeEventListener('touchmove', this.#hand);
            old.removeEventListener('touchend', this.#hand);
            old.removeEventListener('touchcancel', this.#hand);
            old.removeEventListener('wheel', this.#hand);
            old.removeEventListener('keydown', this.#hand);
        }
        this.#handled = el;
        if (!el) return;
        const o = { passive: true };
        el.addEventListener('touchstart', this.#hand, o);
        el.addEventListener('touchmove', this.#hand, o);
        el.addEventListener('touchend', this.#hand, o);
        el.addEventListener('touchcancel', this.#hand, o);
        el.addEventListener('wheel', this.#hand, o);
        el.addEventListener('keydown', this.#hand, o);
    }

    /** The reader's own hand on the feed (see the class's comment). */
    #hand = (e: Event): void => {
        switch (e.type) {
            case 'touchstart':
                this.#touching = true;
                clearTimeout(this.#settleTimer);
                return;
            case 'touchend':
            case 'touchcancel':
                if ((e as TouchEvent).touches?.length) return;
                this.#touching = false;
                this.#settle();
                return;
            case 'touchmove':
                break;
            case 'wheel':
                if ((e as WheelEvent).deltaY >= 0) return;
                break;
            case 'keydown': {
                const k = e as KeyboardEvent;
                if (!UP_KEYS.has(k.key) || (k.key === ' ' && !k.shiftKey)) return;
                break;
            }
            default:
                return;
        }
        // Moved by hand: no longer held to the newest row (the bottom
        // reached again holds it again, `measure`).
        this.#pinned = false;
        this.#sentAt = 0;
    };

    /** The finger lifted, or the fling sent another scroll: still moving until `SETTLE_MS` of quiet. */
    #settle(): void {
        this.#settleUntil = performance.now() + SETTLE_MS;
        clearTimeout(this.#settleTimer);
        this.#settleTimer = setTimeout(() => this.#settled(), SETTLE_MS + 10);
    }

    /** The feed still again: where it is measured, and a hold to the newest row kept meanwhile put right. */
    #settled(): void {
        this.#settleUntil = 0;
        if (this.#touching) return;
        this.measure();
        this.#grew();
        this.#src.changed?.();
    }

    /** A new feed (another thread): following its newest row, nothing counted. */
    reset(): void {
        this.#pinned = true;
        this.#wasFollowing = true;
        this.#wasAtTail = true;
        this.#before = [];
        this.#drawnNewest = '';
        this.#drawnOldest = '';
        this.#sentAt = 0;
        this.unseen = 0;
        this.atBottom = true;
    }

    /** Our own message sent from here: the feed goes to it, wherever the reader was. */
    sent(): void {
        this.#sentAt = Date.now();
        this.#pinned = true;
        this.#host.requestUpdate();
    }

    /** Placed off the newest row on purpose (the "New messages" divider): not held to it. */
    unpin(): void {
        this.#pinned = false;
        this.#sentAt = 0;
    }

    /** The arrow pressed: to the newest row, the newest page read again if a jump left it. */
    toLatest = (): void => {
        const el = this.#src.scroller();
        this.unseen = 0;
        this.#pinned = true;
        if (!this.#src.atTail() && this.#src.toTail) this.#src.toTail();
        else if (el) el.scrollTop = el.scrollHeight;
        this.measure();
        this.#src.changed?.();
    };

    hostUpdate(): void {
        const el = this.#src.scroller();
        this.#wasAtTail = this.#src.atTail();
        this.#wasFollowing = !el || this.#pinned || el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOWING || !!this.#src.typing?.();
        const top = el ? topRow(el) : null;
        this.#anchor = top ? { key: top.key, offset: top.offset } : null;
    }

    hostUpdated(): void {
        const el = this.#src.scroller();
        if (!el) return;
        if (this.#resize && el !== this.#observed) {
            this.#resize.disconnect();
            this.#observed = el;
            this.#resize.observe(el);
            for (const c of el.children) this.#resize.observe(c);
        }
        this.#listen(el);
        const rows = this.#src.rows();
        const newest = keyOf(rows[rows.length - 1]);
        const oldest = keyOf(rows[0]);
        const newer = newest !== this.#drawnNewest;
        const older = !!oldest && !!this.#drawnOldest && oldest !== this.#drawnOldest && !newer;
        const ours = newer && !!rows[rows.length - 1]?.is_outgoing && Date.now() - this.#sentAt < SENT_MS;
        this.#drawnNewest = newest;
        this.#drawnOldest = oldest;
        // A newer row followed down to (rule 1: at the bottom, or typing an
        // answer), our own send, or held: the newest row. Any other redraw
        // -- a receipt, a reaction, a picture, a presence, a page read
        // forward in a window a jump left off the tail -- leaves a reader
        // who is not held where they are, near the bottom or not.
        const atTail = this.#src.atTail();
        const follow = (newer && this.#wasFollowing && atTail) || ours || (this.#pinned && (atTail || (!!this.#sentAt && Date.now() - this.#sentAt < SENT_MS)));
        const hands = this.handsOn;
        if (follow && !hands) {
            this.#pinned = true;
            if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) {
                // The app's scroll: a long press under way stays one (touch-press.ts).
                ownScroll(el);
                el.scrollTop = el.scrollHeight;
            }
        } else if (older && this.#anchor && !hands && !this.#pinned) {
            // A page landed above: the row that was at the top stays there.
            // Under the finger the engine's scroll anchoring keeps it; a
            // write would stop the fling.
            const row = el.querySelector<HTMLElement>(`[data-key="${CSS.escape(this.#anchor.key)}"]`);
            const top = row ? row.offsetTop - this.#anchor.offset : el.scrollTop;
            if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
        } else if (newer && this.#wasAtTail && !(follow && this.#pinned)) {
            // A line of ours among them, from another device: read there, what stood above it is not counted.
            const own = newlyAnswered(this.#before, rows);
            const past = own > 0;
            const n = arrivals(past ? rows.filter((m) => m.timestamp <= own) : this.#before, rows);
            if (n || (past && this.unseen)) {
                this.unseen = past ? n : this.unseen + n;
                this.#src.changed?.();
            }
        }
        // What this draw showed: the next one's arrivals are counted past it.
        this.#before = rows;
        this.measure();
    }

    /** The content or the box changed size: held to the newest row, the feed stays there. */
    #grew(): void {
        const el = this.#src.scroller();
        if (!el || !this.#pinned || this.handsOn) return;
        if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) {
            ownScroll(el);
            el.scrollTop = el.scrollHeight;
        }
        this.#lastTop = el.scrollTop;
    }

    /** Where the feed is: following or not, the count cleared at the newest row. */
    measure(): void {
        const el = this.#src.scroller();
        if (!el) return;
        const rose = el.scrollTop < this.#lastTop - 1;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM;
        if (atBottom) {
            if (this.#src.atTail()) this.#pinned = true;
        } else if (rose) {
            this.#pinned = false;
            this.#sentAt = 0;
        }
        this.#lastTop = el.scrollTop;
        let changed = atBottom !== this.atBottom;
        this.atBottom = atBottom;
        if (atBottom && this.unseen && this.#src.atTail()) {
            this.unseen = 0;
            changed = true;
        }
        if (changed) this.#src.changed?.();
    }

    /** The feed's scroll event: measured, and older rows asked for near the top. */
    onScroll = (): void => {
        // A fling after the finger lifted: still moving.
        if (!this.#touching && this.#settleUntil) this.#settle();
        this.measure();
        const el = this.#src.scroller();
        if (el && el.scrollTop < 200) this.#src.loadOlder();
        if (el && !this.#src.atTail() && el.scrollHeight - el.scrollTop - el.clientHeight < 200) this.#src.loadNewer?.();
    };

    /** Whether the arrow shows: off the newest row. */
    get away(): boolean {
        return !(this.atBottom && this.#src.atTail());
    }
}
