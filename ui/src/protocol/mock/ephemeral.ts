import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { keepRevision } from './chat.js';
import { nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { stanzaId } from './ids.js';

/*
 * XEP-0466 disappearing messages as libtacky's `ephemeral` module keeps
 * them (1.1.9): a timer per chat, `ephemeral <TimerChanged>` when it moves
 * and a notice row (`ephemeral_timer`) in the chat; a text sent while one
 * runs carries `expires_at` (mock-transport.ts's send asks `mockExpiry`).
 * `mock ephemeral` has Mira set a day's timer and puts a disappearing
 * message of hers and one of ours in her chat, for the tests and the
 * WebKit smoke.
 */

const US = 1000;

function timers(state: Map<string, unknown>): Map<string, number> {
    let m = state.get('ephemeral') as Map<string, number> | undefined;
    if (!m) {
        m = new Map();
        state.set('ephemeral', m);
    }
    return m;
}

/** What a row sent now into `jid` carries while its timer runs: `expires_at`, microseconds. */
export function mockExpiry(state: Map<string, unknown>, jid: string): Partial<Message> {
    const s = timers(state).get(jid.split('/')[0]!) ?? 0;
    return s ? { expires_at: nowUs() + s * 1_000_000 } : {};
}

function notice(ctx: MockContext, jid: string, seconds: number, by: string, outgoing: boolean, timestamp = nowUs()): Message {
    const row: Message = {
        timestamp,
        is_outgoing: outgoing,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: outgoing ? ctx.acc : jid,
        content: { type: 'ephemeral_timer', seconds, by, own: outgoing, body: seconds ? `Messages disappear after ${seconds} seconds` : 'Disappearing messages off' },
    };
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return row;
}

function setTimer(ctx: MockContext, jid: string, seconds: number, by: string): void {
    timers(ctx.state).set(jid, seconds);
    ctx.emit('ephemeral', 'TimerChanged', { acc: ctx.acc, jid, seconds, by });
    notice(ctx, jid, seconds, by, by === ctx.acc);
}

mockHandler('ephemeral.get_timer', (_args, ctx) => timers(ctx.state).get(ctx.jid.split('/')[0]!) ?? 0);

mockHandler('ephemeral.set_timer', (args, ctx) => {
    const jid = ctx.jid.split('/')[0]!;
    const seconds = Math.max(0, Number(args.seconds ?? 0) || 0);
    if ((timers(ctx.state).get(jid) ?? 0) !== seconds) setTimer(ctx, jid, seconds, ctx.acc);
    return '';
});

mockHandler('mock.ephemeral', (args, ctx) => {
    const jid = String(args.jid ?? 'mira@example.org');
    setTimer(ctx, jid, Number(args.seconds ?? 86_400), jid);
    const now = nowUs();
    const rows: Message[] = [
        {
            timestamp: now + 1 * US,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            from_jid: jid,
            nick: 'Mira',
            expires_at: now + 86_400_000_000,
            content: { type: 'text', body: 'This one is gone by tomorrow.' },
        },
        {
            timestamp: now + 2 * US,
            is_outgoing: true,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            server_status: '',
            remote_status: 'read',
            own_id: stanzaId(),
            expires_at: now + 5 * 60_000_000,
            content: { type: 'text', body: 'And mine in five minutes.' },
        },
    ];
    for (const row of rows) {
        (ctx.history[jid] ??= []).push(row);
        ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    }
    return null;
});

/**
 * `mock expire`: the disappearing rows of a chat whose time is up, told as
 * libtacky 1.1.10 tells them: with `preserve_history` on (the default) the
 * row is retracted, what it said kept as its history and its timer left on
 * it (`<Retracted>`); off, it is deleted (`<Expired>`).
 */
mockHandler('mock.expire', (args, ctx) => {
    const jid = String(args.jid ?? 'mira@example.org');
    const list = ctx.history[jid] ?? [];
    const off = ctx.state.get('history-off') === true;
    for (const m of [...list]) {
        if (!m.expires_at || m.retracted) continue;
        if (off) {
            list.splice(list.indexOf(m), 1);
            ctx.emit('message', 'Expired', { acc: ctx.acc, jid, id: m.server_id || m.own_id || '', timestamp: m.timestamp });
            continue;
        }
        keepRevision(ctx.state, jid, m, 'retract', '');
        m.retracted = true;
        m.content = undefined;
        ctx.emit('message', 'Retracted', { acc: ctx.acc, jid, timestamp: m.timestamp });
    }
    return null;
});
