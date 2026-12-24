import type { Args, JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { nowUs } from './fixtures.js';
import { mockHandler } from './handlers.js';
import { stanzaId } from './ids.js';

/*
 * XEP-0439's sending side as libtacky keeps it: `message send` with
 * `responses` (values, each its own label) and `actions` ({id, label})
 * stores them on our own row, and a reader's press of one comes back as
 * `message <ActionSelected>` {acc chat id message_id from}. `mock
 * actionSelected` {chat, id?, from?} stages that press on the chat's newest
 * row of ours with buttons (its first one unless `id`), from the chat's
 * peer unless `from` names someone (a room's occupant).
 *
 * The receiving side: `mock botKeyboard` {chat?} lands two messages from
 * the chat's peer (Pavel's unless `chat`), as a gateway hands a Telegram
 * bot's keyboards over: a welcome with two buttons and a reply keyboard,
 * then a newer question with a reply keyboard of its own, so the first
 * one's replies are an older message's. Both come encrypted, as the chat
 * is.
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

mockHandler('mock.botKeyboard', (args, ctx) => {
    const chat = String(args.chat ?? 'pavel@another.im');
    const now = nowUs();
    const row = (dt: number, body: string, over: Partial<Message>): Message => ({
        id: stanzaId(),
        timestamp: now + dt,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: chat,
        // Pavel's chat is encrypted: a row in the clear would be drawn red.
        encryption: 'omemo',
        content: { type: 'text', body },
        ...over,
    });
    const rows = [
        row(-2_000_000, 'Welcome to the Demo Shop.', {
            actions: [
                { id: 'shop:open', label: 'Open shop' },
                { id: 'shop:help', label: 'Help' },
            ],
            responses: [
                { value: 'Order', label: 'Order' },
                { value: 'Prices', label: 'Prices' },
            ],
        }),
        row(-1_000_000, 'Which size?', {
            responses: [
                { value: 'Small', label: 'Small' },
                { value: 'Medium', label: 'Medium' },
                { value: 'Large', label: 'Large one' },
                { value: 'Extra large, gift-wrapped', label: 'Extra large, gift-wrapped' },
            ],
        }),
    ];
    for (const m of rows) {
        (ctx.history[chat] ??= []).push(m);
        ctx.emit('message', 'New', { acc: ctx.acc, jid: chat, message: m as unknown as JsonValue });
    }
    return null;
});
