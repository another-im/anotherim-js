import type { Args, JsonValue } from '../frames.js';
import type { Message } from '../model.js';

/*
 * libtacky's message ids, as the mock keeps them: every stored row gets
 * one when it is first seen (`m` and the stamp it had then, so a test can
 * name it) and keeps it whatever happens to its stamp. A method naming a row
 * by `-id` (or `-message_id`, `-reply_to_id`) is turned back into the stamp
 * the handlers look rows up by, and an event naming a row by stamp carries
 * its id, as libtacky's client emit adds it (modules/client.tcl RowEvents).
 */

/** The id the mock gives a row first seen at `ts`. */
export function mockId(ts: number): string {
    return `m${ts}`;
}

/**
 * A stanza id (`own_id`, `origin_id`) as libtacky makes one: a
 * random UUID (RFC 9562 v4, XEP-0359 §2.1), which says nothing of when the
 * message was sent, so nothing may read a stamp or an order out of it. Not
 * `crypto.randomUUID`, which an insecure dev origin lacks.
 */
export function stanzaId(): string {
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The row's id, given now if it has none. */
export function rowId(m: Message): string {
    if (!m.id) m.id = mockId(m.timestamp);
    return m.id;
}

/**
 * Every stored message has an id another device finds it by (a stanza-id,
 * else an origin-id or our own), as libtacky's store does: a pin names it
 * so (state/pins.ts). The mock's own copy of the history only, never the
 * fixtures' rows that tests draw as they are.
 */
export function giveStanzaIds(history: Record<string, Message[]>): void {
    for (const rows of Object.values(history)) {
        if (!Array.isArray(rows)) continue;
        for (const m of rows) {
            if (m && typeof m === 'object' && !m.server_id && !m.origin_id && !m.own_id && m.timestamp) m.server_id = `sid-${m.timestamp}`;
        }
    }
}

/**
 * Give every row of the store an id, and its pointers at other rows the
 * ids beside their stamps, as libtacky serves them: `reply_to_id` and
 * `thread_root_id` where the chat holds the row, `caption_id` for the
 * caption row (which the mock folds away, so its id is the one it would have).
 */
export function giveIds(history: Record<string, Message[]>): void {
    for (const rows of Object.values(history)) {
        if (!Array.isArray(rows)) continue;
        let at: Map<number, Message> | null = null;
        const find = (ts: number): Message | undefined => {
            at ??= new Map(rows.map((r) => [r.timestamp, r]));
            return at.get(ts);
        };
        for (const m of rows) {
            if (!m || typeof m !== 'object') continue;
            rowId(m);
            if (m.reply_to_ts && !m.reply_to_id) {
                const r = find(m.reply_to_ts);
                if (r) m.reply_to_id = rowId(r);
            }
            if (m.thread_root_ts && !m.thread_root_id) {
                const r = find(m.thread_root_ts);
                if (r) m.thread_root_id = rowId(r);
            }
            if (m.caption_ts && !m.caption_id) m.caption_id = mockId(m.caption_ts);
        }
    }
}

/**
 * Each chat row's `last_message` with the id of the stored row it is, as
 * libtacky's ChatEntry carries the whole Message: a copy made before the
 * history was given ids (a world's fixtures cloned apart) would have none,
 * and a row named by it (Mark read from the list) would name nothing.
 */
export function giveChatIds(chats: ReadonlyArray<{ jid: string; last_message?: Message }>, history: Record<string, Message[]>): void {
    for (const c of chats) {
        const m = c.last_message;
        if (!m || typeof m !== 'object' || m.id) continue;
        const stored = (history[c.jid.replace(/\?join$/, '')] ?? []).find((r) => r.timestamp === m.timestamp);
        m.id = stored ? rowId(stored) : mockId(m.timestamp);
    }
}

/** The methods whose `-id` names a chat row (libtacky: never a `-timestamp`). */
const BY_ID = new Set([
    'message.edit',
    'message.react',
    'message.retract',
    'message.forward',
    'message.retry',
    'message.resend',
    'message.retry_upload',
    'message.uploaded',
    'message.revisions',
    'message.raw_xml',
    'message.thread_id',
    'message.readers',
    'message.mark_displayed',
    'message.mark_own_read',
    'message.mark_p2p_sent',
    'message.mark_p2p_received',
    'message.mark_p2p_state',
    'message.send_direct',
    'message.moderate',
    'message.set_caption',
    'message.clear_reactions',
    'chats.pin_shared',
    'chats.unpin_shared',
    'chats.view',
    'calls.hide',
    'groupcall.decline',
    'muc.accept_invite',
    'muc.decline_invite',
    'file.request_direct',
]);
/** Those that call it `-message_id`, their `-id` being something else. */
const BY_MESSAGE_ID = new Set(['message.select_action', 'groupcall.join']);
/** Sends, whose answered row is `-reply_to_id`. */
const SENDS = new Set(['message.send', 'message.send_file', 'message.send_album', 'stickers.send']);

/**
 * Turn a method's row id into the stamp the handlers find rows by, in
 * place; an id that names no row is an error, as libtacky's RowArgs makes
 * it, and so is a `-timestamp` from the caller (removed in 1.3.0).
 */
export function idsToStamps(module: string, method: string, args: Args, history: Record<string, Message[]>): void {
    const name = `${module}.${method}`;
    // A room's chat as libtacky files it (`room?join`, the shared pins) is the mock's room.
    const chat = String((module === 'chats' ? args.jid : (args.chat ?? args.jid)) ?? '').replace(/\?join$/, '');
    const rows = history[chat] ?? [];
    const stampOf = (id: string): number => {
        const row = rows.find((m) => m.id === id);
        if (!row) throw new Error(`no message with id ${id}`);
        return row.timestamp;
    };
    const resolve = (field: string, into: string) => {
        const id = args[field];
        if (typeof id !== 'string' || id === '') return;
        // `message retry`'s older `-id` was the row's stamp: a number that is no row's id.
        if (name === 'message.retry' && /^\d+$/.test(id) && !rows.some((m) => m.id === id)) {
            args[into] = Number(id);
            delete args[field];
            return;
        }
        const ts = stampOf(id);
        if (args[into] !== undefined && Number(args[into]) !== ts) throw new Error(`${field} and ${into} name different messages`);
        args[into] = ts;
        delete args[field];
    };
    if ((BY_ID.has(name) || BY_MESSAGE_ID.has(name)) && args.timestamp !== undefined) {
        throw new Error(`${name}: -timestamp was removed in libtacky 1.3.0; name the message by -${BY_ID.has(name) ? 'id' : 'message_id'}`);
    }
    if (BY_ID.has(name)) resolve('id', 'timestamp');
    else if (BY_MESSAGE_ID.has(name)) resolve('message_id', 'timestamp');
    else if (SENDS.has(name)) resolve('reply_to_id', 'reply_to_ts');
}

/** The events that name a row, by which stamp, under which name its id goes, and which argument is its chat. */
const ROW_EVENTS: Record<string, { stamp: string; id: string; chat: string }> = {
    'message.Status': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.Confirmed': { stamp: 'newtimestamp', id: 'id', chat: 'jid' },
    'message.Reactions': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.Retracted': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.Removed': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.Expired': { stamp: 'timestamp', id: 'message_id', chat: 'jid' },
    'message.OwnRead': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.Readers': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.Tail': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'message.UploadNeeded': { stamp: 'timestamp', id: 'id', chat: 'chat' },
    'polls.Updated': { stamp: 'timestamp', id: 'id', chat: 'jid' },
    'groupcall.Invited': { stamp: 'timestamp', id: 'id', chat: 'chat' },
    'notify.Notify': { stamp: 'timestamp', id: 'message_id', chat: 'jid' },
};

/** An event's row id, where it names a stored row by stamp and carries none yet; and a carried row's own. */
export function eventIds(module: string, name: string, args: Record<string, JsonValue>, history: Record<string, Message[]>): void {
    const m = args.message;
    if (m && typeof m === 'object' && !Array.isArray(m) && typeof m.timestamp === 'number') rowId(m as unknown as Message);
    const how = ROW_EVENTS[`${module}.${name}`];
    if (!how || args[how.id] !== undefined) return;
    const ts = Number(args[how.stamp] ?? args.timestamp ?? 0);
    const chat = String(args[how.chat] ?? '');
    if (!ts || !chat) return;
    const row = (history[chat] ?? []).find((r) => r.timestamp === ts);
    if (row) args[how.id] = rowId(row);
}
