import type { Store } from '../state/store.js';
import './sheets/emoji-insert.js';

/**
 * The text field menu's Insert Emoji on Linux: the desktop shell puts its
 * own entry in place of WebKitGTK's, whose chooser opens at the form's
 * corner over a selection and, with GTK's emoji data missing, lists
 * nothing (src-tauri/src/app.rs `emoji_entry`). The entry sends this
 * window the `insert-emoji` event, and the emoji comes from the app's own
 * picker into the field the menu was opened on, which still holds the
 * focus: a chat's composer opens its Media sheet on Emoji, as its button
 * does; any other field gets the picker in a sheet of its own
 * (`emoji-insert`).
 */

export const INSERT_EMOJI_EVENT = 'insert-emoji';

/** What a composer offers here (views/composer.ts). */
interface EmojiComposer extends HTMLElement {
    openEmoji(): boolean;
    insertText(text: string): void;
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

/** The element with the focus, through the shadow roots, when words can be typed into it. */
export function focusedField(doc: Document = document): Field | null {
    let el: Element | null = doc.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    if (el instanceof HTMLTextAreaElement) return el.disabled || el.readOnly ? null : el;
    if (el instanceof HTMLInputElement) return !el.disabled && !el.readOnly && /^(text|search|url|email|tel|)$/.test(el.type) ? el : null;
    return el instanceof HTMLElement && el.isContentEditable ? el : null;
}

/** The composer whose field `field` is, if it is one. */
function composerOf(field: Field): EmojiComposer | null {
    const root = field.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    return host?.localName === 'aim-composer' ? (host as EmojiComposer) : null;
}

/** `emoji` typed into `field` at its caret, over its selection, with the focus back in it. */
function typeInto(field: Field, emoji: string) {
    field.focus();
    if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, emoji)) return;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        field.setRangeText(emoji, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }
}

/** The menu entry picked: the picker for the focused field, or nothing without one. */
export function insertEmoji(store: Store, doc: Document = document): void {
    const field = focusedField(doc);
    if (!field) return;
    const composer = composerOf(field);
    if (composer?.openEmoji()) return;
    store.ui.open('emoji-insert', { insert: (emoji: string) => (composer ? composer.insertText(emoji) : typeInto(field, emoji)) });
}

type Listen = (event: string, fn: () => void) => Promise<unknown>;

/** The shell's entry heard in this window (its own events, not another window's). */
export function installInsertEmoji(store: Store, listen: () => Promise<Listen>): void {
    void listen()
        .then((on) => on(INSERT_EMOJI_EVENT, () => insertEmoji(store)))
        .catch(() => undefined);
}

/** This webview window's own `listen`, imported on first use so a browser build never loads it. */
export async function windowListen(): Promise<Listen> {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const win = getCurrentWebviewWindow();
    return (event, fn) => win.listen(event, () => fn());
}
