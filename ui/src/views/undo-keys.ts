import { webKitGtk } from './no-zoom.js';

/**
 * Ctrl+Z undoes, Ctrl+Shift+Z and Ctrl+Y redo, in every text field of the
 * Linux app (issue #170: Ctrl+Z never undid in the composer). WebKitGTK keeps
 * a field's undo but binds no key to it: a GTK browser puts Undo and Redo on
 * accelerators of its own and runs the editing command from there, and the
 * Tauri shell has no such menu on Linux. So the key is taken here: one no
 * handler cancelled, in a text field, that the engine did not act on in the
 * same task (no `historyUndo` or `historyRedo` input came of it) runs the
 * command in the field. An engine that does bind the key has acted by then,
 * and nothing more happens.
 *
 * Only in WebKitGTK (`webKitGtk`): Chromium, WebView2 and Android's WebView
 * bind the keys themselves, and on a Mac Cmd+Z is the Edit menu's, which
 * reaches the page only after the key, so a fallback there would undo twice.
 * The caller installs it in the shell (and the mock the smoke drives): a
 * WebKitGTK browser tab has its own Undo.
 */
export function installUndoKeys(win: Window = window, userAgent: string = win.navigator.userAgent): void {
    if (!webKitGtk(userAgent)) return;
    let pending: HistoryCommand | null = null;
    win.addEventListener(
        'beforeinput',
        (e) => {
            const type = (e as InputEvent).inputType;
            if (type === 'historyUndo' || type === 'historyRedo') pending = null;
        },
        true,
    );
    win.addEventListener('keydown', (e) => {
        const command = historyKey(e);
        if (!command || e.defaultPrevented || e.isComposing) return;
        const field = e.composedPath()[0];
        if (!isTextField(field)) return;
        pending = command;
        win.setTimeout(() => {
            if (pending !== command) return;
            pending = null;
            if (deepActive(win.document) === field && !field.disabled && !field.readOnly) win.document.execCommand(command);
        }, 0);
    });
}

export type HistoryCommand = 'undo' | 'redo';

/**
 * The command a key asks for: Ctrl+Z undo, Ctrl+Shift+Z and Ctrl+Y redo;
 * null for any other. The letter as the layout gives it, or, on a layout
 * whose key gives none (Cyrillic, say), the key's place on a Latin one, as
 * GTK reads a shortcut.
 */
export function historyKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>): HistoryCommand | null {
    if (!e.ctrlKey || e.altKey || e.metaKey) return null;
    const letter = /^[a-z]$/iu.test(e.key) ? e.key.toLowerCase() : e.code === 'KeyZ' ? 'z' : e.code === 'KeyY' ? 'y' : '';
    if (letter === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (letter === 'y' && !e.shiftKey) return 'redo';
    return null;
}

type TextField = HTMLTextAreaElement | HTMLInputElement;

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number']);

function isTextField(el: EventTarget | undefined): el is TextField {
    if (!el || typeof (el as Element).tagName !== 'string') return false;
    const tag = (el as Element).tagName;
    if (tag === 'TEXTAREA') return true;
    return tag === 'INPUT' && TEXT_INPUTS.has((el as HTMLInputElement).type);
}

/** The focused element, through every open shadow root. */
function deepActive(doc: Document): Element | null {
    let a = doc.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a;
}
