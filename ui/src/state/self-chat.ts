import { chatAcc, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';

/**
 * Saved messages: the chat with one's own bare JID (STORAGE.md §6.2). The
 * backend marks its row `self 1`; a backend from before that sends no such
 * field, so the rule here is the JID comparison first and the flag second.
 * The row exists once a message has been sent to it; until then the shell
 * draws a synthetic one (`withSelfRow`) so the menu item opens a chat and
 * not the blank pane, and the first message makes it real.
 */
export function isSelfChat(chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'self'>, acc: string): boolean {
    if (chat.self === 1 || chat.self === true) return true;
    return !!acc && !chat.groupchat && chat.jid === acc;
}

/** The synthetic row of a self chat that has no history yet. */
export function selfEntry(acc: string): ChatEntry {
    return {
        acc,
        jid: acc,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        source: 'free',
        pinned: 0,
        self: 1,
    };
}

/**
 * The list with `acc`'s self row at its head while that chat is open and
 * the backend has none. Another account's Saved messages is not this one's.
 */
export function withSelfRow(chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
    if (!acc || openChat !== acc) return chats;
    if (chats.some((c) => chatAcc(c, acc) === acc && isSelfChat(c, acc))) return chats;
    return [selfEntry(acc), ...chats];
}

/** Open Saved messages on the active account. */
export function openSavedMessages(store: Store): Promise<void> {
    const acc = store.state.activeAccount;
    if (!acc) return Promise.resolve();
    return store.openChat(acc, acc);
}
