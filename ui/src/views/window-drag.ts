import type { WindowFrame } from '../state/window-frame.js';

/**
 * The header bars as the window's title bar (`state/window-frame.ts`): a
 * press on an element marked `data-window-drag` -- a header, its title row,
 * its row of tools -- that is not on a control inside it moves the window
 * once the pointer has gone a few pixels, and a double-click there does
 * what the desktop's title bar does (maximise, as a rule; on macOS zoom or
 * minimise, as System Settings has it).
 *
 * A control that takes most of its bar -- the list's account button, the
 * chat header's contact button, each the whole row up to the tools -- is
 * marked `data-window-drag-through`: a press on it that moves drags the
 * window as the bar around it does, one that does not is its click, and
 * the click that may follow a move is dropped (forge #27: "the large empty
 * part of the chat header, next to the contact name, doesn't drag at all").
 * A double-click there is the control's, not the title bar's.
 *
 * The same on Linux, where the page draws the title bar, and on macOS under
 * the overlay title bar (`WindowFrame.titleBar`), threshold and all; the
 * double-click acts on the `dblclick` after the second release, which is
 * when macOS's own title bar zooms.
 *
 * One pair of listeners on the document, reading each event's composed
 * path, so the marks work inside every shadow root. Not Tauri's own
 * `data-tauri-drag-region`, which sees only the event's retargeted host
 * and starts the move on the press itself, which on Linux swallows the
 * second click of a double-click.
 *
 * A finger drags by its pointer events instead, which WebKitGTK sends
 * where it sends no mouse events, and the shell moves the window for the
 * touch itself (`WindowFrame.startTouchDragging`).
 */

const DRAG_ATTR = 'data-window-drag';
const THROUGH_ATTR = 'data-window-drag-through';

/** How far the pointer goes, held, before the press is a move (CSS pixels). */
const THRESHOLD = 4;

const INTERACTIVE =
    'button, a[href], input, select, textarea, label, summary, [role="button"], [role="link"], [role="switch"], [role="menuitem"], [role="tab"], [contenteditable=""], [contenteditable="true"], [draggable="true"]';

/**
 * Whether an event landed on a drag region's own empty space rather than a
 * control in it; with `through`, a `data-window-drag-through` control in
 * the region counts as its space (a press that moves), a control inside
 * that control still not.
 */
export function onDragRegion(e: Event, through = false): boolean {
    for (const node of e.composedPath()) {
        if (!(node instanceof Element)) continue;
        if (node.hasAttribute(DRAG_ATTR)) return true;
        if (through && node.hasAttribute(THROUGH_ATTR)) continue;
        if (node.matches(INTERACTIVE)) return false;
    }
    return false;
}

/** Listens on `doc` while the header bars are the title bar; returns the remover. */
export function installWindowDrag(doc: Document, frame: WindowFrame): () => void {
    let pressed: { x: number; y: number } | null = null;
    // The press moved the window: its release, if the page sees one, is no click.
    let moved = false;
    const down = (e: MouseEvent) => {
        pressed = null;
        moved = false;
        if (!frame.titleBar || e.button !== 0 || e.detail > 1 || !onDragRegion(e, true)) return;
        pressed = { x: e.clientX, y: e.clientY };
    };
    const move = (e: MouseEvent) => {
        if (!pressed) return;
        if ((e.buttons & 1) === 0) {
            pressed = null;
            return;
        }
        if (Math.abs(e.clientX - pressed.x) < THRESHOLD && Math.abs(e.clientY - pressed.y) < THRESHOLD) return;
        pressed = null;
        moved = true;
        void frame.startDragging().catch(() => undefined);
    };
    const up = () => {
        pressed = null;
    };
    const click = (e: MouseEvent) => {
        // A click from the keyboard (no press) is never the move's.
        if (!moved || e.detail === 0) return;
        moved = false;
        e.preventDefault();
        e.stopImmediatePropagation();
    };
    const dbl = (e: MouseEvent) => {
        if (!frame.titleBar || e.button !== 0 || !onDragRegion(e)) return;
        e.preventDefault();
        void frame.doubleClick().catch(() => undefined);
    };
    // A finger: WebKitGTK sends no mouse events while one drags, only its
    // pointer events, and the move is the shell's for the touch itself
    // (`startTouchDragging`), asked once per touch. The first finger only.
    let finger: { id: number; x: number; y: number } | null = null;
    const fingerDown = (e: PointerEvent) => {
        if (e.pointerType !== 'touch' || !e.isPrimary) return;
        finger = frame.titleBar && onDragRegion(e, true) ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
    };
    const fingerMove = (e: PointerEvent) => {
        if (!finger || e.pointerId !== finger.id) return;
        if (Math.abs(e.clientX - finger.x) < THRESHOLD && Math.abs(e.clientY - finger.y) < THRESHOLD) return;
        finger = null;
        void frame.startTouchDragging().catch(() => undefined);
    };
    const fingerUp = (e: PointerEvent) => {
        if (finger?.id === e.pointerId) finger = null;
    };
    // The root pans (styles/app.css), and a pan would cancel the finger's
    // pointer events before it got anywhere: not for a touch that began on
    // a drag region. Held back at its first move, so a tap still clicks.
    let holding = false;
    const touchStart = (e: TouchEvent) => {
        holding = frame.titleBar && e.touches.length === 1 && onDragRegion(e, true);
    };
    const noPan = (e: TouchEvent) => {
        if (holding && e.cancelable) e.preventDefault();
    };
    const touchEnd = (e: TouchEvent) => {
        if (e.touches.length === 0) holding = false;
    };
    doc.addEventListener('mousedown', down, true);
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
    doc.addEventListener('click', click, true);
    doc.addEventListener('dblclick', dbl, true);
    doc.addEventListener('pointerdown', fingerDown, true);
    doc.addEventListener('pointermove', fingerMove, true);
    doc.addEventListener('pointerup', fingerUp, true);
    doc.addEventListener('pointercancel', fingerUp, true);
    doc.addEventListener('touchstart', touchStart, true);
    doc.addEventListener('touchmove', noPan, { capture: true, passive: false });
    doc.addEventListener('touchend', touchEnd, true);
    doc.addEventListener('touchcancel', touchEnd, true);
    return () => {
        doc.removeEventListener('mousedown', down, true);
        doc.removeEventListener('mousemove', move, true);
        doc.removeEventListener('mouseup', up, true);
        doc.removeEventListener('click', click, true);
        doc.removeEventListener('dblclick', dbl, true);
        doc.removeEventListener('pointerdown', fingerDown, true);
        doc.removeEventListener('pointermove', fingerMove, true);
        doc.removeEventListener('pointerup', fingerUp, true);
        doc.removeEventListener('pointercancel', fingerUp, true);
        doc.removeEventListener('touchstart', touchStart, true);
        doc.removeEventListener('touchmove', noPan, true);
        doc.removeEventListener('touchend', touchEnd, true);
        doc.removeEventListener('touchcancel', touchEnd, true);
    };
}
