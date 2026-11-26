import type { Args, JsonValue } from '../frames.js';
import type { Message, MessageContent } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';
import { stanzaId } from './ids.js';

/*
 * Scheduled messages (https://ns.another.im/schedule/0) as libtacky 1.1.4 answers them:
 * a send with `at` is kept here, not in the history, listed by `schedule
 * list`, changed, cancelled or sent early, and told as `schedule <Changed>`
 * with the chat's count. At its time (a timer, so `make dev` shows a release
 * a minute ahead) it moves into the history as a sent message (`message
 * <New>`), as the scheduler's copy coming back would move it.
 *
 * What can be scheduled: a contact (an XMPP one or a Telegram one alike);
 * not a secret chat, not a room's private message, and the fixture room
 * only as "not subscribed", so the greyed menu item and its reason show.
 * Mira has two waiting from the start, one of them silent.
 */

const HORIZON_US = 365 * 86_400 * 1_000_000;
const ROOM = 'tacky@conference.another.im';

interface Held {
    timers: Map<number, ReturnType<typeof setTimeout>>;
    lists: Map<string, Message[]>;
}

function held(ctx: MockContext): Held {
    let h = ctx.state.get('schedule') as Held | undefined;
    if (!h) {
        h = { timers: new Map(), lists: new Map() };
        ctx.state.set('schedule', h);
        seed(h, ctx.acc);
    }
    return h;
}

/** Mira's two, so the chip, the list and a silent one are there in `make dev`. */
function seed(h: Held, acc: string): void {
    const now = Date.now();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    h.lists.set(key(acc, 'mira@example.org'), [
        row(nowUs() - 2_000_000, (now + 8 * 3_600_000) * 1000, { type: 'text', body: 'Remember to bring the bread for the ducks!' }, false),
        row(nowUs() - 1_000_000, tomorrow.getTime() * 1000, { type: 'text', body: 'Good morning! Happy birthday 🎂' }, true),
    ]);
}

