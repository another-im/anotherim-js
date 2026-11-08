/**
 * Pinned chats put in another order by dragging (the user, 2026-11-08:
 * "re-arrange pinned chats - at least on desktop - using ctrl+drag/drop"):
 * on a desktop, a pinned row pressed with the left button while Ctrl is
 * held (Cmd on macOS, where Ctrl-click is the context menu) and dragged
 * shows a line between the pinned rows where it would land; let go there,
 * the list asks the backend to move it to that place (`chatlist move`) and
 * the rows come back in their new order as tacky re-emits them. Esc, or
 * letting go outside the pinned run or where it already stands, does
 * nothing.
 *
 * Without the modifier a press is what it always was (open, menu, the
 * touch swipe and long press); never by touch, never on a phone's layout
 * or in the Android app, never on a row that is not pinned, and only among
 * the pinned rows of the dragged row's own account. Pointer events, not the
 * engine's drag and drop, which WebKitGTK hands to the shell.
 *
 * The decisions are plain functions, for the tests; `PinDrag` is the
 * gesture, one for the list.
 */

/** How far the pointer moves before a press is a drag. */
export const DRAG_SLOP_PX = 4;

/** The keys held with a press, and the platform: Cmd on macOS, Ctrl elsewhere. */
export interface PinDragKeys {
    ctrlKey: boolean;
    metaKey: boolean;
}

export function pinDragModifier(e: PinDragKeys, mac: boolean): boolean {
    return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
}

/** What stands against a pinned row's drag starting. */
export interface PinDragStart extends PinDragKeys {
    pointerType: string;
    button: number;
    /** The row's place in the pin list, 0 for a row not pinned. */
    pinned: number;
    /** A desktop's layout: not the Android app, not a phone's width. */
    desktop: boolean;
    mac: boolean;
}

export function pinDragMayStart(s: PinDragStart): boolean {
    if (!s.desktop || s.pinned < 1 || s.button !== 0) return false;
    if (s.pointerType !== 'mouse' && s.pointerType !== 'pen') return false;
    return pinDragModifier(s, s.mac);
}

/** A pinned row of the dragged one's account, in list order, where it is drawn. */
export interface PinRow {
    key: string;
    jid: string;
    pinned: number;
    top: number;
    bottom: number;
}

/** Where a drop lands: the line before or after a row, and the place it asks for. */
export interface PinDrop {
    key: string;
    edge: 'before' | 'after';
    place: number;
}

/**
 * The drop for the pointer at `y` while `dragged` is dragged among `rows`:
 * the gap nearest it, and the place the dragged row takes there -- the
 * place of the row it lands on, as the backend numbers places (they may
 * skip a number for a chat pinned on another device with no row here).
 * Null outside the run, and where the row already stands.
 */
export function pinDropAt(rows: readonly PinRow[], dragged: string, y: number): PinDrop | null {
    const from = rows.findIndex((r) => r.key === dragged);
    if (from < 0 || rows.length < 2) return null;
    if (y < rows[0]!.top || y > rows[rows.length - 1]!.bottom) return null;
    let gap = rows.findIndex((r) => y < (r.top + r.bottom) / 2);
    if (gap < 0) gap = rows.length;
    if (gap === from || gap === from + 1) return null;
    // Up: it takes the place of the row it goes in front of; down: of the one it goes after.
    const target = gap < from ? rows[gap]! : rows[gap - 1]!;
    return gap < rows.length ? { key: rows[gap]!.key, edge: 'before', place: target.pinned } : { key: rows[gap - 1]!.key, edge: 'after', place: target.pinned };
}

/** The row a press went down on. */
export interface PinDragRow {
    acc: string;
    jid: string;
    key: string;
    pinned: number;
}

