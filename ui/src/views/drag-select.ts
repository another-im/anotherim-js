import type { Message } from '../protocol/model.js';
import { selectable, type Selection } from '../state/selection.js';

/**
 * Picking messages by sweeping over them: the chat view's gesture for
 * selection mode (the user: "we need a way to select messages, ideally if
 * we just hold left mouse button and scroll").
 *
 * A mouse (or pen): the left button pressed on a message and dragged onto
 * another row picks every message from the first to the one under the
 * pointer, dragging back gives them up again, and holding the pointer in
 * the band along the feed's top or bottom edge scrolls the feed, faster
 * the deeper it goes, the run following. The wheel scrolls as ever while
 * the button is held, and the run follows that too. A drag that stays on
 * the row it began in is the engine's own text selection, untouched, so a
 * phrase can still be picked out of one bubble; the moment the pointer
 * reaches another row the text selection is let go and rows are picked
 * instead. Ctrl-click (Cmd-click) picks or unpicks one message, and
 * Shift-click picks the run from the last one so picked (`Selection`).
 * None of this begins on something that does a thing of its own when
 * pressed: a link, a button, a reaction chip, a player, a picture.
 *
 * A finger: the long press selects the message and does nothing more
 * (the user, 2026-10-23: "1s hold... to open popup you need to release and
 * hold again"). Let go where it is and the message stays picked, no menu;
 * move the finger onto other rows instead and they are picked as the mouse
 * picks them, the edge band scrolling the same way. A long press on a
 * message that is already picked is the one that opens the bubble's menu,
 * at once, where the finger rests. While the finger sweeps the feed does
 * not scroll under it (the `touchmove` is cancelled); a plain tap in
 * selection mode picks or unpicks, as before.
 *
 * Everything is kept by timestamp: the rows are an unkeyed list that lit
 * reuses, and a page of older history landing above, which the edge band
 * asks for by scrolling up, moves every index.
 */
export interface DragSelectHost {
    /** The scrolling feed whose rows are swept. */
    readonly scroller: HTMLElement | null | undefined;
    /** The window of history, oldest first. */
    readonly messages: readonly Message[];
    /** The open chat's selection, or null without a store. */
    readonly selection: Selection | null;
    /** A long press on a message already picked: the bubble's menu, where the finger rests. */
    openMenu(ts: number, x: number, y: number): void;
    /** A sweep across rows is on or over: the view stops the engine's text selection meanwhile. */
    sweeping(on: boolean): void;
}

/** How deep the band along each edge is, at most (a quarter of a short feed). */
export const EDGE_PX = 56;
/** How far a tick of the edge band scrolls with the pointer at, or past, the edge. */
export const EDGE_SPEED_PX = 24;
/** How often the edge band scrolls. */
export const EDGE_TICK_MS = 16;

/** What a press on any of these does is its own: no sweep begins there. */
const OWN_PRESS = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'TEXTAREA',
    'SELECT',
    'LABEL',
    'SUMMARY',
    'VIDEO',
    'AUDIO',
    'IMG',
    'AIM-VOICE-NOTE',
    'AIM-VIDEO-NOTE',
    'AIM-COMPOSER',
]);

/** Whether the press at `path` landed on a control inside the row rather than on the message. */
export function pressIsOwn(path: readonly EventTarget[]): boolean {
    for (const n of path) {
        if (!(n instanceof Element)) continue;
        if (n.tagName === 'AIM-MESSAGE-ROW') return false;
        if (OWN_PRESS.has(n.tagName)) return true;
        if (n.classList.contains('reactions')) return true;
        const role = n.getAttribute('role');
        if (role === 'button' || role === 'link' || role === 'slider') return true;
        if ((n as HTMLElement).isContentEditable) return true;
    }
    return false;
}

interface Sweep {
    finger: boolean;
    id: number;
    from: number;
    x: number;
    y: number;
    /** Rows are being picked (the pointer has reached another row). */
    rows: boolean;
}

export class DragSelect {
    #host: DragSelectHost;
    #sweep: Sweep | null = null;
    #speed = 0;
    #timer: ReturnType<typeof setInterval> | undefined;
    /** The click that follows a gesture this took is not a tap on a bubble. */
    #swallow = false;
    #swallowTimer: ReturnType<typeof setTimeout> | undefined;
    /** A modifier click was taken at pointerdown: its mousedown must not start a text selection. */
    #tookDown = false;

    constructor(host: DragSelectHost) {
        this.#host = host;
    }

    /** Whether a sweep is under way. */
    get active(): boolean {
        return !!this.#sweep;
    }

