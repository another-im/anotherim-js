/**
 * Presses on the page's empty space (the user: "click to any empty space
 * leads to focus loss in input bar. right click to any empty unclaimed
 * space leads to displaying tauri context menu").
 *
 * The focus. Nothing in the page took it away: a press's default action
 * moves the focus to the nearest focusable thing under the pointer, and on
 * the feed's background, the gaps between bubbles, a header or a pane's
 * padding that is the document itself, so the field blurred and the next
 * key went nowhere. A press there now has its `mousedown` cancelled, which
 * leaves the focus where it is and the click comes all the same, as the
 * composer's own buttons already do (`#keepCaret`). Only while the caret is
 * in a text field, for a mouse, a pen and a finger alike, and never on
 * something that does a thing of its own when pressed -- a control, a
 * link, a field, anything focusable, a picture or a player -- nor on text, whose press is
 * the start of a selection: words of the element under the pointer, or a
 * message's bubble, padding included. A sweep over rows is pointer events
 * (drag-select.ts) and is not touched.
 *
 * A finger was once left out, on the thought that tapping away from the
 * field is how a phone's keyboard is put down; but a phone with a keyboard
 * of its own (Bluetooth, a case's) has nothing to put down, and the tap
 * that took the focus away left the keys typing into nothing (the user:
 * "Touching empty space with a finger is enough for the focus to drop").
 * A tap's compatibility `mousedown` (the one a WebView sends after the
 * finger lifts, when it did not move) is cancelled like a mouse's; a finger
 * that scrolls sends none. The on-screen keyboard goes down by its own key
 * or Back, as in any field. Nothing here moves the focus into a field: a
 * tap with the focus elsewhere is the engine's own, so a phone's keyboard
 * is never brought up by it.
 *
 * The native menu. In the Tauri shells a right-click nothing claims opened
 * the webview's own menu (WebKitGTK's Back, Forward, Reload), which is no
 * menu of this app's. A `contextmenu` that reaches the window with nobody
 * having cancelled it is cancelled there, except in a field (Cut, Copy,
 * Paste), while text is selected (Copy) and over a picture (Copy Image); a
 * message's bubble, a chat row, the media browser and the media viewer's
 * picture show menus of their own and cancel it first. In a
 * dev build Shift keeps the native menu, for Inspect Element. A browser tab
 * keeps the browser's menu: it is the browser's page as much as ours.
 */
import { hasTextSelection } from './text-selection.js';

/** What a press on any of these does is its own. */
const OWN_PRESS = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'TEXTAREA',
    'SELECT',
    'OPTION',
    'LABEL',
    'SUMMARY',
    'IFRAME',
    'VIDEO',
    'AUDIO',
    'IMG',
]);

const OWN_ROLES = new Set([
    'button',
    'link',
    'slider',
    'checkbox',
    'radio',
    'switch',
    'tab',
    'option',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'textbox',
    'combobox',
    'scrollbar',
]);

const FIELD_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** The element with the focus, through the shadow trees it is in. */
function deepFocus(doc: Document): Element | null {
    let el = doc.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
}

/** Whether `el` takes typing: a textarea, a text-like input, an editable element. */
export function isTextField(el: Element | null): boolean {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') return FIELD_TYPES.has((el as HTMLInputElement).type?.toLowerCase() ?? '');
    return (el as HTMLElement).isContentEditable === true;
}

function selectable(el: Element): boolean {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    const v = style?.userSelect || style?.getPropertyValue('-webkit-user-select') || '';
    return v !== 'none';
}

/** Whether `el` holds words of its own (not only its children's), which a press may begin selecting. */
function holdsText(el: Element): boolean {
    for (const n of el.childNodes) {
        if (n.nodeType === 3 && n.textContent?.trim()) return selectable(el);
    }
    return false;
}

/**
 * Whether the press at `path` landed on empty space: nothing focusable or
 * pressable on the way up, and no text where it began.
 */
export function pressIsEmpty(path: readonly EventTarget[]): boolean {
    const first = path.find((n): n is Element => n instanceof Element);
    if (!first || holdsText(first)) return false;
    let bubble = false;
    for (const n of path) {
        if (!(n instanceof Element)) continue;
        if (OWN_PRESS.has(n.tagName)) return false;
        if (OWN_ROLES.has(n.getAttribute('role') ?? '')) return false;
        if ((n as HTMLElement).isContentEditable) return false;
        // Keyboard-focusable: a press there is meant to focus it.
        const tab = n.getAttribute('tabindex');
        if (tab !== null && Number(tab) >= 0) return false;
        if (n.getAttribute('draggable') === 'true') return false;
        // A message's bubble is text from edge to edge: a selection may
        // begin in its padding, so a press anywhere on it is left alone.
        if (n.classList.contains('bubble')) bubble = true;
        if (n.tagName === 'AIM-MESSAGE-ROW' && bubble) return false;
    }
    return true;
}

/** Whether the press is on a scrollbar of the element it landed on (`offsetX` past its content). */
function onScrollbar(e: MouseEvent, el: Element): boolean {
    const h = el as HTMLElement;
    if (!h.clientWidth && !h.clientHeight) return false;
    return (h.scrollHeight > h.clientHeight && e.offsetX >= h.clientWidth) || (h.scrollWidth > h.clientWidth && e.offsetY >= h.clientHeight);
}

export interface EmptySpaceOptions {
    /** Running in a Tauri shell (desktop or Android): the webview's own menu is never wanted. */
    shell: boolean;
    /** A dev build: Shift+right-click keeps the native menu, for Inspect Element. */
    dev?: boolean;
}

/** Installs both rules on `doc`'s window; returns their removal. */
export function installEmptySpace(doc: Document, opts: EmptySpaceOptions): () => void {
    const win = doc.defaultView;
    if (!win) return () => undefined;
    const mousedown = (e: MouseEvent) => {
        if (e.defaultPrevented || (e.button !== 0 && e.button !== 2)) return;
        if (!isTextField(deepFocus(doc))) return;
        const path = e.composedPath();
        if (!pressIsEmpty(path)) return;
        if (path[0] instanceof Element && onScrollbar(e, path[0])) return;
        e.preventDefault();
    };
    const contextmenu = (e: MouseEvent) => {
        if (e.defaultPrevented) return;
        if (opts.dev && e.shiftKey) return;
        const path = e.composedPath();
        // A block that asks for the engine's own selection (`data-text-select`,
        // the Select text sheet): on Android the long press there is the
        // handles, which a cancelled contextmenu would take away.
        if (path.some((n) => n instanceof Element && (isTextField(n) || n.tagName === 'IMG' || n.hasAttribute('data-text-select')))) return;
        if (hasTextSelection(doc)) return;
        e.preventDefault();
    };
    win.addEventListener('mousedown', mousedown, true);
    // Bubbling, so a menu of the app's has cancelled it by the time it gets here.
    if (opts.shell) win.addEventListener('contextmenu', contextmenu);
    return () => {
        win.removeEventListener('mousedown', mousedown, true);
        win.removeEventListener('contextmenu', contextmenu);
    };
}
