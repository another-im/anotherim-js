import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Group calls as far as the invite row goes (state/group-calls.ts): Join,
 * Decline and Leave change the `call_invite` row as libtacky does, and the
 * row comes again as `message <Edited>`. No legs, no media.
 */

function chatOf(args: Record<string, unknown>): string {
    return String(args.chat ?? '').replace(/\?join$/, '');
}

type InviteContent = { type: string; room?: string; state?: string; active?: boolean; live?: boolean };

function invite(ctx: MockContext, chat: string, ts: unknown): Message {
    const row = (ctx.history[chat] ?? []).find((m) => m.timestamp === Number(ts) && m.content?.type === 'call_invite');
    if (!row) throw new Error('item-not-found: no call invite there');
    return row;
}

function change(ctx: MockContext, chat: string, row: Message, patch: Partial<InviteContent>): void {
    row.content = { ...(row.content as unknown as InviteContent), ...patch } as unknown as Message['content'];
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: chat, timestamp: row.timestamp, message: row as unknown as JsonValue });
}

mockHandler('groupcall.join', (args, ctx) => {
    const chat = chatOf(args);
    const row = invite(ctx, chat, args.timestamp);
    const c = row.content as unknown as InviteContent;
    if (c.live === false) {
        change(ctx, chat, row, { state: 'ended' });
        throw new Error('item-not-found: the call is over');
    }
    change(ctx, chat, row, { state: 'joined', active: true, live: true });
    return c.room ?? '';
});

mockHandler('groupcall.decline', (args, ctx) => {
    const chat = chatOf(args);
    change(ctx, chat, invite(ctx, chat, args.timestamp), { state: 'declined' });
    return null;
});

mockHandler('groupcall.leave', (args, ctx) => {
    const room = String(args.jid ?? '');
    for (const [chat, rows] of Object.entries(ctx.history)) {
        for (const row of rows) {
            const c = row.content as unknown as InviteContent | undefined;
            if (c?.type === 'call_invite' && c.room === room && c.active) change(ctx, chat, row, { active: false });
        }
    }
    return null;
});
