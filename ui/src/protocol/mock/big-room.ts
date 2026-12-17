import type { Args, JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import { ACCOUNT, nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { mockAddRoom, mockRoomOccupants, withCaps } from './rooms.js';
import { mockSetHoles } from './chat.js';

/*
 * Not tacky calls: a big public room on another server, as the owner opened
 * ru@chat.404.city on 2026-12-17 (0.10.0, Android: the page froze twice):
 * hundreds of occupants whose presences come in one burst as we join, a
 * long archive of long lines from many nicks, and no MUC/Sub ("Subscriptions
 * are not allowed"). For the freeze's check (tools/smoke-webkit.py "big
 * room opens without a long task") and its bench (tools/bench-catchup-webkit.py
 * `bigroom`).
 *
 *     anotherim.backend.notify('mock', 'bigRoom', { occupants: 500, messages: 1000, unread: 300 })
 *     anotherim.store.openChat(MOCK_BIG_ROOM)
 *     anotherim.backend.notify('mock', 'bigRoomJoin', {})
 *     anotherim.backend.notify('mock', 'bigRoom', { messages: 302, unread: 2, hole: 'read', archiveMs: 3000 })
 *
 * `bigRoom` puts the room in the list, joined but with nobody in it yet,
 * its history in the store; `bigRoomJoin` plays the join's presences, each
 * a `muc <Presence>` and a `<PeopleChanged>` as libtacky tells them, all in
 * one task (a burst the shell hands over at once).
 */

export const MOCK_BIG_ROOM = 'ru@chat.example.net';

/** The read points `message own_read` answers for the rooms made here (mock-transport.ts), by chat JID; `readPoint: 0` leaves none. */
export const MOCK_READ_POINTS = new Map<string, number>();
const ME = 'ann';

const WORDS = ['привет', 'всем', 'кто', 'знает', 'как', 'настроить', 'сервер', 'клиент', 'шифрование', 'OMEMO', 'Prosody', 'ejabberd', 'Conversations', 'Gajim',
    'Dino', 'вчера', 'сегодня', 'опять', 'работает', 'не', 'работает', 'спасибо', 'ссылка', 'https://example.net/a/long/path?with=query', 'да', 'нет', 'может'];

function line(i: number): string {
    // Long lines, a few very long ones: a public room's chatter.
    const n = 6 + ((i * 37) % 60) + (i % 17 === 0 ? 220 : 0);
    const out: string[] = [];
    for (let k = 0; k < n; k++) out.push(WORDS[(i * 7 + k * 13) % WORDS.length]!);
    return out.join(' ');
}

function nickOf(i: number): string {
    return `user${String(i).padStart(3, '0')}`;
}

function rowOf(i: number) {
    return {
        nick: nickOf(i),
        jid: '',
        role: i < 4 ? 'moderator' : i % 25 === 0 ? 'visitor' : 'participant',
        affiliation: i < 2 ? 'owner' : i < 4 ? 'admin' : i % 3 === 0 ? 'member' : 'none',
        show: ['', 'away', 'xa', 'dnd', ''][i % 5]!,
        status: i % 4 === 0 ? `status line of ${nickOf(i)}` : '',
        occupant_id: `occ-${i}`,
    };
}

function bigState(ctx: MockContext): { occupants: number } {
    let s = ctx.state.get('bigRoom') as { occupants: number } | undefined;
    if (!s) ctx.state.set('bigRoom', (s = { occupants: 0 }));
    return s;
}

mockHandler('mock.bigRoom', (args: Args, ctx: MockContext) => {
    const acc = ACCOUNT;
    const jid = String(args.jid ?? MOCK_BIG_ROOM);
    const nOcc = Number(args.occupants ?? 500);
    const nMsg = Number(args.messages ?? 1000);
    const unread = Number(args.unread ?? 300);
    bigState(ctx).occupants = nOcc;
    mockAddRoom(ctx, jid, { subject: 'Русскоязычная конференция о XMPP', occupants: [] });
    const now = nowUs();
    const list: Message[] = [];
    for (let i = 0; i < nMsg; i++) {
        const nick = nickOf((i * 31) % Math.max(1, nOcc));
        const ts = now - (nMsg - i) * 45_000_000;
        list.push({
            id: `big-${i}`,
            timestamp: ts,
            is_outgoing: false,
            nick,
            from_jid: `${jid}/${nick}`,
            server_id: String(1797421579371723 + i * 1000),
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: line(i) },
        } as Message);
    }
    ctx.history[jid] = list;
    // Read up to the row before the unread ones, as libtacky keeps it.
    const read = list[list.length - unread - 1];
    if (Number(args.readPoint ?? 1) && read) MOCK_READ_POINTS.set(jid, read.timestamp);
    else MOCK_READ_POINTS.delete(jid);
    // A hole in the store (mock/chat.ts MockHoles), the archive answering
    // across it `archiveMs` later: `read` just above the read point (a
    // reconnect's, the unread rows stored above it since), `peek` under the
    // newest `peek` rows (a catch-up's that stopped short).
    const hole = String(args.hole ?? '');
    const peeked = list[list.length - Number(args.peek ?? 50)];
    const holeAt = hole === 'read' && read ? read.timestamp + 1 : hole === 'peek' && peeked ? peeked.timestamp - 1 : 0;
    mockSetHoles(ctx, jid, holeAt ? { at: [holeAt], archiveMs: Number(args.archiveMs ?? 1500) } : null);
    const entry: ChatEntry = {
        jid,
        name: 'ru',
        source: 'bookmarks',
        room_state: 'joined',
        groupchat: true,
        autojoin: true,
        last_activity: list.at(-1)?.timestamp ?? now,
        unread,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
    };
    const at = ctx.chats.findIndex((c) => c.jid === jid);
    if (at >= 0) ctx.chats[at] = entry;
    else ctx.chats.push(entry);
    ctx.emit('chatlist', 'Item', { acc, jid, item: entry as unknown as JsonValue });
    return null;
});

mockHandler('mock.bigRoomJoin', (args: Args, ctx: MockContext) => {
    const acc = ACCOUNT;
    const jid = String(args.jid ?? MOCK_BIG_ROOM);
    const n = Number(args.occupants ?? bigState(ctx).occupants) || 500;
    const occ = mockRoomOccupants(ctx, jid);
    if (!occ) return null;
    const t0 = performance.now();
    const me = { nick: ME, jid: acc, role: 'participant', affiliation: 'none', show: '', status: '', occupant_id: 'occ-me' };
    for (let i = 0; i <= n; i++) {
        const o = i === n ? me : rowOf(i);
        occ.push(o);
        ctx.emit('muc', 'Presence', { acc, jid, nick: o.nick, occupant: withCaps(o, me) as unknown as JsonValue });
        ctx.emit('muc', 'PeopleChanged', { acc, jid });
    }
    ctx.emit('muc', 'Joined', { acc, jid, nick: ME });
    // The page's handlers' synchronous share of the burst, for the bench and the smoke.
    (globalThis as { __bigJoinMs?: number }).__bigJoinMs = performance.now() - t0;
    return null;
});
