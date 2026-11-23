import type { Args, JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { mockHandler } from './handlers.js';

/*
 * XEP-0439's sending side as libtacky 1.3.0 keeps it: `message send` with
 * `responses` (values, each its own label) and `actions` ({id, label})
 * stores them on our own row, and a reader's press of one comes back as
 * `message <ActionSelected>` {acc chat id message_id from}. `mock
 * actionSelected` {chat, id?, from?} stages that press on the chat's newest
 * row of ours with buttons (its first one unless `id`), from the chat's
 * peer unless `from` names someone (a room's occupant).
 */

/** The row fields a send's `responses`/`actions` give our own row. */
export function quickOf(args: Args): Partial<Message> {
    const responses = Array.isArray(args.responses)
        ? args.responses.map((v) => String(v)).filter(Boolean).map((value) => ({ value, label: value }))
        : [];
    const actions = Array.isArray(args.actions)
        ? args.actions
              .map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? { id: String(a.id ?? ''), label: String(a.label ?? a.id ?? '') } : null))
              .filter((a): a is { id: string; label: string } => !!a && !!a.id)
        : [];
    return { ...(responses.length ? { responses } : {}), ...(actions.length ? { actions } : {}) };
}

mockHandler('mock.actionSelected', (args, ctx) => {
    const chat = String(args.chat ?? ctx.jid);
    const row = [...(ctx.history[chat] ?? [])].reverse().find((m) => m.is_outgoing && m.actions?.length);
    if (!row) throw new Error(`no message of ours with buttons in ${chat}`);
    const id = String(args.id ?? row.actions![0]!.id);
    ctx.emit('message', 'ActionSelected', {
        acc: ctx.acc,
        chat,
        id,
        message_id: (row.id ?? '') as JsonValue,
        timestamp: row.timestamp,
        from: String(args.from ?? chat),
    });
    return null;
});
