import type { Args } from '../protocol/frames.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';

/** How the chat list orders its rows (`ChatListFilter::SortMode`). */
export type ChatSort = 'activity' | 'name';

/**
 * Everything the chat list can be asked to do to a row, and how it orders
 * them: `ChatListModel`'s edits and `ChatListFilter`'s sort, as one
 * controller (`store.feature('chat-actions', ...)`).
 *
 * Every edit is a **notify**. The roster and bookmark writers are plain
 * tacky methods rather than tackymethods, so they never answer a token -- a
 * request would sit in flight for good (`ChatListModel::sendEdit`). What
 * happened arrives as a `chatlist <Item>` or `<Remove>` instead.
 *
 * The sort is this page's, not the profile's: the Qt client keeps it per
 * window and never saves it, and so does this.
 */
export class ChatActions {
    #store: Store;
    #sort: ChatSort = 'activity';
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
    }

    get sort(): ChatSort {
        return this.#sort;
    }

    setSort(sort: ChatSort): void {
        if (sort === this.#sort) return;
        this.#sort = sort;
        for (const fn of [...this.#listeners]) fn();
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * `add`, not `item`: it also asks for the subscription, without which the
     * contact never shows a presence. The name is left out when empty rather
     * than sent blank, which would clear one the roster already holds.
     */
    addContact(acc: string, jid: string, name = ''): void {
        this.#edit('roster', 'add', acc, name ? { jid, name } : { jid });
    }

    renameContact(acc: string, jid: string, name: string): void {
        this.#edit('roster', 'item', acc, { jid, name });
    }

    removeContact(acc: string, jid: string): void {
        this.#edit('roster', 'remove', acc, { jid });
    }

    /**
     * Joining is a bookmark with autojoin set, which is what makes tacky keep
     * the room joined across reconnects. An empty nick or password is left out
     * for the same reason as a contact's name.
     */
    joinRoom(acc: string, jid: string, nick = '', password = ''): void {
        this.#edit('bookmarks', 'item', acc, {
            jid,
            autojoin: 1,
            ...(nick ? { nick } : {}),
            ...(password ? { password } : {}),
        });
    }

    leaveRoom(acc: string, jid: string): void {
        this.#edit('bookmarks', 'leave', acc, { jid });
    }

    /** Re-attempt a room we are a member of but were dropped from, membership untouched. */
    forceJoin(acc: string, jid: string): void {
        this.#edit('bookmarks', 'forceJoin', acc, { jid });
    }

    renameBookmark(acc: string, jid: string, name: string): void {
        this.#edit('bookmarks', 'item', acc, { jid, name });
    }

    removeBookmark(acc: string, jid: string): void {
        this.#edit('bookmarks', 'remove', acc, { jid });
    }

    /**
     * The Tk list's Refresh, which is a re-ask rather than a repaint
     * (`ChatListModel::reload`): the roster and the bookmarks from the
     * server, then the list.
     */
    reload(acc: string): Promise<void> {
        if (!acc) return Promise.resolve();
        this.#store.backend.notify('roster', 'request', { acc });
        this.#store.backend.notify('bookmarks', 'request', { acc });
        return this.#store.refreshChats();
    }

    /** `rows` in the order the list draws them. Activity is the backend's own order. */
    ordered(rows: readonly ChatEntry[]): ChatEntry[] {
        if (this.#sort === 'activity') return [...rows];
        return [...rows].sort(byName);
    }

    #edit(module: string, method: string, acc: string, args: Args): void {
        if (!acc || !args.jid) return;
        this.#store.backend.notify(module, method, { acc, ...args });
    }
}

/**
 * Name order, as `ChatListFilter::lessThan`: case-insensitively on what the
 * row shows (an unnamed chat goes by its JID), with the JID breaking a tie so
 * the order is total.
 */
export function byName(a: ChatEntry, b: ChatEntry): number {
    const an = (a.name || a.jid).toLowerCase();
    const bn = (b.name || b.jid).toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    return a.jid < b.jid ? -1 : a.jid > b.jid ? 1 : 0;
}

export function chatActions(store: Store): ChatActions {
    return store.feature('chat-actions', (s) => new ChatActions(s));
}

/** The room a chat JID names: `?join` is the chat list's mark for a room, not part of it. */
export function roomOf(jid: string): string {
    return jid.replace(/\?join$/, '');
}

/**
 * What the row menu says under a room's title (`ChatRowMenu.qml`
 * `statusLine`). States nobody can do anything about say nothing.
 */
export function roomStatusLine(chat: ChatEntry): string {
    if (!chat.groupchat) return '';
    switch (chat.room_state) {
        case 'error':
            return chat.room_reason ? `Join failed: ${chat.room_reason}` : 'Join failed';
        case 'joining':
            return 'Joining…';
        case 'disconnected':
            return 'Not connected';
        default:
            return '';
    }
}
