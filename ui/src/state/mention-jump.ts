import type { ChatEntry, Message } from '../protocol/model.js';
import { keyOf } from '../protocol/message-key.js';
import type { Store } from './store.js';
import { fromHidden } from './hidden-senders.js';

/*
 * The room's unread mentions, Telegram's "@" over the feed (the user,
 * 2026-11-30): a press goes to the next one, a right-click or a long press
 * marks them read. libtacky counts them (ChatEntry.unread_mentions) but
 * names no message, so they are found in the local history: the unread
 * tail of the chat (its `unread` newest messages from others) and the rows
 * in it that mention us (Message.mentions_me).
 */

/** The newest rows asked for at most, past the unread count, for the tail's rows that are no messages (notices, our own). */
const SLACK = 50;

/** The chat's unread messages that mention us, oldest first; [] for none (or none counted). */
export async function unreadMentions(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'unread' | 'unread_mentions'>): Promise<Message[]> {
    const want = Number(chat.unread_mentions) || 0;
    if (!want) return [];
    const unread = Number(chat.unread) || 0;
    // A window centred past the newest row: its older half is the tail, so twice the rows are asked.
    const got = await store.api.messageGoto(acc, chat.jid, Number.MAX_SAFE_INTEGER, { limit: Math.min(1000, 2 * (Math.max(unread, want) + SLACK)), source: 'local' });
    const theirs = (got.messages ?? []).filter((m) => !m.is_outgoing && !m.retracted).sort((a, b) => a.timestamp - b.timestamp);
    // The unread are the newest `unread` of theirs; a count of none (marked by hand, or not told yet) takes every row asked.
    const tail = unread > 0 ? theirs.slice(-unread) : theirs;
    // A hidden sender's mention is no mention to go to (state/hidden-senders.ts).
    return tail.filter((m) => m.mentions_me && !fromHidden(store, acc, chat.jid, m));
}

/**
 * The next unread mention to go to: the oldest not gone to yet (`seen`,
 * the keys this chat's button went to), else the oldest again; null for
 * none. The one picked joins `seen`.
 */
export function nextMention(list: readonly Message[], seen: Set<string>): Message | null {
    if (!list.length) return null;
    const next = list.find((m) => !seen.has(keyOf(m))) ?? (seen.clear(), list[0]!);
    seen.add(keyOf(next));
    return next;
}

/**
 * Mark the mentions read: the read point moves to the newest of them, so
 * none is left unread; what came after it stays unread. libtacky keeps one
 * read point per chat, so the messages before it are read with them.
 */
export async function markMentionsRead(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'unread' | 'unread_mentions'>): Promise<boolean> {
    const last = (await unreadMentions(store, acc, chat)).at(-1);
    if (!last) return false;
    store.api.chatMarkRead(acc, chat.jid, keyOf(last));
    return true;
}
