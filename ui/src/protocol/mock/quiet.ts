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
