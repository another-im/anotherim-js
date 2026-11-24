import type { Store } from '../state/store.js';
import type { MenuHead, MenuItem } from '../state/ui.js';
import { roomOf, type ChatEntry, type Message, type Occupant } from '../protocol/model.js';
import type { MessageReader } from '../protocol/generated/api.js';
import { readers, type ReaderRow } from '../state/readers.js';
import { eyeable, roomReadersFor } from '../state/read-eyes.js';
import { readAt } from './format.js';
import { t, tn } from '../i18n/index.js';
import { shownJid } from '../protocol/jid.js';
import { mentionRooms } from '../state/mentions.js';
import { rosterName } from '../state/member-name.js';

/*
 * Who read a message, Telegram's way (the user, 2026-11-18: "Let it work
 * like Telegram"): in a room one check sent, two once any occupant's read
 * point reached it; the message's menu headed by "N views" and a few
 * readers' faces, a tap on that line turning the menu into the list. And
 * an eye with the count under every message someone read
 * (state/read-eyes.ts): in a room anyone's, in a 1:1 chat each of ours the
 * peer read ("1"), the same hover card, list and views line in both.
 */

/** One reader as a face and a name (an eye's hover card, message-row.ts). */
export interface SeenFace {
    acc: string;
    jid: string;
    name: string;
}

/** Readers of a row as faces: `room@muc/nick` asked for an occupant's picture, the peer's own in a 1:1 chat. */
export function seenFaces(acc: string, room: string, list: readonly ReaderRow[]): SeenFace[] {
    return list.map((r) => ({ acc, jid: faceOf(room, r), name: readerName(r) }));
}

/** Whose picture stands for a reader: the face `presentReaders` found, else `room/nick`, else their address's. */
function faceOf(room: string, r: ReaderRow): string {
    return r.face ?? (faceJid(room, r.nick) || r.real_jid);
}

/**
 * A room's readers under who they are now (#160: a member who took another
 * nick or picture after reading kept their old ones in the list, while the
 * chat list and their card had the new). A reader's row keeps the nick of
 * their marker; whoever is here with the reader's occupant id (`occ:`) or
 * real JID (`jid:`, `real_jid`) is that reader, and lends the row their
 * nick and their `room/nick` picture, as the member's card finds them
 * (contact-info.ts). One not here keeps the marker's nick, and its picture
 * unless someone else holds that nick now: then their address's, or none.
 * The room's people are read on first use and kept current by presence;
 * their move by name is told through `readers` (state/readers.ts).
 */
export function presentReaders(store: Store, acc: string, room: string, list: readonly ReaderRow[]): ReaderRow[] {
    if (!list.length) return [];
    const here = mentionRooms(store).source(acc, room).here?.() ?? [];
    const bare = (j: string | undefined) => (j ?? '').split('/')[0]!.toLowerCase();
    // One not here goes by the roster's name for their address where it has
    // one (state/member-name.ts), as the members pane's Offline section.
    const away = (r: ReaderRow): ReaderRow => {
        const named = r.real_jid ? rosterName(store, acc, r.real_jid) : '';
        return named && named !== r.name ? { ...r, name: named } : r;
    };
    if (!here.length) return list.map(away);
    return list.map((r) => {
        const occ = r.reader.startsWith('occ:') ? r.reader.slice(4) : '';
        const real = bare(r.real_jid || (r.reader.startsWith('jid:') ? r.reader.slice(4) : ''));
        const same = (o: Occupant) => (occ && o.occupant_id ? o.occupant_id === occ : !!real && bare(o.jid) === real);
        const now = occ || real ? here.find(same) : undefined;
        if (now?.nick) return now.nick === r.nick ? r : { ...r, nick: now.nick };
        const holder = r.nick ? here.find((o) => o.nick === r.nick || o.also?.includes(r.nick)) : undefined;
        if (holder && (occ || real) && !same(holder)) return away({ ...r, face: r.real_jid });
        return away(r);
    });
}

/** A reader in words: a 1:1 peer's name, an occupant's nick, else the address. */
function readerName(r: ReaderRow): string {
    return r.name || r.nick || r.real_jid || r.reader;
}

/**
 * Who read `m` in `chat`, newest read first, with read markers on: in a
 * room every occupant whose read point is at or past it, its author left
 * out; in a 1:1 chat the peer, on a row of ours they read. libtacky 1.2.22
 * answers `message readers` for a 1:1 chat too (the peer, with read_at);
 * before it the peer is told by the row's own `remote_status`, with no
 * time.
 */
