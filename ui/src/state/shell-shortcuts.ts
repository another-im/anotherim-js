import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { AndroidShell } from './android-shell.js';
import { secretChat } from './link-previews.js';
import { chatTitle } from './stranger-name.js';
import type { Store } from './store.js';

/**
 * The recent chats, told to the Android shell as the system's conversations
 * (ChatShortcuts.kt; the shell audit of 2026-11-02, android-3): a shortcut
 * per chat, with its name and picture, which puts the chat's notice in the
 * shade's Conversations section, lists it in the launcher's long-press menu
 * and in the share sheet's direct-share row. The shell keeps them only while
 * the messages are open and drops them when they lock with the phone.
 *
 * The newest chats by their last message, at most SHORTCUT_MAX, across the
 * accounts; not a closed chat (the user put it away), not a secret chat
 * (OTR or Telegram's: off the record, so not named outside the app), not a
 * chat with no history. Sent whole, and only when it changed: the list, or a
 * picture that arrived since.
 */

/** The most chats told: what the shell publishes (ChatShortcuts.MAX). */
export const SHORTCUT_MAX = 8;

export interface ShortcutRow {
    acc: string;
    jid: string;
    name: string;
    /** The chat's picture as a `data:` URL, "" while none is loaded. */
    avatar: string;
}

export type ShortcutShell = Required<Pick<AndroidShell, 'chatShortcuts'>>;

/** Whether a row may be a shortcut: a chat with history, not closed, not secret. */
export function shortcutWorthy(c: ChatEntry): boolean {
    if (c.closed) return false;
    if (secretChat(c)) return false;
    return Number(c.last_activity) > 0;
}

/** The chats to tell, newest first, at most SHORTCUT_MAX, each once. */
export function shortcutRows(
    chats: readonly ChatEntry[],
    fallbackAcc: string,
    name: (acc: string, c: ChatEntry) => string,
    avatar: (acc: string, jid: string) => string,
): ShortcutRow[] {
    const picked = chats
        .filter(shortcutWorthy)
        .map((c) => ({ c, acc: chatAcc(c, fallbackAcc) }))
        .filter((r) => r.acc !== '')
        .sort((a, b) => Number(b.c.last_activity) - Number(a.c.last_activity));
    const out: ShortcutRow[] = [];
    const seen = new Set<string>();
    for (const { c, acc } of picked) {
        const k = `${acc}\u001f${roomOf(c.jid).toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const pic = avatar(acc, c.jid);
        out.push({ acc, jid: c.jid, name: name(acc, c) || roomOf(c.jid), avatar: pic.startsWith('data:image/') ? pic : '' });
        if (out.length === SHORTCUT_MAX) break;
    }
    return out;
}

export class ShellShortcutSync {
    #store: Store;
    #shell: ShortcutShell;
    #sent = '';
    #seen: readonly ChatEntry[] | null = null;
    #pictures = 0;
    #seenPictures = -1;

    constructor(store: Store, shell: ShortcutShell) {
        this.#store = store;
        this.#shell = shell;
        store.subscribe(() => this.#scan());
        store.avatars?.subscribe(() => {
            this.#pictures++;
            this.#scan();
        });
        this.#scan();
    }

    #scan(): void {
        const { chats, activeAccount, accounts, accountsKnown } = this.#store.state;
        if (chats === this.#seen && this.#pictures === this.#seenPictures) return;
        this.#seen = chats;
        this.#seenPictures = this.#pictures;
        const known = (acc: string) => !accountsKnown || accounts.includes(acc);
        const rows = shortcutRows(
            chats.filter((c) => known(chatAcc(c, activeAccount))),
            activeAccount,
            (acc, c) => chatTitle(this.#store, acc, c),
            (acc, jid) => this.#store.avatars?.src(acc, jid) ?? '',
        );
        const json = JSON.stringify(rows);
        if (json === this.#sent) return;
        this.#sent = json;
        try {
            this.#shell.chatShortcuts(json);
        } catch (err) {
            this.#sent = '';
            console.warn('anotherim: the chats did not reach the shell as shortcuts', err);
        }
    }
}

/** Keep the Android shell told of the recent chats (nothing on a shell without `chatShortcuts`, or elsewhere). */
export function shellShortcutSync(store: Store, shell: AndroidShell | null): ShellShortcutSync | null {
    if (!shell?.chatShortcuts) return null;
    const s = shell as AndroidShell & ShortcutShell;
    return store.feature('shell-shortcuts', (st) => new ShellShortcutSync(st, s));
}
