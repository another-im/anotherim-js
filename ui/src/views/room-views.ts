import type { Store } from '../state/store.js';
import type { MenuHead, MenuItem } from '../state/ui.js';
import { roomOf, type ChatEntry, type Message } from '../protocol/model.js';
import type { MessageReader } from '../protocol/generated/api.js';
import { readers } from '../state/readers.js';
import { t, tn } from '../i18n/index.js';

/*
 * Who read our message in a room, Telegram's way (the user, 2026-11-18:
 * "Let it work like Telegram"): one check sent, two once any occupant's
 * read point reached it, and the message's menu headed by the pair, "N
 * views" and a few readers' faces; a tap on that line lists them. A 1:1
 * chat keeps its eye (message-row.ts `newestRead`), and a room has none.
 */

/** The faces the views line shows at most, overlapping. */
export const VIEW_FACES = 3;

/**
 * Who read `m` in `chat`, newest read first: a room's own message only,
 * none while read markers are off or the room's readers are not read yet.
 */
export function roomReadersOf(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'>, m: Message): readonly MessageReader[] {
    if (!chat.groupchat || !m.is_outgoing || m.retracted || (m.server_status ?? '') !== '') return [];
    const r = readers(store);
    if (!r.counting) return [];
    return r.of(acc, chat.jid, m.timestamp);
}

/** `room@muc/nick`, whom an occupant's face is asked for (muc-room.ts `occupantJid`). */
function faceJid(room: string, nick: string): string {
    return nick ? `${roomOf(room)}/${nick}` : '';
}

/**
 * The views line over our room message's menu, or none with no reader (the
 * menu stays as it was rather than saying "no views"). Its tap lists them.
 */
export function viewsHead(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'>, m: Message, at: { x: number; y: number }): MenuHead | undefined {
    const list = roomReadersOf(store, acc, chat, m);
    const n = list.length;
    if (!n) return undefined;
    return {
        label: tn('{n} view', '{n} views', n),
        aria: tn('Read by {n} person', 'Read by {n} people', n, { n }),
        faces: list.slice(0, VIEW_FACES).map((r) => ({ acc, jid: faceJid(chat.jid, r.nick), name: r.nick || r.real_jid })),
        run: () => openReaders(store, acc, chat.jid, list, at),
    };
}

/** The readers' list: a menu titled "Read by N", one line a reader, a tap their card. */
export function openReaders(store: Store, acc: string, room: string, list: readonly MessageReader[], at: { x: number; y: number }): void {
    store.ui.menu({ x: at.x, y: at.y, title: tn('Read by {n} person', 'Read by {n} people', list.length, { n: list.length }), items: readerItems(store, acc, room, list) });
}

export function readerItems(store: Store, acc: string, room: string, list: readonly MessageReader[]): MenuItem[] {
    return list.map((r) => {
        const nick = r.nick || r.real_jid || r.reader;
        const occupantId = r.reader.startsWith('occ:') ? r.reader.slice(4) : '';
        return {
            label: nick,
            ...(r.real_jid && r.real_jid !== nick ? { subtitle: r.real_jid } : {}),
            avatar: { acc, jid: faceJid(room, r.nick) || r.real_jid, name: nick },
            run: () =>
                r.nick
                    ? store.ui.open('contact-info', { acc, room, nick: r.nick, occupantId })
                    : r.real_jid
                      ? store.ui.open('contact-info', { acc, jid: r.real_jid })
                      : undefined,
        };
    });
}

/** A room's read tick, said out: "Read by N" where the readers are known, else "Read". */
export function readTickLabel(n: number): string {
    return n > 0 ? tn('Read by {n} person', 'Read by {n} people', n, { n }) : t('Read');
}