export function readersOfRow(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'name'>, m: Message): ReaderRow[] {
    const r = readers(store);
    if (!r.counting || m.retracted) return [];
    if (chat.groupchat) return presentReaders(store, acc, chat.jid, roomReadersFor(r.list(acc, chat.jid), m));
    if (!m.is_outgoing || m.remote_status !== 'read' || !eyeable(m)) return [];
    const name = chat.name || chat.jid;
    const told = r.list(acc, chat.jid)[0];
    // libtacky's 1:1 row carries the peer's name as its `nick` (PeerReaderRow):
    // no occupant, so not kept -- as a nick it made the face `peer/name` (no
    // picture, an initial) and the tap a room member's card (RV1, 2026-11-21).
    if (told && told.timestamp >= m.timestamp) return [{ ...told, nick: '', name, real_jid: chat.jid }];
    return [{ reader: `jid:${chat.jid}`, nick: '', real_jid: chat.jid, timestamp: m.timestamp, read_at: 0, name }];
}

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
 * The views line over a message's menu: whoever's message it is, the
 * readers its eye counts (the user, 2026-11-23: a room's message of
 * someone else that shows "1" under it heads its menu with "1 view" too;
 * in a 1:1 chat only ours have readers), or none with no reader (the menu
 * stays as it was rather than saying "no views"). Its tap lists them.
 */
export function viewsHead(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'name'>, m: Message): MenuHead | undefined {
    const list = readersOfRow(store, acc, chat, m);
    const n = list.length;
    if (!n) return undefined;
    return {
        label: tn('{n} view', '{n} views', n),
        aria: tn('Read by {n} person', 'Read by {n} people', n, { n }),
        faces: seenFaces(acc, chat.jid, list.slice(0, VIEW_FACES)),
        // In the menu's own place, Back to its items (overlays.ts); `at` the
        // menu's corner, not the click's.
        run: (place, back) => openReaders(store, acc, chat.jid, list, place, back),
    };
}

/**
 * The views line for a message menu that opened without it because the
 * chat's readers were not read yet: nothing drawn asks for them while the
 * chat's eyes are off ("Show who read"), nor between a connect and the
 * next draw, so the menu asks and, once they are in, heads the same menu
 * with the line if it is still the one open (the user, 2026-11-18: the
 * top row of our message's menu, which is not an eye).
 */
export function viewsLater(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'name'>, m: Message): void {
    const r = readers(store);
    const opened = store.ui.state.menu;
    if (!opened || opened.head || (!m.is_outgoing && !chat.groupchat) || !r.counting || r.known(acc, chat.jid)) return;
    void r.load(acc, chat.jid).then(() => {
        if (store.ui.state.menu !== opened) return;
        const head = viewsHead(store, acc, chat, m);
        if (head) store.ui.menu({ ...opened, head });
    });
}

/**
 * The readers' list: a menu titled "Read by N", one line a reader with
 * when they read it, a tap their card. With `back`, it stands in the
 * message menu's place, a Back row atop going back to it (the user,
 * 2026-11-18: the menu turns into the list, no second menu); without, it
 * is a menu of its own at the room eye that was tapped.
 */
export function openReaders(store: Store, acc: string, room: string, list: readonly ReaderRow[], at: { x: number; y: number }, back?: () => void): void {
    const items = readerItems(store, acc, room, list);
    store.ui.menu({
        x: at.x,
        y: at.y,
        title: tn('Read by {n} person', 'Read by {n} people', list.length, { n: list.length }),
        items: back ? [{ label: t('Back'), back: true, run: back }, ...items] : items,
    });
}

export function readerItems(store: Store, acc: string, room: string, list: readonly ReaderRow[], now = Date.now()): MenuItem[] {
    return list.map((r) => {
        const when = readAt(r.read_at ?? 0, now);
        const nick = readerName(r);
        const occupantId = r.reader.startsWith('occ:') ? r.reader.slice(4) : '';
        return {
            label: nick,
            ...(r.real_jid && r.real_jid !== nick ? { subtitle: shownJid(r.real_jid) } : {}),
            avatar: { acc, jid: faceOf(room, r), name: nick },
            ...(when ? { trail: when } : {}),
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
