import type { Store } from '../state/store.js';

/**
 * The chat list's search box, for the keys that go to it from elsewhere
 * (Ctrl+F away from the input bar, chat-actions.ts): each list on the page
 * says it is there while it is connected, with the store it shows.
 */
export interface ListSearch {
    readonly store?: Store | null;
    /** Bring the search box out, if it is put away, and put the caret in it. */
    findChats(): Promise<void>;
}

const lists = new Set<ListSearch>();

export function addListSearch(list: ListSearch): () => void {
    lists.add(list);
    return () => lists.delete(list);
}

/** The chat list showing `store`'s chats, if one is on the page. */
export function listSearchOf(store: Store): ListSearch | undefined {
    for (const l of lists) if (l.store === store) return l;
    return undefined;
}
