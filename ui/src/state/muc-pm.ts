import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';

/*
 * XEP-0045 private messages: a chat with one of a room's occupants, whose
 * chat JID is `room@muc/nick` -- the only chat JID with a resource (a room
 * is `room@muc?join`, a contact bare). tacky's row says so (`pm`) and names
 * the room and the nick; until the first message there is no row, and the
 * shell draws a synthetic one (`withPmRow`), as it does for Saved messages,
 * so opening a PM opens a chat and not the blank pane.
 */

/** Whether a chat JID is a PM's: a resource, and not a room's `?join`. */
export function isPmJid(jid: string): boolean {
    return jid.includes('/') && !jid.endsWith('?join');
}

/**
 * Whether a row is a PM: tacky's flag, else the JID's shape -- but for a
 * secret chat, OTR's (`kind` `secret`, a contact's device's full JID) or
 * Telegram's (`kind` `mtproto`), whose JID has a resource too.
 */
export function isPm(chat: Pick<ChatEntry, 'jid' | 'pm' | 'groupchat'> & { kind?: ChatEntry['kind'] }): boolean {
    if (chat.kind === 'secret' || chat.kind === 'mtproto') return false;
    return chat.pm === true || (!chat.groupchat && isPmJid(chat.jid));
}

/** The PM chat JID with `nick` in a room, given its chat JID or bare JID. */
export function pmJid(room: string, nick: string): string {
    return `${roomOf(room)}/${nick}`;
}

/** The occupant's nick in a PM: the row's, else the JID's resource. */
export function pmNick(chat: Pick<ChatEntry, 'jid' | 'nick'>): string {
    return chat.nick || chat.jid.slice(chat.jid.indexOf('/') + 1);
}

/** The room's chat JID (`room@muc?join`) of a PM. */
export function pmRoom(chat: Pick<ChatEntry, 'jid' | 'room'>): string {
    return chat.room || `${chat.jid.slice(0, chat.jid.indexOf('/'))}?join`;
}

/** What a PM's room is called: its bookmark name, else its address's local part. */
export function pmRoomName(chat: Pick<ChatEntry, 'jid' | 'room' | 'room_name'>): string {
    if (chat.room_name) return chat.room_name;
    const bare = roomOf(pmRoom(chat));
    return bare.split('@')[0] || bare;
}

/** The synthetic row of a PM that has no history yet; the room's row, when listed, names the room. */
export function pmEntry(acc: string, jid: string, chats: readonly ChatEntry[]): ChatEntry {
    const bare = jid.slice(0, jid.indexOf('/'));
    const roomRow = chats.find((c) => c.groupchat && roomOf(c.jid) === bare && chatAcc(c, acc) === acc);
    const room = roomRow?.jid ?? `${bare}?join`;
    const nick = jid.slice(jid.indexOf('/') + 1);
    return {
        acc,
        jid,
        name: nick,
        groupchat: false,
        kind: 'chat',
        pm: true,
        room,
        nick,
        room_name: roomRow?.name ?? '',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        source: 'free',
        pinned: 0,
    };
}

/** The list with a synthetic row for the open PM while the backend has none. */
export function withPmRow(chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
    if (!acc || !isPmJid(openChat)) return chats;
    if (chats.some((c) => c.jid === openChat && chatAcc(c, acc) === acc)) return chats;
    return [pmEntry(acc, openChat, chats), ...chats];
}

/** Open the PM with `nick` in `room` (its chat JID or bare JID). */
export function openPm(store: Store, acc: string, room: string, nick: string): Promise<void> {
    return store.openChat(pmJid(room, nick), acc || undefined);
}