function row(timestamp: number, at: number, content: MessageContent, silent: boolean): Message {
    const id = stanzaId();
    return {
        timestamp,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: 'scheduled',
        own_id: id,
        origin_id: id,
        schedule_id: `S${timestamp}`,
        scheduled_at: at,
        ...(silent ? { silent: true } : {}),
        content,
    };
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid.replace(/\?join$/, '')}`;
}

function listOf(ctx: MockContext, jid: string): Message[] {
    const h = held(ctx);
    const k = key(ctx.acc, jid);
    let l = h.lists.get(k);
    if (!l) h.lists.set(k, (l = []));
    return l;
}

/** Why the chat cannot be scheduled, '' when it can (libtacky's `reason`). */
function refusal(ctx: MockContext, jid: string): string {
    const bare = jid.replace(/\?join$/, '');
    const chat = ctx.chats.find((c) => c.jid === jid || c.jid === bare);
    if (chat?.kind === 'mtproto') return 'secret';
    // A room MLS seals (mls.ts' rooms; libtacky 1.3.0's `mls`): a scheduler would send it unencrypted.
    if ((ctx.state.get('mls-rooms') as Map<string, { on?: boolean }> | undefined)?.get(bare)?.on) return 'mls';
    if (chat?.pm || (bare.includes('/') && bare.split('/')[0] === ROOM)) return 'pm';
    if (chat?.groupchat || bare === ROOM) return 'not_subscribed';
    return '';
}

function changed(ctx: MockContext, jid: string): void {
    ctx.emit('schedule', 'Changed', { acc: ctx.acc, chat: jid.replace(/\?join$/, ''), count: listOf(ctx, jid).length });
}

function arm(ctx: MockContext, jid: string, m: Message): void {
    const h = held(ctx);
    clearTimeout(h.timers.get(m.timestamp));
    const wait = Math.max(0, (m.scheduled_at ?? 0) / 1000 - Date.now());
    // A timer past ~24 days would fire at once: those wait for a reload.
    if (wait > 2_000_000_000) return;
    h.timers.set(
        m.timestamp,
        setTimeout(() => release(ctx, jid, m.timestamp), wait),
    );
}

/** The scheduler sent it: out of the list, into the history as a confirmed send. */
function release(ctx: MockContext, jid: string, ts: number): void {
    const h = held(ctx);
    h.timers.delete(ts);
    const l = listOf(ctx, jid);
    const i = l.findIndex((m) => m.timestamp === ts);
    if (i < 0) return;
    const [m] = l.splice(i, 1);
    const bare = jid.replace(/\?join$/, '');
    const sent: Message = { ...m!, timestamp: nowUs(), server_status: '', scheduled_at: undefined, schedule_id: undefined };
    delete sent.scheduled_at;
    delete sent.schedule_id;
    (ctx.history[bare] ??= []).push(sent);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: bare, message: sent as unknown as JsonValue });
    changed(ctx, jid);
}

/**
 * A send with `at` (`message send`, `send_file`, `send_album`): checked as
 * libtacky checks it, kept, and answered with its key. Called from the
 * switch in `mock-transport.ts`, ahead of the send's own case.
 */
export function mockScheduleSubmit(ctx: MockContext, args: Args, content: MessageContent): JsonValue {
    const jid = ctx.jid;
    const at = Number(args.at);
    if (!Number.isFinite(at) || at <= 0) throw new Error('schedule: -at must be a time in microseconds since the epoch');
    const why = refusal(ctx, jid);
    if (why === 'not_subscribed') throw new Error('a message to a room is scheduled only while we are its MUC/Sub subscriber');
    if (why === 'mls') throw new Error('SCHEDULE MLS: a message to a room or channel MLS seals cannot be scheduled: the scheduler would send it unencrypted');
    if (why) throw new Error(`this chat cannot be scheduled (${why})`);
    if (at > nowUs() + HORIZON_US) throw new Error('the time is past what the scheduler takes (31536000 seconds ahead)');
    const l = listOf(ctx, jid);
    if (l.length >= 100) throw new Error('the chat has as many scheduled messages as the scheduler takes (100)');
    const m = row(nowUs(), at, content, !!args.silent && args.silent !== '0');
    l.push(m);
    l.sort((a, b) => (a.scheduled_at ?? 0) - (b.scheduled_at ?? 0));
    arm(ctx, jid, m);
    changed(ctx, jid);
    return m.timestamp;
}

mockHandler('schedule.supported', (args, raw) => {
    const ctx = onChat(raw, args);
    const why = refusal(ctx, ctx.jid);
    return { supported: !why, max_at: why ? 0 : nowUs() + HORIZON_US, reason: why };
});

mockHandler('schedule.list', (args, raw) => {
    const ctx = onChat(raw, args);
    const h = held(ctx);
    if (args.chat) {
        const l = listOf(ctx, ctx.jid);
        for (const m of l) if (!h.timers.has(m.timestamp)) arm(ctx, ctx.jid, m);
        return l.map((m) => ({ ...m })) as unknown as JsonValue;
    }
    const all: Message[] = [];
    for (const [k, l] of h.lists) if (k.startsWith(`${ctx.acc}\n`)) all.push(...l.map((m) => ({ ...m, jid: k.slice(ctx.acc.length + 1) })));
    return all.sort((a, b) => (a.scheduled_at ?? 0) - (b.scheduled_at ?? 0)) as unknown as JsonValue;
});

/** The context with its `jid` the call's `chat` (the mock names `jid` from `args.jid` outside `message`). */
function onChat(ctx: MockContext, args: Args): MockContext {
    return { ...ctx, jid: String(args.chat ?? ctx.jid) };
}

function find(ctx: MockContext, args: Args): Message {
    const ts = Number(args.timestamp);
    const m = listOf(ctx, ctx.jid).find((x) => x.timestamp === ts);
    if (!m) throw new Error(`no scheduled message at ${ts} in ${ctx.jid}`);
    return m;
}

mockHandler('schedule.edit', (args, raw) => {
    const ctx = onChat(raw, args);
    const m = find(ctx, args);
    if (args.body !== undefined) {
        if (m.content?.type !== 'text') throw new Error('only the words of a text message can be changed');
        m.content = { ...m.content, body: String(args.body) };
    }
    if (args.at !== undefined) {
        const at = Number(args.at);
        if (at > nowUs() + HORIZON_US) throw new Error('the time is past what the scheduler takes (31536000 seconds ahead)');
        m.scheduled_at = at;
        listOf(ctx, ctx.jid).sort((a, b) => (a.scheduled_at ?? 0) - (b.scheduled_at ?? 0));
        arm(ctx, ctx.jid, m);
    }
    m.server_status = 'scheduled';
    delete m.error;
    changed(ctx, ctx.jid);
    return '';
});

mockHandler('schedule.cancel', (args, raw) => {
    const ctx = onChat(raw, args);
    const m = find(ctx, args);
    const h = held(ctx);
    clearTimeout(h.timers.get(m.timestamp));
    h.timers.delete(m.timestamp);
    const l = listOf(ctx, ctx.jid);
    l.splice(l.indexOf(m), 1);
    changed(ctx, ctx.jid);
    return '';
});

mockHandler('schedule.send_now', (args, raw) => {
    const ctx = onChat(raw, args);
    const m = find(ctx, args);
    const h = held(ctx);
    clearTimeout(h.timers.get(m.timestamp));
    ctx.later(() => release(ctx, ctx.jid, m.timestamp), 300);
    return '';
});
