import { chatAcc, sameChat, type ChatEntry } from '../protocol/model.js';
import { chatActions } from './chat-actions.js';
import { mux } from './mux.js';
import { isRow } from '../protocol/mux.js';
import type { Store } from './store.js';

/**
 * The keys that move between chats without the pointer: Ctrl+Tab and
 * Ctrl+Shift+Tab step through the list, Alt+1 to Alt+9 open its first nine
 * rows (`ShellWindow.qml`, `ConversationsPage.qml`). Both walk the rows *as
 * listed* -- the pinned run first, the sort in force, the search box
 * narrowing what they reach -- which is why they read the chat-actions
 * controller's `visible` rather than the store's rows.
 *
 * The bindings live in `views/chat-keys.ts`; this is the arithmetic and the
 * store calls, testable without a key event.
 */

/**
 * The row `delta` steps from `current`, wrapping at both ends
 * (`ChatListFilter::stepRow`). With no current row, forward lands on the
 * first and backward on the last; an empty list gives null. The rows are
 * every account's, so the current one is `current` on `acc` when told.
 */
export function stepChat(rows: readonly ChatEntry[], current: string, delta: number, acc = ''): ChatEntry | null {
    const n = rows.length;
    if (!n) return null;
    const from = rows.findIndex((c) => (acc ? sameChat(c, acc, current) : c.jid === current));
    if (from < 0) return rows[delta >= 0 ? 0 : n - 1] ?? null;
    return rows[(((from + delta) % n) + n) % n] ?? null;
}

/** The row at `index`, or null off the end: nothing, not a wrap (`openNth`). */
export function nthChat(rows: readonly ChatEntry[], index: number): ChatEntry | null {
    if (index < 0 || index >= rows.length) return null;
    return rows[index] ?? null;
}

export class ChatKeys {
    #store: Store;

    constructor(store: Store) {
        this.#store = store;
    }

    /** The rows as listed: a MUX room one row, the channels the user shows their own (state/mux.ts `flat`). */
    #rows(): ChatEntry[] {
        const actions = chatActions(this.#store);
        const rows = actions.visible(this.#store.state.chats);
        if (actions.filter.trim() || !rows.some((c) => !!c.mux_room)) return rows;
        const acc = this.#store.state.activeAccount;
        // An unfolded space's lobby is its row and its first channel's too: each chat once.
        const seen = new Set<string>();
        return mux(this.#store)
            .flat(rows, (c) => chatAcc(c, acc))
            .filter(isRow)
            .filter((c) => {
                const k = `${chatAcc(c, acc)}\u001f${c.jid}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
            });
    }

    /** Ctrl+Tab (+1) and Ctrl+Shift+Tab (-1). True when a chat was opened. */
    cycle(delta: number): boolean {
        const { openChat, activeAccount } = this.#store.state;
        const next = stepChat(this.#rows(), openChat, delta, activeAccount);
        if (!next) return false;
        void this.#store.openChat(next.jid, chatAcc(next, activeAccount));
        return true;
    }

    /** Alt+1 is index 0. True when a chat was opened. */
    openNth(index: number): boolean {
        const row = nthChat(this.#rows(), index);
        if (!row) return false;
        void this.#store.openChat(row.jid, chatAcc(row, this.#store.state.activeAccount));
        return true;
    }
}

export function chatKeys(store: Store): ChatKeys {
    return store.feature('chat-keys', (s) => new ChatKeys(s));
}
