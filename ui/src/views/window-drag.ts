import type { WindowFrame } from '../state/window-frame.js';

/**
 * The header bars as the window's title bar (`state/window-frame.ts`): a
 * press on an element marked `data-window-drag` -- a header, its title row,
 * its row of tools -- that is not on a control inside it moves the window
 * once the pointer has gone a few pixels, and a double-click there does
 * what the desktop's title bar does (maximise, as a rule; on macOS zoom or
 * minimise, as System Settings has it).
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
 */

export const DRAG_ATTR = 'data-window-drag';

/** How far the pointer goes, held, before the press is a move (CSS pixels). */
const THRESHOLD = 4;

const INTERACTIVE =
    'button, a[href], input, select, textarea, label, summary, [role="button"], [role="link"], [role="switch"], [role="menuitem"], [role="tab"], [contenteditable=""], [contenteditable="true"], [draggable="true"]';

/** Whether an event landed on a drag region's own empty space rather than a control in it. */
export function onDragRegion(e: Event): boolean {
    for (const node of e.composedPath()) {
        if (!(node instanceof Element)) continue;
        if (node.hasAttribute(DRAG_ATTR)) return true;
        if (node.matches(INTERACTIVE)) return false;
    }
    return false;
}

/** Listens on `doc` while the header bars are the title bar; returns the remover. */
export function installWindowDrag(doc: Document, frame: WindowFrame): () => void {
    let pressed: { x: number; y: number } | null = null;
    const down = (e: MouseEvent) => {
        pressed = null;
        if (!frame.titleBar || e.button !== 0 || e.detail > 1 || !onDragRegion(e)) return;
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
        void frame.startDragging().catch(() => undefined);
    };
    const up = () => {
        pressed = null;
    };
    const dbl = (e: MouseEvent) => {
        if (!frame.titleBar || e.button !== 0 || !onDragRegion(e)) return;
        e.preventDefault();
        void frame.doubleClick().catch(() => undefined);
    };
    doc.addEventListener('mousedown', down, true);
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
    doc.addEventListener('dblclick', dbl, true);
    return () => {
        doc.removeEventListener('mousedown', down, true);
        doc.removeEventListener('mousemove', move, true);
        doc.removeEventListener('mouseup', up, true);
        doc.removeEventListener('dblclick', dbl, true);
    };
}
