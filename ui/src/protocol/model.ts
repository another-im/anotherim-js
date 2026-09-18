/**
 * The row types the backend actually sends, transcribed from the `-types` and
 * `-schemas` tables of `another-tacky/lib/tackyd-json/tackyd-json.tcl`. That
 * table is the wire contract: every field named there is typed, and every
 * field not named there arrives as a string.
 *
 * Keep this file in step with that table. Where a type here is wider than the
 * table (an unknown-but-present field), it is marked.
 */

/** `message` -- one row of the chat history. */
export interface Message {
    /**
     * **Microseconds**, and also the row's key within a chat.
     *
     * Tacky counts time in microseconds everywhere -- `clock microseconds` is
     * what stamps a row -- so every one of these is 1000x what `Date` wants.
     * `views/format.ts` is where that conversion lives; see `Stamp.qml`, which
     * says the same thing on the Qt side.
     */
    timestamp: number;
    /** Set when the server echoed a pending send under a new stamp. */
    newtimestamp?: number;
    is_outgoing: boolean;
    edited: boolean;
    edited_ts: number;
    retracted: boolean;
    reply_to_ts: number;
    reactions: Record<string, { reactors: string[]; mine: boolean }>;
    /** Absent on a retracted row, which is a tombstone with no payload. */
    content?: MessageContent;
    /** Not in the typed table, so a string: `sent`, `delivered`, ... */
    server_status?: string;
    remote_status?: string;
    fail_reason?: string;
    encryption?: string;
    jid?: string;
    nick?: string;
    own_id?: string;
}

/**
 * The payload, as a tagged union rather than a record with everything in it.
 *
 * `messagestore` builds one of two shapes and sends only the keys that shape
 * has: a `text` content carries `body` and no `attachments`, a `media` one
 * carries `attachments` and a `caption` (which may be "" for a bare share) and
 * no `body`, and `formatting` appears only when the message actually had
 * spans. Declaring them all required was how `content.attachments.map(...)`
 * came to throw on every plain text message -- each row's own render died, so
 * the day separators around them were all that reached the page.
 *
 * Read the display text with {@link messageBody} and the list with
 * {@link messageAttachments} rather than reaching in.
 */
export interface MessageContent {
    /** `text` or `media`. */
    type: string;
    /** `text` only. */
    body?: string;
    /** `media` only. */
    caption?: string;
    /** Only when the message carried them. */
    formatting?: Array<{ type: string; offset: number; length: number }>;
    /** Only on a search hit. */
    matches?: Array<{ offset: number; length: number }>;
    /** `media` only. */
    attachments?: Attachment[];
}

/**
 * The text a bubble shows: a `text` content's body, a `media` one's caption,
 * and nothing at all for a tombstone. The same rule as `ChatModel::bodyOf`.
 */
export function messageBody(m: Message): string {
    if (m.retracted) return '';
    const c = m.content;
    if (!c) return '';
    return (c.type === 'media' ? c.caption : c.body) ?? '';
}

/** A message's attachments, which most messages do not have. */
export function messageAttachments(m: Message): Attachment[] {
    if (m.retracted) return [];
    return m.content?.attachments ?? [];
}

export interface Attachment {
    url: string;
    path: string;
    type: string;
    name: string;
    size: number;
    mime: string;
}

/** `chat_entry` -- one row of the chat list. */
export interface ChatEntry {
    jid: string;
    name?: string;
    groupchat: boolean;
    autojoin: boolean;
    last_activity: number;
    unread: number;
    unread_mentions: number;
    approved: boolean;
    groups: string[];
    /** Untyped in the table, so a string. */
    last_message?: string;
    acc?: string;
}

/** `roster_item` */
export interface RosterItem {
    jid: string;
    name?: string;
    subscription?: string;
    ask?: string;
    approved: boolean;
    groups: string[];
}

/** `occupant` -- a MUC participant. */
export interface Occupant {
    nick: string;
    jid?: string;
    role?: string;
    affiliation?: string;
    caps: OccupantCaps;
}

export interface OccupantCaps {
    kick: boolean;
    ban: boolean;
    make_moderator: boolean;
    grant_voice: boolean;
    revoke_voice: boolean;
    grant_membership: boolean;
    revoke_membership: boolean;
}

/** `bookmark` */
export interface Bookmark {
    jid: string;
    name?: string;
    nick?: string;
    autojoin: boolean;
}

/** `presence` */
export interface Presence {
    show?: string;
    status?: string;
    priority: number;
    idle_since: number;
    client?: { name?: string; version?: string; features: string[] };
}

/** `avatar_meta` */
export interface AvatarMeta {
    bytes: number;
    width: number;
    height: number;
    type?: string;
    id?: string;
}

/** `omemo_trust` -- one row of the trust list. */
export interface OmemoTrust {
    device: number;
    active: boolean;
    fingerprint?: string;
    new_fingerprint?: string;
    trust?: string;
    label?: string;
}

/** `audio_device` */
export interface AudioDevice {
    id?: string;
    name?: string;
    default: boolean;
}

/** `call_row` */
export interface CallRow {
    peer_ringing: boolean;
    sid?: string;
    jid?: string;
    state?: string;
    direction?: string;
}

/**
 * `form` / `form_field` -- an XEP-0004 data form as the backend flattens it.
 * The same shape serves registration, MUC configuration and voice requests,
 * which is why the renderer is one component (`views/data-form.ts`).
 */
export interface DataForm {
    title?: string;
    instructions?: string;
    fields: FormField[];
}

export interface FormField {
    /** `var` on the wire; the answer is keyed by it. */
    name?: string;
    /** XEP-0004 field type: `fixed`, `boolean`, `text-multi`, `list-single`, `list-multi`, `text-private`, `jid-single`, ... */
    type: string;
    label: string;
    desc?: string;
    required: boolean;
    /** A single-valued field's answer; `fixed` puts its prose here. */
    value: string[];
    options: Array<{ label: string; value: string }>;
    /** XEP-0221 media, which in practice is a registration CAPTCHA. */
    media?: { cid: string; type: string };
}

/** `goto_result` -- a history window centred on one message. */
export interface GotoResult {
    messages: Message[];
    anchor: number;
    bounded_before: boolean;
    bounded_after: boolean;
}

/** `account/get` */
export interface AccountInfo {
    acc?: string;
    jid?: string;
    enabled: boolean;
    resource?: string;
    password?: string;
    host?: string;
    port?: string;
}

/** The states `conn <State>` reports. Anything else is treated as `waiting`. */
export type ConnState = 'disconnected' | 'connecting' | 'connected' | 'waiting';

/**
 * `storage.status` -- a **bare string**, not an object.
 *
 * `storage.tcl`'s `status` method returns the store's state directly, and the
 * `tackyd-json` schema table has no entry for it, so it crosses as a JSON
 * string. Getting this wrong is quiet rather than loud: reading a `.state`
 * property off a string yields `undefined`, the gate opens, and the UI happily
 * writes into a store that is still locked.
 */
export type StorageStatus =
    | 'locked'
    | 'plaintext'
    | 'unlocked'
    | 'pending-encrypt'
    | 'pending-decrypt'
    | (string & {});

/**
 * The states that hold the UI back, as `StorageController::gating` has them.
 *
 * A pending migration gates as hard as a locked store: while one is pending,
 * tacky installs no module but `storage`, so anything else the UI asked would
 * go unanswered.
 */
export function storageGating(status: StorageStatus): boolean {
    return status === 'locked' || status === 'pending-encrypt' || status === 'pending-decrypt';
}