export interface PinDragHost {
    /** A desktop's layout: not the Android app, not a phone's width. */
    desktop(): boolean;
    /** macOS, whose modifier is Cmd. */
    mac(): boolean;
    /** The pinned rows of `acc` as drawn, in list order. */
    rows(acc: string): PinRow[];
    /** The row `dragging` is being dragged and the line is at `drop`, or (both empty) neither any more. */
    show(dragging: string, drop: PinDrop | null): void;
    /** The drop: `chatlist move`. */
    move(acc: string, jid: string, place: number): void;
}

interface Drag {
    id: number;
    x: number;
    y: number;
    row: PinDragRow;
    el: Element;
    active: boolean;
    drop: PinDrop | null;
}

export class PinDrag {
    readonly #host: PinDragHost;
    #drag: Drag | null = null;
    /** A drag ended: the click its release makes opens nothing. */
    #swallow = false;
    readonly #onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !this.#drag?.active) return;
        e.preventDefault();
        e.stopPropagation();
        this.#swallow = true;
        this.cancel();
    };

    constructor(host: PinDragHost) {
        this.#host = host;
    }

    /** Whether a press may become a drag, or is one: the engine's own drag of a picture in the row is refused meanwhile. */
    get pressed(): boolean {
        return !!this.#drag;
    }

    /** Whether a drag is under way (past the slop). */
    get active(): boolean {
        return !!this.#drag?.active;
    }

    /** A press on a row: true when it may become a drag (the press's own default then stops: no text selection, no focus ring). */
    down(e: PointerEvent, row: PinDragRow, el: Element): boolean {
        this.cancel();
        this.#swallow = false;
        const host = this.#host;
        if (!pinDragMayStart({ pointerType: e.pointerType, button: e.button, ctrlKey: e.ctrlKey, metaKey: e.metaKey, pinned: row.pinned, desktop: host.desktop(), mac: host.mac() }))
            return false;
        e.preventDefault();
        this.#drag = { id: e.pointerId, x: e.clientX, y: e.clientY, row, el, active: false, drop: null };
        return true;
    }

    move(e: PointerEvent): void {
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return;
        if (!d.active) {
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= DRAG_SLOP_PX) return;
            d.active = true;
            try {
                d.el.setPointerCapture(d.id);
            } catch {
                // A pointer the engine no longer knows: the moves still come while over the list.
            }
            window.addEventListener('keydown', this.#onKey, true);
        }
        e.preventDefault();
        d.drop = pinDropAt(this.#host.rows(d.row.acc), d.row.key, e.clientY);
        this.#host.show(d.row.key, d.drop);
    }

    /** The release: true when it ended a drag, whose click is then swallowed. */
    up(e: PointerEvent): boolean {
        const d = this.#drag;
        if (!d || e.pointerId !== d.id) return false;
        if (!d.active) {
            this.#drag = null;
            return false;
        }
        const drop = pinDropAt(this.#host.rows(d.row.acc), d.row.key, e.clientY);
        this.#swallow = true;
        this.cancel();
        if (drop) this.#host.move(d.row.acc, d.row.jid, drop.place);
        return true;
    }

    /** Called off: nothing moves, the line goes. */
    cancel(): void {
        const d = this.#drag;
        if (!d) return;
        this.#drag = null;
        if (!d.active) return;
        window.removeEventListener('keydown', this.#onKey, true);
        try {
            if (d.el.hasPointerCapture(d.id)) d.el.releasePointerCapture(d.id);
        } catch {
            // Gone with its row.
        }
        this.#host.show('', null);
    }

    /** Whether this click is the release of a drag (or of its Esc), to be ignored. */
    swallows(_e: Event): boolean {
        if (!this.#swallow) return false;
        this.#swallow = false;
        return true;
    }
}

/** macOS, as the engine names its platform. */
export function onMac(): boolean {
    if (typeof navigator === 'undefined') return false;
    const n = navigator as Navigator & { userAgentData?: { platform?: string } };
    return /mac/i.test(n.userAgentData?.platform || n.platform || n.userAgent || '');
}
