/**
 * A message's key within its chat: libtacky's `Message.id` (1.2), which
 * never changes while the row lives. The stamp is when it was said and the
 * chat's order, but it moves -- a send of ours confirmed under the server's
 * stamp, a row bumped a microsecond off a stamp taken -- so nothing here is
 * keyed by it any more.
 *
 * A row libtacky gives no id (a row of `schedule list`, a row from a
 * backend from before ids) is keyed `@<stamp>`, and a method naming it
 * goes out with the deprecated `-timestamp`: the one place a stamp still
 * names a row. An event without an id names its row by stamp the same way.
 */

export type MsgKey = string;

/** The key of a row: its id, else `@<stamp>`; '' for nothing at all. */
export function keyOf(m: { id?: string | undefined; timestamp?: number | undefined } | null | undefined): MsgKey {
    if (!m) return '';
    if (typeof m.id === 'string' && m.id !== '') return m.id;
    const ts = Number(m.timestamp) || 0;
    return ts ? `@${ts}` : '';
}

/** The stamp a fallback key carries; 0 for an id. */
export function keyStamp(k: MsgKey): number {
    return k.startsWith('@') ? Number(k.slice(1)) || 0 : 0;
}

/**
 * The arguments that name a row to a method: `-id` (or the method's own
 * name for it, `message_id` where `id` means something else), or the
 * deprecated `-timestamp` for a key with no id.
 */
export function keyArgs(k: MsgKey): { id: string } | { timestamp: number };
export function keyArgs(k: MsgKey, name: 'message_id'): { message_id: string } | { timestamp: number };
export function keyArgs(k: MsgKey, name: 'id' | 'message_id' = 'id'): { id: string } | { message_id: string } | { timestamp: number } {
    const ts = keyStamp(k);
    if (ts) return { timestamp: ts };
    return name === 'id' ? { id: k } : { message_id: k };
}

/** `-reply_to_id`, or the stamp's `-reply_to_ts` for a key with no id; nothing for none. */
export function replyArgs(k: MsgKey | undefined): { reply_to_id: string } | { reply_to_ts: number } | Record<string, never> {
    if (!k) return {};
    const ts = keyStamp(k);
    return ts ? { reply_to_ts: ts } : { reply_to_id: k };
}

/** The row an event names: its `id` (or `message_id`), else its `timestamp`. */
export function eventKey(args: Readonly<Record<string, unknown>>, name: 'id' | 'message_id' = 'id'): MsgKey {
    const id = args[name];
    if (typeof id === 'string' && id !== '') return id;
    const ts = Number(args.timestamp ?? 0) || 0;
    return ts ? `@${ts}` : '';
}

/** The key of the row a row answers (XEP-0461); '' for none. */
export function replyKey(m: { reply_to_id?: string | undefined; reply_to_ts?: number | undefined }): MsgKey {
    return keyOf({ id: m.reply_to_id, timestamp: m.reply_to_ts });
}

/** The key of the row a thread was opened from; '' for none. */
export function threadRootKey(m: { thread_root_id?: string | undefined; thread_root_ts?: number | undefined }): MsgKey {
    return keyOf({ id: m.thread_root_id, timestamp: m.thread_root_ts });
}

/** The key of a media row's caption row; '' for none. */
export function captionKey(m: { caption_id?: string | undefined; caption_ts?: number | undefined }): MsgKey {
    return keyOf({ id: m.caption_id, timestamp: m.caption_ts });
}