    /** Whether rows (not text) are being picked. */
    get sweepingRows(): boolean {
        return !!this.#sweep?.rows;
    }

    /** The feed's `pointerdown`: a mouse or pen press on a message. */
    down = (e: PointerEvent) => {
        this.#swallow = false;
        this.#tookDown = false;
        if (e.pointerType === 'touch' || e.button !== 0 || this.#sweep) return;
        const sel = this.#host.selection;
        const path = e.composedPath();
        const m = this.#messageOf(path);
        if (!sel || !m || pressIsOwn(path)) return;
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
            e.preventDefault();
            this.#tookDown = true;
            if (e.shiftKey) sel.extend(this.#host.messages, m.timestamp);
            else sel.toggle(m);
            clearTextSelection();
            this.#swallowClick();
            return;
        }
        this.#begin({ finger: false, id: e.pointerId, from: m.timestamp, x: e.clientX, y: e.clientY, rows: false });
    };

    /** The feed's `mousedown`, after a modifier click was taken: no text selection starts from it. */
    mousedown = (e: MouseEvent) => {
        if (!this.#tookDown) return;
        this.#tookDown = false;
        e.preventDefault();
    };

    /**
     * A row's long press (`message-press`, message-row.ts): taken here, so
     * the row does not open its menu itself. A message not yet picked is
     * picked and becomes the anchor of a run the finger may sweep, and the
     * release opens nothing; one already picked opens its menu at once.
     */
    press = (e: CustomEvent<{ ts: number; x: number; y: number; pointerId: number }>) => {
        const sel = this.#host.selection;
        const m = this.#host.messages.find((x) => x.timestamp === e.detail.ts);
        if (!sel || !m || this.#sweep) return;
        const { x, y, pointerId } = e.detail;
        // A row no selection takes (an unreadable run's pill) is left to the
        // row, which opens its menu at once.
        if (!selectable(m)) return;
        e.preventDefault();
        if (sel.has(m.timestamp)) {
            // The click the release sends, however long the finger stays,
            // is not a tap that unpicks the message under its menu.
            this.#swallowOnRelease(pointerId);
            this.#host.openMenu(m.timestamp, x, y);
            return;
        }
        sel.beginRange(m);
        this.#begin({ finger: true, id: pointerId, from: m.timestamp, x, y, rows: false });
    };

    /** The feed's `touchmove`, not passive: a finger sweeping rows does not scroll the feed under it. */
    touchmove = {
        handleEvent: (e: TouchEvent) => {
            if (this.#sweep?.finger && e.cancelable) e.preventDefault();
        },
        passive: false,
    };

    /** The feed's `click`, in the capture phase: swallowed after a gesture this took. */
    click = {
        handleEvent: (e: Event) => {
            if (!this.#swallow) return;
            this.#swallow = false;
            e.preventDefault();
            e.stopPropagation();
        },
        capture: true,
    };

    /** The engine starting a text selection while rows are swept. */
    selectstart = (e: Event) => {
        if (this.#sweep?.rows) e.preventDefault();
    };

    /** Stop whatever is under way, as on a chat switch or the view leaving the page. */
    cancel(): void {
        this.#end();
    }

    #begin(s: Sweep) {
        this.#sweep = s;
        window.addEventListener('pointermove', this.#move, true);
        window.addEventListener('pointerup', this.#up, true);
        window.addEventListener('pointercancel', this.#cancelled, true);
        window.addEventListener('keydown', this.#key, true);
        this.#host.scroller?.addEventListener('scroll', this.#scrolled, { passive: true });
    }

    #move = (e: PointerEvent) => {
        const s = this.#sweep;
        if (!s || e.pointerId !== s.id) return;
        s.x = e.clientX;
        s.y = e.clientY;
        if (!s.rows) {
            const at = this.rowAt(s.y);
            if (!at || at === s.from) return;
            const sel = this.#host.selection;
            const m = this.#host.messages.find((x) => x.timestamp === s.from);
            if (!sel || !m) return;
            s.rows = true;
            clearTextSelection();
            sel.beginRange(m);
            this.#host.sweeping(true);
        }
        e.preventDefault();
        clearTextSelection();
        this.#follow();
        this.#edge(s.y);
    };

    #up = (e: PointerEvent) => {
        const s = this.#sweep;
        if (!s || e.pointerId !== s.id) return;
        this.#finish(s);
    };

    #cancelled = (e: PointerEvent) => {
        const s = this.#sweep;
        if (!s || e.pointerId !== s.id) return;
        this.#finish(s);
    };

    #finish(s: Sweep) {
        this.#end();
        if (s.rows) clearTextSelection();
        // A run, or a finger let go where its long press picked the message:
        // either way the click that follows is not a tap, and no menu opens.
        if (s.rows || s.finger) this.#swallowClick();
    }

    /** Esc during a sweep stops it; the key goes on to clear the selection (`chat-actions.ts`). */
    #key = (e: KeyboardEvent) => {
        if (e.key === 'Escape') this.#end();
    };

    /** The wheel, the edge band, or a page landing moved the feed: the run follows the pointer. */
    #scrolled = () => {
        if (this.#sweep?.rows) this.#follow();
    };

    #end() {
        const was = this.#sweep;
        this.#sweep = null;
        this.#stopEdge();
        window.removeEventListener('pointermove', this.#move, true);
        window.removeEventListener('pointerup', this.#up, true);
        window.removeEventListener('pointercancel', this.#cancelled, true);
        window.removeEventListener('keydown', this.#key, true);
        this.#host.scroller?.removeEventListener('scroll', this.#scrolled);
        if (was?.rows) this.#host.sweeping(false);
    }

    /** The run to the row under the pointer now. */
    #follow() {
        const s = this.#sweep;
        const sel = this.#host.selection;
        if (!s || !sel) return;
        const at = this.rowAt(s.y);
        if (at) sel.extend(this.#host.messages, at);
    }

    /**
     * The edge band: inside it (or past the edge) the feed scrolls by a
     * step in proportion to how deep the pointer is, every tick, until the
     * pointer leaves it or the sweep ends.
     */
    #edge(y: number) {
        const el = this.#host.scroller;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const band = Math.max(1, Math.min(EDGE_PX, r.height / 4));
        let speed = 0;
        if (y < r.top + band) speed = -EDGE_SPEED_PX * Math.min(1, (r.top + band - y) / band);
        else if (y > r.bottom - band) speed = EDGE_SPEED_PX * Math.min(1, (y - (r.bottom - band)) / band);
        this.#speed = speed;
        if (!speed) this.#stopEdge();
        else if (!this.#timer) this.#timer = setInterval(this.#tick, EDGE_TICK_MS);
    }

    #tick = () => {
        const el = this.#host.scroller;
        if (!el || !this.#sweep?.rows || !this.#speed) {
            this.#stopEdge();
            return;
        }
        el.scrollTop += this.#speed;
        this.#follow();
    };

    #stopEdge() {
        clearInterval(this.#timer);
        this.#timer = undefined;
        this.#speed = 0;
    }

    /** The speed the edge band scrolls at now, in pixels a tick (negative is up); for the tests. */
    get edgeSpeed(): number {
        return this.#speed;
    }

    /** Swallow the click that follows the release of `pointerId`, whenever it comes. */
    #swallowOnRelease(pointerId: number) {
        const up = (e: PointerEvent) => {
            if (e.pointerId !== pointerId) return;
            window.removeEventListener('pointerup', up, true);
            window.removeEventListener('pointercancel', up, true);
            this.#swallowClick();
        };
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', up, true);
    }

    #swallowClick() {
        this.#swallow = true;
        clearTimeout(this.#swallowTimer);
        this.#swallowTimer = setTimeout(() => (this.#swallow = false), 600);
    }

    #messageOf(path: readonly EventTarget[]): Message | undefined {
        const row = path.find((n): n is HTMLElement => n instanceof HTMLElement && n.tagName === 'AIM-MESSAGE-ROW');
        const ts = Number(row?.dataset.ts ?? 0);
        if (!ts) return undefined;
        const m = this.#host.messages.find((x) => x.timestamp === ts);
        return m && selectable(m) ? m : undefined;
    }

    /**
     * The timestamp of the row at height `y` on the screen: the last row
     * whose top is above it, so a day heading between two rows counts as
     * the row above it. A pointer above or below the feed counts as on its
     * first or last visible row. 0 with no rows. The rows are in order down
     * the feed, so it is a binary search.
     */
    rowAt(y: number): number {
        const el = this.#host.scroller;
        if (!el) return 0;
        const rows = [...el.querySelectorAll<HTMLElement>('aim-message-row[data-ts], aim-call-log-row[data-ts]')];
        if (!rows.length) return 0;
        const box = el.getBoundingClientRect();
        if (box.height > 2) y = Math.min(Math.max(y, box.top + 1), box.bottom - 1);
        let lo = 0;
        let hi = rows.length - 1;
        let found = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (rows[mid]!.getBoundingClientRect().top <= y) {
                found = mid;
                lo = mid + 1;
            } else hi = mid - 1;
        }
        return Number(rows[found]!.dataset.ts ?? 0);
    }
}

function clearTextSelection() {
    const s = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (s && s.rangeCount) s.removeAllRanges();
}
