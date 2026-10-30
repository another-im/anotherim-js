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
 * But a tap with the focus kept in the field did bring it up (the user,
 * 2026-10-30: "keyboard popping up in scrolled chats"): Chromium, the
 * Android WebView's engine, asks for the on-screen keyboard after every
 * tap it makes while a field has the focus, so with the keyboard put down
 * by Back -- the caret still in the composer -- each tap on the feed's
 * gaps put it back up. So a finger's tap on empty space, with a text field
 * focused, has its `touchend` cancelled: the engine makes no tap of it --
 * no compatibility mousedown (the focus stays), no click, no keyboard --
 * and a keyboard that is up stays up. Only on the feed's own background
 * (an element marked `data-quiet-taps`, chat-view.ts's scroller): a
 * cancelled `touchend` takes the click with it, and elsewhere an empty-
 * looking spot may be something's to click -- an occupant row in the
 * people pane, the call's stage, a row picked or unpicked by a tap in
 * selection mode (the 2026-10-30 audit, M2). A finger that moves (a
 * scroll) or rests (a long press) is left alone, and so is a tap in a
 * sheet or the overlays, whose scrims close on their click.
 *
 * The native menu. In the Tauri shells a right-click nothing claims opened
 * the webview's own menu (WebKitGTK's Back, Forward, Reload), which is no
 * menu of this app's.
 *
 * In the desktop shell (WebKitGTK, WebView2, WKWebView) it is never wanted
 * outside a text field (the user, 2026-10-27: "pressing right mouse button
 * in the chat sometimes still opens browser context menu with reload"). A
 * listener that ran last, bubbling, and kept the menu while any text was
 * selected anywhere or over any picture let it through "sometimes": a
 * right-click on the gaps after a selection was left behind in a bubble, or
 * on an avatar, still got the page's menu. So the window cancels every
 * `contextmenu` in the capture phase, before anything else sees it, unless
 * it is inside a field (an input, a textarea, the composer's editable
 * element), where the engine's Cut, Copy, Paste and spelling stay. The
 * app's own menus still get the event (it is cancelled, not stopped) and
 * open as before; a spot with none shows nothing. Copy of picked words and
 * Copy image are on the message's own menu. On Linux the shell refuses the
 * menu too (WebKitGTK's `context-menu` signal, src-tauri/src/context_menu.rs),
 * for anything that ever slips past this.
 *
 * The Android shell keeps the older, softer rule (bubbling, a field, a
 * selection, a picture and a `data-text-select` block keep it): a long
 * press there is the engine's selection and its handles. In a dev build
 * Shift keeps the native menu, for Inspect Element. A browser tab keeps the
 * browser's menu: it is the browser's page as much as ours.
 */
import { hasTextSelection } from './text-selection.js';
import { watchKeyboard } from './soft-keyboard.js';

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

/**
 * Take the caret out of the text field that has it, if one does: for a
 * finger's long press, after which Chromium raises the on-screen keyboard
 * when the focused field holds text (message-row.ts).
 */
export function releaseField(doc: Document): void {
    const el = deepFocus(doc);
    if (isTextField(el)) (el as HTMLElement).blur();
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
    /** The desktop shell: no native menu at all outside a text field, decided before anything else sees the event. */
    desktop?: boolean;
    /** A dev build: Shift+right-click keeps the native menu, for Inspect Element. */
    dev?: boolean;
}

/** Taps in these are theirs: a sheet (its host is its scrim) and the overlays (the menu's and the dialog's scrims). */
const LAYERS = new Set(['AIM-SHEET', 'AIM-OVERLAYS']);
/** How far a finger may wander and still tap, as message-row.ts's long press allows. */
const TAP_SLOP_PX = 10;
/** A finger down longer than this is a long press, not a tap: message-row.ts's LONG_PRESS_MS, so no rest falls between the two. */
const TAP_MS = 500;
/** The attribute that marks a feed's background as a place where a tap is no click of anyone's. */
export const QUIET_TAPS = 'data-quiet-taps';

/**
 * Whether a finger's tap at `path` may be swallowed: on a feed's own
 * background (`QUIET_TAPS`), and not on a row in selection mode, whose
 * tap anywhere picks it (message-row.ts `#onPick`).
 */
function quietTap(path: readonly EventTarget[]): boolean {
    let quiet = false;
    for (const n of path) {
        if (!(n instanceof Element)) continue;
        if (n.tagName === 'AIM-MESSAGE-ROW' && n.hasAttribute('selecting')) return false;
        if (LAYERS.has(n.tagName)) return false;
        if (n.hasAttribute(QUIET_TAPS)) quiet = true;
    }
    return quiet;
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
    // A finger's tap on empty space with a field focused: see the header.
    let touch: { id: number; x: number; y: number; at: number } | null = null;
    const touchDown = (e: PointerEvent) => {
        touch = null;
        if (e.pointerType !== 'touch' || !e.isPrimary || !isTextField(deepFocus(doc))) return;
        const path = e.composedPath();
        if (!pressIsEmpty(path) || !quietTap(path)) return;
        touch = { id: e.pointerId, x: e.clientX, y: e.clientY, at: Date.now() };
    };
    const touchMove = (e: PointerEvent) => {
        if (!touch || e.pointerId !== touch.id) return;
        if (Math.abs(e.clientX - touch.x) > TAP_SLOP_PX || Math.abs(e.clientY - touch.y) > TAP_SLOP_PX) touch = null;
    };
    const touchGone = (e: PointerEvent) => {
        if (touch && e.pointerId === touch.id && e.type === 'pointercancel') touch = null;
    };
    const touchEnd = (e: TouchEvent) => {
        const t = touch;
        touch = null;
        if (!t || !e.cancelable || Date.now() - t.at > TAP_MS || !isTextField(deepFocus(doc))) return;
        e.preventDefault();
    };
    const desktopMenu = (e: MouseEvent) => {
        if (opts.dev && e.shiftKey) return;
        if (e.composedPath().some((n) => n instanceof Element && isTextField(n))) return;
        e.preventDefault();
    };
    // Which keyboard the keys come from, for soft-keyboard.ts's caret rules.
    const unwatch = watchKeyboard(win);
    win.addEventListener('mousedown', mousedown, true);
    win.addEventListener('pointerdown', touchDown, { capture: true, passive: true });
    win.addEventListener('pointermove', touchMove, { capture: true, passive: true });
    win.addEventListener('pointercancel', touchGone, { capture: true, passive: true });
    win.addEventListener('touchend', touchEnd, { capture: true, passive: false });
    // The desktop: in the capture phase, so no handler that stops the event
    // and no exception further down can let the webview's menu through.
    if (opts.desktop) win.addEventListener('contextmenu', desktopMenu, true);
    // Android: bubbling, so a menu of the app's has cancelled it by the time it gets here.
    else if (opts.shell) win.addEventListener('contextmenu', contextmenu);
    return () => {
        unwatch();
        win.removeEventListener('mousedown', mousedown, true);
        win.removeEventListener('pointerdown', touchDown, true);
        win.removeEventListener('pointermove', touchMove, true);
        win.removeEventListener('pointercancel', touchGone, true);
        win.removeEventListener('touchend', touchEnd, true);
        win.removeEventListener('contextmenu', desktopMenu, true);
        win.removeEventListener('contextmenu', contextmenu);
    };
}
