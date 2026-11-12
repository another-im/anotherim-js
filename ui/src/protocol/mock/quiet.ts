import { rowId } from './ids.js';
import type { JsonValue } from '../frames.js';
import { mockHandler } from './handlers.js';

/*
 * Muting, drafts and blocking as tacky answers them (NOTIFY.md): a mute or a
 * draft lands on the chat's row and comes back as `chatlist <Item>` (a draft
 * as `chats <Draft>` too); the block list is a set that `blocking <Changed>`
 * announces whole, as the server's push would.
 */

function nowIso(): string {
    return new Date().toISOString();
}

mockHandler('chats.mute', (args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    if (!chat) return null;
    const until = args.until;
    chat.muted = 1;
    chat.muted_until = until === 'never' || until === undefined ? 'never' : new Date(Date.now() + Number(until) * 1000).toISOString();
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return null;
});

mockHandler('chats.unmute', (_args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    if (!chat) return null;
    chat.muted = 0;
    chat.muted_until = '';
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return null;
});

mockHandler('chats.draft', (args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    const text = String(args.text ?? '');
    const ts = nowIso();
    if (chat) {
        chat.draft = text;
        chat.draft_ts = text ? ts : '';
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.emit('chats', 'Draft', { acc: ctx.acc, jid: ctx.jid, text, ts });
    return null;
});

mockHandler('chats.drafts', (_args, ctx) => {
    const out: Record<string, { text: string; ts: string }> = {};
    for (const c of ctx.chats) if (c.draft) out[c.jid] = { text: c.draft, ts: c.draft_ts ?? '' };
    return out as unknown as JsonValue;
});

function blocked(ctx: { state: Map<string, unknown> }): Set<string> {
    let s = ctx.state.get('blocked') as Set<string> | undefined;
    if (!s) {
        s = new Set<string>();
        ctx.state.set('blocked', s);
    }
    return s;
}

function jidsOf(v: unknown): string[] {
    if (Array.isArray(v)) return v.map(String);
    if (typeof v === 'string') return v.split(/\s+/).filter(Boolean);
    return [];
}

mockHandler('blocking.supported', () => 1);
// Our server's disco#info features: blocking with spam reports (XEP-0191, XEP-0377).
mockHandler('caps.server_features', () => ['urn:xmpp:blocking', 'urn:xmpp:reporting:1']);
mockHandler('blocking.list', (_args, ctx) => [...blocked(ctx)]);
mockHandler('blocking.block', (args, ctx) => {
    const s = blocked(ctx);
    for (const j of jidsOf(args.jid)) s.add(j);
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [...s] });
    return null;
});
mockHandler('blocking.unblock', (args, ctx) => {
    const s = blocked(ctx);
    for (const j of jidsOf(args.jid)) s.delete(j);
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [...s] });
    return null;
});
mockHandler('blocking.unblock_all', (_args, ctx) => {
    blocked(ctx).clear();
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [] });
    return null;
});

/*
 * Pinned messages (chatsync.tcl's pins, as tacky answers them): kept by the
 * row's stamp here, which is all the mock has to name a row by, and told
 * whole as `chats <PinnedMessages>`.
 */
function pinsOf(ctx: { state: Map<string, unknown>; acc: string; jid: string }): Array<{ id: string; at: number; timestamp: number }> {
    const k = `pins:${ctx.acc}\n${ctx.jid}`;
    let list = ctx.state.get(k) as Array<{ id: string; at: number; timestamp: number }> | undefined;
    if (!list) ctx.state.set(k, (list = []));
    return list;
}

/** The pins as tacky answers them: each with its row's own id here (libtacky 1.2), '' for none stored. */
function pinsTold(ctx: Parameters<Parameters<typeof mockHandler>[1]>[1]): JsonValue {
    const rows = ctx.history[ctx.jid] ?? [];
    return pinsOf(ctx).map((p) => {
        const row = rows.find((m) => m.timestamp === p.timestamp);
        return { ...p, message_id: row ? rowId(row) : '' };
    }) as unknown as JsonValue;
}

function toldPins(ctx: Parameters<Parameters<typeof mockHandler>[1]>[1]): JsonValue {
    const list = pinsTold(ctx);
    ctx.emit('chats', 'PinnedMessages', { acc: ctx.acc, jid: ctx.jid, pins: list });
    return list;
}

mockHandler('chats.pin_message', (args, ctx) => {
    const ts = Number(args.timestamp);
    if (!(ctx.history[ctx.jid] ?? []).some((m) => m.timestamp === ts)) throw new Error(`no message at ${ts}`);
    const list = pinsOf(ctx);
    if (!list.some((p) => p.timestamp === ts)) list.push({ id: `m${ts}`, at: Math.floor(Date.now() / 1000), timestamp: ts });
    return toldPins(ctx);
});

mockHandler('chats.unpin_message', (args, ctx) => {
    const ts = Number(args.timestamp);
    const list = pinsOf(ctx);
    const at = list.findIndex((p) => p.timestamp === ts);
    if (at >= 0) list.splice(at, 1);
    return toldPins(ctx);
});

mockHandler('chats.pinned_messages', (_args, ctx) => pinsTold(ctx));

/*
 * XEP-0377 as libtacky 1.1.9's `blocking report` does it: the report rides
 * in the block, so the JID is blocked and `blocking <Changed>` says so; the
 * reports are kept (`reports`) for a test to read.
 */
mockHandler('blocking.report', (args, ctx) => {
    const jid = String(args.jid ?? '');
    if (!jid) throw new Error('report: give -jid');
    const reason = String(args.reason ?? '');
    if (reason !== 'spam' && reason !== 'abuse') throw new Error('report: -reason is spam or abuse');
    let reports = ctx.state.get('reports') as Array<Record<string, unknown>> | undefined;
    if (!reports) ctx.state.set('reports', (reports = []));
    reports.push({ ...args });
    const s = blocked(ctx);
    s.add(jid.split('/')[0]!);
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [...s] });
    return '';
});

/*
 * XEP-0441 archiving preferences (libtacky 1.1.9's `mam prefs` and
 * `set_prefs`): the archive's default and its two lists, `always` until
 * set otherwise.
 */
function mamPrefs(ctx: { state: Map<string, unknown> }): { default: string; always: string[]; never: string[] } {
    let p = ctx.state.get('mam-prefs') as { default: string; always: string[]; never: string[] } | undefined;
    if (!p) ctx.state.set('mam-prefs', (p = { default: 'always', always: [], never: [] }));
    return p;
}

mockHandler('mam.prefs', (_args, ctx) => ({ ...mamPrefs(ctx) }) as unknown as JsonValue);
mockHandler('mam.set_prefs', (args, ctx) => {
    const d = String(args.default ?? '');
    if (d !== 'always' && d !== 'never' && d !== 'roster') throw new Error('set_prefs: -default is always, never or roster');
    const p = mamPrefs(ctx);
    p.default = d;
    if (args.always !== undefined) p.always = jidsOf(args.always);
    if (args.never !== undefined) p.never = jidsOf(args.never);
    return { ...p } as unknown as JsonValue;
});

/*
 * XEP-0215 (libtacky's `extdisco fetch`): the mock server's STUN and TURN
 * services as the ICE URLs libtacky renders, so Settings' "Hide my IP
 * address from contacts" finds a relay.
 */
mockHandler('extdisco.fetch', () => 'stun:turn.another.im:3478 turn:u:p@turn.another.im:3478?transport=udp');
