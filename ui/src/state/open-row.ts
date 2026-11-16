import { chatAcc, type ChatEntry } from '../protocol/model.js';

/**
 * The row for a person's chat opened before it has one: an address started
 * from New chat with "Add to my contacts" off (#107), or an xmpp: link to
 * someone the account has never written to. libtacky lists a chat once it
 * holds a message or a roster item, so until the first message the shell
 * draws this one -- the chat pane opens on it instead of the blank pane,
 * and the first message makes the row real. Last of the synthetic rows
 * (self chat, room PM, gateway chat, card chat, contact request): a row any
 * of those drew is kept.
 */
export function strangerEntry(acc: string, jid: string): ChatEntry {
    return {
        acc,
        jid,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        source: 'free',
        pinned: 0,
    };
}

/**
 * The list with a row for the open chat when it is a bare JID the list has
 * no row for on `acc`. A room's chat (`?join`) or a full JID is left alone:
 * those are joined or opened by their own rows.
 */
export function withOpenRow(chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
    if (!acc || !openChat || /[/?]/.test(openChat)) return chats;
    if (chats.some((c) => c.jid === openChat && chatAcc(c, acc) === acc)) return chats;
    return [...chats, strangerEntry(acc, openChat)];
}
