import type { JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import { nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Rooms whose messages carry XEP-0201 threads, for the threads view
 * (state/room-threads.ts): "Hiking club", a room that says it is threaded
 * (ChatEntry `threaded`) with General and four topics, one of them a single
 * old message that folds under "Other"; and "Book club", an ordinary room
 * whose replies each carry a thread of their own, as Cheogram sends them,
 * which stays a timeline. Neither is in the chat list until
 * `anotherim.backend.notify('mock', 'threads_rooms', {})` brings them (a
 * test's or the smoke test's), so the other screens keep their rows.
 *
 * Each thread keeps a read point of its own (`message mark_own_read`
 * `thread`/`general`), from which its `unread` counts, and the room's
 * unread count is theirs added up.
 */

export const MOCK_FORUM_ROOM = 'hiking@conference.another.im';
export const MOCK_REPLIES_ROOM = 'books@conference.another.im';

const MIN = 60 * 1_000_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The topics' names, as a <subject/> in each thread gave them. */
const TITLES: Record<string, string> = {
    'th-routes': 'Routes',
    'th-gear': 'Gear',
    'th-photos': 'Photos',
    'th-winter': 'Winter meetup',
};

function titles(ctx: MockContext): Record<string, string> {
    let t = ctx.state.get('threads.titles') as Record<string, string> | undefined;
    if (!t) ctx.state.set('threads.titles', (t = {}));
    return t;
}

/** Read points by `jid\nthread` ('' General); a chat's base read point by `jid`. */
function reads(ctx: MockContext): Map<string, number> {
    let r = ctx.state.get('threads.read') as Map<string, number> | undefined;
    if (!r) ctx.state.set('threads.read', (r = new Map()));
    return r;
}

/** The title the mock knows for a thread of the chat open in `ctx`, '' when none. */
export function mockThreadTitle(ctx: MockContext, thread: string): string {
    return titles(ctx)[`${ctx.jid}\n${thread}`] ?? '';
}

/** Where a thread of the chat is read up to: its own point, else the chat's; none read past (Infinity) for a chat the mock keeps no points for. */
function readPoint(ctx: MockContext, jid: string, thread: string): number {
    const r = reads(ctx);
    return r.get(`${jid}\n${thread}`) ?? r.get(jid) ?? Infinity;
}

function unreadIn(ctx: MockContext, jid: string, thread: string, rows: readonly Message[]): number {
    const at = readPoint(ctx, jid, thread);
    return rows.filter((m) => !m.is_outgoing && m.timestamp > at).length;
}

/** A thread's unread messages ('' General), past its read point. */
export function mockThreadUnread(ctx: MockContext, thread: string, rows: readonly Message[]): number {
    return unreadIn(ctx, ctx.jid, thread, rows);
}

function row(jid: string, ts: number, nick: string, body: string, thread = '', sid = ''): Message {
    return {
        timestamp: ts,
        is_outgoing: nick === 'ann',
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        nick,
        from_jid: `${jid}/${nick}`,
        server_id: sid || `sid-${jid.split('@')[0]}-${ts}`,
        ...(thread ? { thread } : {}),
        content: { type: 'text', body },
    };
}

function forumHistory(now: number): Message[] {
    const j = MOCK_FORUM_ROOM;
    return [
        row(j, now - 61 * DAY, 'kaisa', 'Anyone up for a snowshoe walk in January?', 'th-winter'),
        row(j, now - 3 * DAY, 'reed', 'Welcome, everyone. Topics are on the left; anything else goes here.'),
        row(j, now - 2 * DAY - 5 * HOUR, 'mira', 'Thinking of a new tent. Two-person, under 2 kg.', 'th-gear'),
        row(j, now - 2 * DAY - 4 * HOUR, 'pavel', 'Mine is 1.6 kg and survived the coast in October.', 'th-gear'),
        row(j, now - 2 * DAY, 'kaisa', 'Sunset from the ridge last weekend.', 'th-photos'),
        row(j, now - 1 * DAY - 6 * HOUR, 'reed', 'Same here. The light was unreal.', 'th-photos'),
        row(j, now - 1 * DAY, 'pavel', 'Saturday: the lake loop, 18 km. Who is in?', 'th-routes'),
        row(j, now - 20 * HOUR, 'ann', 'In. Meet at the station at 8?', 'th-routes'),
        row(j, now - 6 * HOUR, 'mira', 'Bring trekking poles, the north side is muddy.', 'th-gear'),
        row(j, now - 3 * HOUR, 'reed', 'The car park at the trailhead is closed this month.'),
        row(j, now - 90 * MIN, 'mira', 'Count me in too. 8 works.', 'th-routes'),
        row(j, now - 40 * MIN, 'kaisa', 'Could we start from the north gate instead?', 'th-routes'),
        row(j, now - 25 * MIN, 'pavel', 'North gate is fine, 8:15 then.', 'th-routes'),
    ];
}

/** Cheogram's way: each reply in a thread of its own, named after nothing here, the reply quoting its target. */
function repliesHistory(now: number): Message[] {
    const j = MOCK_REPLIES_ROOM;
    const ask = row(j, now - 5 * HOUR, 'reed', 'Next book: something short for December?');
    const answer = (ts: number, nick: string, body: string, thread: string): Message => ({
        ...row(j, ts, nick, body, thread),
        reply_to_ts: ask.timestamp,
        reply_id: ask.server_id,
        reply_to: ask.from_jid,
        reply_body: 'Next book: something short for December?',
        reply_author_jid: ask.from_jid,
    });
    return [
        ask,
        answer(now - 4 * HOUR, 'mira', 'The Old Man and the Sea. Short and wintry enough.', 'cheogram-7f1c'),
        answer(now - 3 * HOUR, 'kaisa', 'Or Breakfast at Tiffany’s.', 'cheogram-a20b'),
        row(j, now - 2 * HOUR, 'reed', 'Let’s vote on Friday.'),
    ];
}

function roomRow(jid: string, name: string, history: Message[], threaded: boolean, unread: number): ChatEntry {
    return {
        jid,
        name,
        source: 'bookmarks',
        room_state: 'joined',
        groupchat: true,
        autojoin: true,
        last_activity: history.at(-1)!.timestamp,
        last_message: history.at(-1)!,
        unread,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        ...(threaded ? { threaded: true } : {}),
    };
}

mockHandler('mock.threads_rooms', (_args, ctx) => {
    if (ctx.chats.some((c) => c.jid === MOCK_FORUM_ROOM)) return null;
    const now = nowUs();
    const forum = forumHistory(now);
    const replies = repliesHistory(now);
    ctx.history[MOCK_FORUM_ROOM] = forum;
    ctx.history[MOCK_REPLIES_ROOM] = replies;
    for (const [id, title] of Object.entries(TITLES)) titles(ctx)[`${MOCK_FORUM_ROOM}\n${id}`] = title;
    // Read up to two hours ago: Routes' newest three, General's newest one are unread.
    reads(ctx).set(MOCK_FORUM_ROOM, now - 2 * HOUR);
    const unread = forum.filter((m) => !m.is_outgoing && m.timestamp > now - 2 * HOUR).length;
    for (const chat of [roomRow(MOCK_FORUM_ROOM, 'Hiking club', forum, true, unread), roomRow(MOCK_REPLIES_ROOM, 'Book club', replies, false, 0)]) {
        ctx.chats.push(chat);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    return null;
});

/**
 * `message mark_own_read` with `thread` (or `general`): that one's read
 * point moves to the row named, the room's unread count is what is left
 * unread in all of them, and `<Threads>` tells the list. Without either,
 * mock-transport.ts's own answer (the whole chat read).
 */
mockHandler('message.mark_own_read', (args, ctx) => {
    const general = args.general === true || args.general === 1 || args.general === '1';
    const thread = general ? '' : String(args.thread ?? '');
    const rows = ctx.history[ctx.jid] ?? [];
    const at = Number(args.timestamp ?? 0) || rows.find((m) => m.id === args.id)?.timestamp || 0;
    const key = `${ctx.jid}\n${thread}`;
    const r = reads(ctx);
    // Forward only, as libtacky moves a read point.
    if (at > (r.get(key) ?? r.get(ctx.jid) ?? 0)) r.set(key, at);
    const byThread = new Map<string, Message[]>();
    for (const m of rows) (byThread.get(m.thread ?? '') ?? byThread.set(m.thread ?? '', []).get(m.thread ?? '')!).push(m);
    let left = 0;
    for (const [t, ms] of byThread) left += unreadIn(ctx, ctx.jid, t, ms);
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    if (chat && chat.unread !== left) {
        chat.unread = left;
        if (!left) chat.unread_mentions = 0;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.emit('message', 'Threads', { acc: ctx.acc, jid: ctx.jid });
    return null;
});
