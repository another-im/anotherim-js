/**
 * The row types the backend actually sends, transcribed from the `-types` and
 * `-schemas` tables of `another-tacky/lib/tackywire/tackywire.tcl`. That
 * table is the wire contract: every field named there is typed, and every
 * field not named there arrives as a string.
 *
 * Keep this file in step with that table. Where a type here is wider than the
 * table (an unknown-but-present field), it is marked.
 */
import { t, tn } from '../i18n/index.js';
// The enums the schema defines (schema/tacky.schema.json), re-exported under
// the names the views have always imported from here.
import type { BackupFormat, ConnState, LinkMetadata, MatrixChatEntry, MediaEngine, Mention, Poll, QuickAction, QuickResponse, Span, StorageStatus } from './generated/api.js';
import { isMissing, isOff } from './missing.js';

/** `message` -- one row of the chat history. */
export interface Message {
    /**
     * libtacky's name for the row (1.2): opaque, unique within the account,
     * the same for as long as the row lives, while `timestamp` may move (a
     * send of ours confirmed under the server's stamp, a row bumped off a
     * stamp taken). What every per-message key here is (`message-key.ts`).
     */
    id?: string;
    /**
     * **Microseconds**: when it was said, and the chat's order -- not its
     * identity, which is `id`.
     *
     * Tacky counts time in microseconds everywhere -- `clock microseconds` is
     * what stamps a row -- so every one of these is 1000x what `Date` wants.
     * `views/format.ts` is where that conversion lives; see `Stamp.qml`, which
     * says the same thing on the Qt side.
     */
    timestamp: number;
    /** Set when the server echoed a pending send under a new stamp (deprecated by libtacky: `id` stays). */
    newtimestamp?: number;
    is_outgoing: boolean;
    edited: boolean;
    edited_ts: number;
    retracted: boolean;
    /**
     * An edited or retracted row whose earlier forms tacky kept: `message
     * revisions` lists them ("Edit history").
     */
    has_history?: boolean;
    /**
     * A received message read already that a peer's correction (XEP-0308)
     * made unread again (libtacky 1.4, its docs/corrections.md): `late`
     * (corrected long after it was sent), `changed` (rewritten) or, since
     * libtacky 1.5.0, `mention` (a room's correction that names us where
     * the message did not: the only one counted among the mentions, #287).
     * Local state beside the read point: the row is lit as a mention is,
     * the chat opens at it, and it is read again by `message mark_own_read`
     * naming it, never by a marker. Absent on every other row.
     */
    unread_again?: 'mention' | 'late' | 'changed' | (string & {});
    /**
     * A room's moderation (XEP-0425) of a retracted row: the moderator as
     * the room names them (usually room@service/nick), from the live
     * `<Retracted>` and stored on the row.
     */
    moderated_by?: string;
    /** The moderator's reason, when the room gave one. */
    retract_reason?: string;
    reply_to_ts: number;
    /** The id of the row this one answers (XEP-0461), when it is stored here. */
    reply_to_id?: string;
    /**
     * `unsealed` (libtacky 1.5.0-rc2): those of `reactors` whose reaction to
     * an encrypted message came, or ours went, in the clear, which the server
     * could have written; absent when none did.
     */
    reactions: Record<string, { reactors: string[]; mine: boolean; unsealed?: string[] }>;
    /** Absent on a retracted row, which is a tombstone with no payload. */
    content?: MessageContent;
    /**
     * XEP-0393 message styling, parsed once by tacky (`styling.tcl`): present
     * only when the shown text has a directive character and the sender did
     * not send the `<unstyled/>` hint. `views/styled.ts` draws it; a row
     * without it draws the plain body.
     */
    styled?: StyledBlock[];
    /** Not in the typed table, so a string: `sent`, `delivered`, ... */
    server_status?: string;
    remote_status?: string;
    fail_reason?: string;
    /** What tacky said about a failed send, in words for the user; absent when it said nothing. */
    error?: string;
    /** `omemo`, `mtproto` (a Telegram secret chat's row), '' for none, or `unreadable:<ns>` (an older build's rows may say `mls`; `unreadable:too-large`, {@link isTooLarge}). */
    encryption?: string;
    /**
     * A Telegram secret chat's message with a self-destruct timer: its
     * seconds (`ttl`), and once the timer runs -- it starts when the message
     * is read -- when it goes (`expires_at`, microseconds). The row is
     * removed (`message <Removed>`) then. Elsewhere, a disappearing message
     * (XEP-0466): `expires_at` alone, from when it is sent,
     * and `message <Expired>` when it is up.
     */
    ttl?: number;
    expires_at?: number;
    /**
     * True on a message sent or received quietly
     * (https://ns.another.im/silent/0, or XEP-0334's proposed `<no-notify/>`); the row
     * draws a bell-off mark by its time. Absent when it was not.
     */
    silent?: boolean;
    /**
     * OMEMO messages this device cannot read. `not_for_us`, `crypto` or
     * `unknown_sender` (a room that hides its members' real JIDs did not say
     * who sent it) on a placeholder row (one such message that came live,
     * drawn as a bubble with tacky's notice); `run` on the chat's run row for a day, whose
     * `content` is of type `unreadable` with the counts. Either is a 1:1
     * chat's `last_message` when it came live, never a room's. `matrix_key` on a Matrix placeholder waiting for
     * its room key (views/unreadable-row.ts' `aim-matrix-utd-row`), which
     * libtacky decrypts in place when the key comes. Absent on every other row.
     */
    unreadable?: string;
    /**
     * The fingerprint of the OMEMO key an incoming message was sealed with,
     * lowercase hex; "" for our own rows and anything not OMEMO. What the
     * bubble's shield looks up in the sender's trust list.
     */
    sender_fp?: string;
    /**
     * True on an OMEMO row whose sending device (the one holding
     * `sender_fp`) is one a send would not be encrypted to now: untrusted,
     * compromised, or undecided while blind trust does not decide for its
     * JID. libtacky reads it each time the row is served, so a trust
     * decision changes it; absent otherwise.
     */
    untrusted_sender?: boolean;
    /**
     * Beside `untrusted_sender`: `unlisted`, when the sender's list of
     * devices does not name the device (`unlistedSender`). It may be set
     * after the row came and go again.
     */
    untrusted_reason?: string;
    /**
     * On a row another device of the account handed over (libtacky's
     * `history`, state/history-sync.ts): that device's OMEMO device id. This
     * device did not decrypt it (`sender_fp` is empty), so the row wears
     * the handed-over mark, never this device's trust (message-row.ts
     * `#handedMark`). Absent on every other row.
     */
    transferred_from?: number;
    /**
     * The OMEMO versions of an `omemo` row, best first: `v2` (OMEMO 2) and/or
     * `legacy` (OMEMO 0.3) -- the one that decrypted a message received, the
     * ones ours went out in (both for a chat whose devices are mixed). Absent
     * or empty when not known (an older row, a send still waiting for keys).
     */
    omemo_profiles?: string[];
    /**
     * A room message of ours under OMEMO: the bare JIDs of the members it
     * was not encrypted to, none of their devices being usable, while every
     * other member got it (issue 12). Absent when it left
     * out no one.
     */
    omemo_left_out?: string[];
    jid?: string;
    /** The sender as stored: bare in a 1:1, `room/nick` in a group chat. */
    from_jid?: string;
    /**
     * XEP-0421 occupant id -- in a room that assigns one, the stable key a
     * nick change does not move. Absent elsewhere.
     */
    occupant_id?: string;
    nick?: string;
    own_id?: string;
    /** The XEP-0359 ids as stored: what a reply, or a thread (THREADS.md §2), names a row by. */
    server_id?: string;
    origin_id?: string;
    /**
     * XEP-0201: the thread this row is in, `""` (or absent) on the chat's
     * timeline, and the thread that one branched from. The clients page a
     * scope at a time (`message history … thread`), so a row's thread is
     * the window's; the field matters where an event crosses scopes.
     */
    thread?: string;
    thread_parent?: string;
    /**
     * On a row in a thread, the stamp of the message the thread was opened
     * from, when this chat holds it. Absent for a thread another client
     * started under an id of its own (Cheogram puts every reply it sends in
     * a room in one): such a row is on the timeline too, since no row there
     * opens its thread.
     */
    thread_root_ts?: number;
    /** The id of that row, beside its stamp. */
    thread_root_id?: string;
    /**
     * The XEP-0461 target, as tacky resolved it from its own row: one line of
     * the quoted body and who wrote it (`""` for a reply to ourselves). Absent
     * on a message that answers nothing -- `ChatModel` coerces them to `""`.
     */
    reply_body?: string;
    reply_author_jid?: string;
    /**
     * Set when the target is a file: `sticker`, or the
     * first attachment's `voice`, `video_note`, `image`, `video`, `audio` or
     * `file`; `reply_body` is then its caption or a file's name, never its
     * URL, and may be absent.
     */
    reply_kind?: string;
    /** What `message goto_reply` needs to find the target again. */
    reply_id?: string;
    /**
     * Set when the reply carried an XEP-0428 fallback for
     * urn:xmpp:reply:0, which tacky cut from the body: what is left is the
     * sender's own words, a leading `>` quote of theirs included. Absent on
     * rows stored before tacky said so
     * and on senders that quote unmarked, which `withoutQuote` is for.
     */
    reply_fallback?: boolean | number;
    reply_to?: string;
    /**
     * A XEP-0297 forward, as `messagestore` flattens its header: who wrote the
     * original, and when -- in **seconds**, unlike every other stamp here.
     */
    forward_author?: string;
    forward_date?: number;
    /**
     * The original author's bare JID on its own. `forward_author` is the name
     * tacky had for them (roster name, else this JID again); a view with a
     * better name for the JID may prefer its own.
     */
    forward_from?: string;
    /**
     * On a forward of ours, where its original is kept on this device: the
     * chat and the stamp, for the header to go back to. Absent on one received.
     */
    forward_chat?: string;
    forward_timestamp?: number;
    /**
     * XEP-0372 mentions (and XEP-0513's, their extra fields set), code
     * points into the body as stored; absent when there are none. Drawn as
     * chips (`state/mentions.ts`).
     */
    mentions?: Mention[];
    /**
     * libtacky's word on whether the row mentions us (occupant id, bare JID,
     * the whole room, a role we hold; never a noping mention or our own
     * echo): what tints the bubble. Absent from a backend from before it.
     */
    mentions_me?: boolean;
    /**
     * XEP-0245: the shown text begins with `/me ` (its space included), a
     * third-person action; `styled` is parsed from the words after it, the
     * body keeps the command as sent (`meRest`, `meLine`).
     */
    me?: boolean;
    /** On a chat entry's `last_message` that is an action: its line, "* <name> <rest>". */
    me_text?: string;
    /**
     * XEP-0449: the row is a sticker, its one attachment the picture and its
     * caption the sticker's name; drawn without a bubble, always (no
     * switch since 2026-12-14). Absent from a backend from before it.
     */
    sticker?: boolean;
    /** The pack a sticker came from, as the sender named it. */
    sticker_pack?: string;
    /** Where that pack is fetched from (`stickers fetch_pack`), '' when nowhere. */
    sticker_pack_uri?: string;
    /**
     * On a media row with a caption attached (XEP-0367, the
     * caption anotherim-desktop sends as a message of its own), that
     * caption's own row, hidden from the history; its text is this row's
     * `content.caption`. `message set_caption` changes or removes it.
     */
    caption_ts?: number;
    /** The id of that caption's row, what `message edit` and `retract` take. */
    caption_id?: string;
    /**
     * https://ns.another.im/spans/0: hidden links and spoilers over the
     * shown text, code points into the body as stored.
     */
    spans?: Span[];
    /**
     * XEP-0382: the whole message (words and files) is a spoiler, drawn
     * veiled until tapped, with `spoiler_hint` ('' for none) in its place;
     * previews and notifications show the hint, never the words.
     */
    spoiler?: boolean;
    spoiler_hint?: string;
    /**
     * XEP-0511: previews of the links in the body, as the
     * sender attached them -- title, site, description and a `data:`
     * thumbnail at most; nothing in one is ever fetched to show it.
     * Drawn under the words unless the setting `link_previews` is `never`
     * (views/rows/link-card.ts).
     */
    link_metadata?: LinkMetadata[];
    /**
     * XEP-0439: the actions the message offers (a bot's
     * inline keyboard behind a gateway), buttons under the bubble that
     * `message select_action` presses (an encrypted row's: its label sent
     * as a message); the button lines of the body are
     * gone already (state/quick-responses.ts).
     */
    actions?: QuickAction[];
    /**
     * XEP-0439: canned replies the message suggests (a
     * bot's reply keyboard), buttons in its bubble, pressable on the chat's
     * newest received message only.
     */
    responses?: QuickResponse[];
}

/** A hidden link (`link`, with `href`) or a spoiler over a body, code points from `begin` to `end` (exclusive). */
export type { Span, Poll, LinkMetadata, QuickAction, QuickResponse };

/**
 * One XEP-0201 thread of a chat, as `message threads` lists them: newest
 * activity first, the root's row when it is stored (`root_ts` 0 and no `root`
 * for a thread another client opened under an id of its own).
 */
export interface ThreadRow {
    thread: string;
    parent: string;
    count: number;
    first_ts: number;
    last_ts: number;
    root_ts: number;
    root?: Message;
    /** Since 1.4.0: the thread's name ('' none, and for General). */
    title?: string;
    /** Since 1.4.0: its newest message. */
    last?: Message;
    /** Since 1.4.0: its unread messages, past its own read point too. */
    unread?: number;
    /** Since 1.4.0: its messages of the last 30 days. */
    recent?: number;
}

/** The spans a styled run can carry: `*bold*`, `_italic_`, `~strike~`, `` `mono` ``. */
export type StyledStyle = 'bold' | 'italic' | 'strike' | 'mono';

/**
 * One piece of a styled line: its text, the spans over it (outermost first;
 * nested spans accumulate, a mono span's contents carry only `mono` and are
 * not parsed), and whether it is a directive character. A directive is its
 * own run with the styles of the span it opens or closes, so a client can
 * dim it; the XEP recommends it stays visible.
 */
export interface StyledRun {
    text: string;
    styles: StyledStyle[];
    marker: boolean;
}

/**
 * One block of a styled body, as `styled_block` in tacky's typed table:
 * a `plain` line of runs (`runs: []` for an empty line); a `quote` with the
 * `>` markers removed, its `blocks` parsed again (so quotes nest) and
 * `depth` 1 for the outermost; a `pre` block whose `text` is the lines
 * between the fences (the fences are not in it -- the client draws the
 * frame, which `fence` says), `lang` what followed the opening fence.
 */
export interface StyledBlock {
    kind: 'plain' | 'quote' | 'pre';
    runs?: StyledRun[];
    blocks?: StyledBlock[];
    depth?: number;
    text?: string;
    lang?: string;
    fence?: boolean;
}

/** One search mark: code points into the body (or caption) the row shows. */
export interface TextRange {
    offset: number;
    length: number;
}

/**
 * `message search` -- a page of hits, newest first, each a message row with
 * `content.matches` and (account-wide) `chat_jid`. `error` and `complete`
 * sit outside the declared schema, so they may arrive as the string "1".
 */
export interface SearchPage {
    messages: Array<Message & { chat_jid?: string }>;
    /** The store's cursor for the next page, 0 when there is none. */
    last: number;
    last_chat_jid?: string;
    complete: boolean | string;
    error?: boolean | string;
}

/**
 * The payload, as a tagged union rather than a record with everything in it.
 *
 * `messagestore` builds one of two shapes and sends only the keys that shape
 * has: a `text` content carries `body` and no `attachments`, a `media` one
 * carries `attachments` and a `caption` (which may be "" for a bare share) and
 * no `body`. Declaring them all required was how `content.attachments.map(...)`
 * came to throw on every plain text message -- each row's own render died, so
 * the day separators around them were all that reached the page. The text is
 * the text as sent: XEP-0393 directives stay in it, and the row's `styled`
 * tree is the one styled form.
 *
 * A `call` content is the third shape: a call that ended, with the keys
 * {@link CallLog} names and no body at all.
 *
 * Read the display text with {@link messageBody}, the list with
 * {@link messageAttachments} and the call with {@link messageCall} rather
 * than reaching in.
 */
export interface MessageContent {
    /**
     * `text`, `media`, `call` for a call that ended (see {@link messageCall}),
     * `unreadable` for a day's run of OMEMO messages this device could
     * not read (see {@link unreadableRun}), or `omemo_session` for libtacky's
     * notice that an OMEMO 0.3 session began with a device (see
     * {@link omemoSession}).
     */
    type:
        | 'text'
        | 'media'
        | 'call'
        | 'unreadable'
        | 'omemo_session'
        | 'location'
        | 'contact'
        | 'poll'
        | 'service'
        | 'mtproto_ttl'
        | 'mtproto_screenshot'
        | 'ephemeral_timer'
        | 'schedule_cancelled'
        | 'subscription_request'
        | 'subscription_approved'
        | 'subscription_accepted'
        | 'muc_membership'
        | 'webxdc_info'
        | 'invite'
        | 'call_invite';
    /**
     * `text`; on `location` its geo: URI, on `contact` and `poll` the
     * fallback words a client without them shows, on `service` an English
     * line.
     */
    body?: string;
    /** `location` (XEP-0080): where, WGS84 degrees, and how near in metres. */
    lat?: number;
    lon?: number;
    accuracy?: number;
    /** `location`: a description of the place. */
    text?: string;
    /** `location`: the place's name (a venue's title); `contact`: the name the sender gave; `muc_membership`: what libtacky calls the person (roster name, nick, XEP-0172 or vCard name), absent when nothing names them. */
    name?: string;
    /** `location`: the place's address on one line. */
    address?: string;
    /** `location`: a page about the place (http or https). */
    uri?: string;
    /** `location`: a live one's end, microseconds; its moves arrive as `<Edited>`. */
    live_until?: number;
    /** `location`: a live one its sender stopped. */
    live_stopped?: boolean;
    /** `location`: a live one's heading in degrees from north. */
    heading?: number;
    /** `contact`: the card's phone numbers. */
    tel?: string[];
    /** `poll`: the poll as it stands, votes folded in. */
    poll?: Poll;
    /**
     * `service`: what happened (`pin`, `ttl`, `screenshot`, `joined`, `theme`, `gift`, `photo-suggested`, `custom`, ...);
     * `muc_membership`: `joined`, `left`, `removed`, `banned` or `renamed`.
     */
    kind?: string;
    /** `muc_membership`: the person's nick in the room (the old one for `renamed`), '' when the room named only a JID; `webxdc_info`: who sent it, in a room. */
    nick?: string;
    /** `muc_membership` of kind `renamed`: the new nick. */
    new_nick?: string;
    /** `webxdc_info` (XEP-0491): the app whose update says `body`, and where in it that leads, '' for its start. */
    app_id?: string;
    href?: string;
    /**
     * `webxdc_info`: who sent the update, by `own`, by `jid` in a one-to-one chat, by `nick` and this occupant id
     * in a room (libtacky 1.5-rc7; none of the four on a row stored before, which then says nobody's name).
     */
    occupant_id?: string;
    /** `service`: who did it. */
    actor?: string;
    /** `service`: the kind's own attributes (`period`, `emoji`, `text`). */
    attrs?: Record<string, unknown>;
    /**
     * `mtproto_ttl` and `mtproto_screenshot`: `me` or `peer`;
     * `ephemeral_timer` (XEP-0466): who set it, a bare JID (ours when we
     * did, `me` read the same), or room/nick in a room.
     */
    by?: string;
    /** `subscription_request`: the line their contact request carried. */
    status?: string;
    /** `ephemeral_timer`: we changed it, from this device or another of ours; `webxdc_info`: we sent it. */
    own?: boolean;
    /** `mtproto_ttl` and `ephemeral_timer`: the timer's seconds, 0 for off (a string on the wire). */
    seconds?: number | string;
    /** `media` only. */
    caption?: string;
    /** Only on a search hit. */
    matches?: TextRange[];
    /** `media` only. */
    attachments?: Attachment[];
    /** `call` only: how it ended. */
    state?: CallLogState;
    /**
     * `call` only. The row's `is_outgoing` is false either way; this is the
     * truth. On `omemo_session`, `in` (the device's 0.3 key exchange
     * started the session); an older libtacky also wrote `out` (we
     * started it from the device's 0.3 bundle), which older rows may carry.
     */
    direction?: CallLogDirection;
    /** `omemo_session`: the bare JID the device belongs to; `contact`: the shared contact's ('' for phones only); `muc_membership`: the person's real bare JID, '' when the room hides it. */
    jid?: string;
    /** `omemo_session` only: the device id. */
    device?: number;
    /** `omemo_session` only: the session's OMEMO version, `legacy` (0.3). */
    profile?: string;
    /** `call` only: **milliseconds** connected, 0 unless `state` is `ended`. */
    duration_ms?: number;
    /** `call` only. */
    video?: boolean;
    /** `call` only: the Jingle sid. */
    sid?: string;
    /** `call`: the backend's reason text, often empty; `invite`: the inviter's line, '' for none. */
    reason?: string;
    /** `unreadable`: how many messages of the day could not be read here; `schedule_cancelled`: how many scheduled messages were cancelled. */
    count?: number;
    /** `unreadable` only: how many of `count` were not encrypted for this device. */
    not_for_us?: number;
    /** `unreadable` only: how many of `count` were keyed for this device and would not decrypt. */
    crypto?: number;
    /** `unreadable` only: how many of `count` came from senders the room did not name (it hides members' real JIDs). */
    unknown_sender?: number;
    /** `unreadable` only: the oldest and newest message counted, microseconds. */
    first_ts?: number;
    last_ts?: number;
    /** `call_invite` (XEP-0482 with XEP-0272 Muji): the call's room, what `groupcall` takes as `jid`; `invite`: the room's bare JID. */
    room?: string;
    /** `call_invite`: who invites, a bare JID; '' when the room hides it. `invite`: the inviter, as the invitation names them. */
    inviter?: string;
    /** `call_invite`: the XEP-0482 invite id. */
    id?: string;
    /** `call_invite`: whether we are in that call right now. */
    active?: boolean;
    /** `call_invite`: whether anyone is in the call, as its room last said; absent while not known. */
    live?: boolean;
    /** `call_invite`: an invite to a MUX voice channel ("come to voice", XEP-0482 with <voice channel/>), `room` the channel. */
    voice?: boolean;
}

/** The counts of a day's run of unreadable OMEMO messages. */
export interface UnreadableRun {
    count: number;
    notForUs: number;
    crypto: number;
    /** From senders a room that hides its members' real JIDs did not name. */
    unknownSender: number;
}

/** What a notice and the chat list say of a message this device cannot read. */
export function unreadableWords(): string {
    return t("Encrypted message you can't read on this device");
}

/** What a row, a notice and the chat list say of a message refused because its sender's key changed. */
export function keyChangedWords(): string {
    return t("Not shown: the sender's encryption key changed");
}

/** libtacky's own words in the place of a message over the size it reads (its msglimit.tcl). */
const TOO_LARGE_BODY = '[A message here was too large to be read.]';

/**
 * A message over the size libtacky reads (since 1.5.0-rc2, its setting
 * `message_max_kib`): who sent it and when is all there is. It counts,
 * previews and alerts as any message does, and is no encrypted one that waits.
 */
export function isTooLarge(m: Pick<Message, 'encryption'>): boolean {
    return m.encryption === 'unreadable:too-large';
}

/** libtacky's own words for a Delta Chat mail it keeps unopened. */
const MAIL_NOTICE_BODY = 'Encrypted message (Delta Chat)';

/**
 * A mail in a contact's name that was not taken for a message of theirs
 * (libtacky 1.5: neither their domain nor a key known as theirs signed it)
 * or could not be opened for good: a notice that one came. There is nothing
 * to answer, pass on or react to.
 */
export function isMailNotice(m: Pick<Message, 'encryption' | 'unreadable' | 'content'>): boolean {
    return m.encryption === 'unreadable:urn:xmpp:openpgp:0' && !m.unreadable && m.content?.body === MAIL_NOTICE_BODY;
}

/** What a row, a notice and the chat list say in the place of such a message. */
export function tooLargeWords(): string {
    return t('Message too large to show');
}

/**
 * A row that stands for a message this device could not read and that nothing
 * is made of: not the last thing said, nor kept by itself. One refused for a
 * changed key (libtacky 1.5) is none of them: it counts, previews and alerts
 * as any message does, and is drawn as a warning.
 */
export function isDark(m: Pick<Message, 'unreadable'>): boolean {
    return !!m.unreadable && m.unreadable !== 'key_changed';
}

/**
 * libtacky's placeholder body of an OMEMO message this device cannot read, in the reader's words: one
 * whose key is still to come (`sealed`: it is read in place, an <Edited>), one that cannot be read at
 * all; '' for any other row, whose body stands, and for a reason of its own (a changed key).
 */
export function placeholderWords(m: Message): string {
    const body = m.content?.body ?? '';
    const off = offWords(m, body);
    if (off) return off;
    // A warning, whatever encryption refused it: another key than the one known.
    if (m.unreadable === 'key_changed') return keyChangedWords();
    // Still to come, the key or (a mail's) the content, which libtacky does not tell apart: read in place too.
    if (m.unreadable === 'waiting' && !body.startsWith('[OMEMO] ')) return neverHere(m) ? unreadableWords() : t("This message can't be read yet.");
    // What opens it failed on it (libtacky 1.5): tried again for a day, then not.
    if (m.unreadable === 'sealed' && body.startsWith('Message not opened yet')) return t("This message can't be read yet.");
    if (m.unreadable === 'crypto' && body === 'Message could not be opened') return unreadableWords();
    if (!body.startsWith('[OMEMO] ')) return '';
    if (m.unreadable === 'sealed' || m.unreadable === 'waiting') return isMissing('omemo') ? unreadableWords() : t('Waiting for the key to this message.');
    if (m.unreadable === 'not_for_us' || (m.unreadable === 'crypto' && /^\[OMEMO\] Could not (?:decrypt message|read message payload)$/.test(body))) return unreadableWords();
    return '';
}

/** A message of an encryption that Settings has switched off, or the request for one: what it is and where the switch is; '' for any other. */
function offWords(m: Message, body: string): string {
    const sealed = m.encryption ?? '';
    if (isOff('otr')) {
        if (sealed === 'unreadable:urn:xmpp:otr:0') return t('An OTR message. OTR secret chats are off in Advanced settings.');
        // OTR's query alone on its line (`?OTRv3?`), nothing written beside it.
        if (!m.is_outgoing && !sealed && /^\s*\?OTR(?:\?|\??v\d*\?)\s*$/.test(body)) return t('Invites you to an OTR secret chat. They are off in Advanced settings.');
    }
    if (isOff('olm') && /^unreadable:https:\/\/ns\.another\.im\/(?:megolm|matrix-e2e)\/0$/.test(sealed)) return t('A Megolm message. Megolm encryption is off in Advanced settings.');
    return '';
}

/** Whether the key or the content will never come here: the build has not what opens it. */
function neverHere(m: Message): boolean {
    return isMissing('openpgp') || (m.encryption === 'chatmail' && isMissing('chatmail'));
}

/** The run a row stands for (`unreadable: run`), or null for every other row. */
export function unreadableRun(m: Message): UnreadableRun | null {
    const c = m.content;
    if (m.unreadable !== 'run' && c?.type !== 'unreadable') return null;
    const notForUs = Number(c?.not_for_us ?? 0) || 0;
    const crypto = Number(c?.crypto ?? 0) || 0;
    const unknownSender = Number(c?.unknown_sender ?? 0) || 0;
    const count = Number(c?.count ?? notForUs + crypto + unknownSender) || 0;
    return { count, notForUs, crypto, unknownSender };
}

/** An OMEMO 0.3 session that began with a device, as libtacky's notice row records it. */
export interface OmemoSession {
    /** The bare JID the device belongs to: the peer, or in a room the member. */
    jid: string;
    device: number;
    /** `out`: we started it from the device's 0.3 bundle; `in`: its key exchange did. */
    direction: 'in' | 'out';
}

/**
 * Whether a row is a notice libtacky wrote about the chat rather than a
 * message anyone sent (from_jid "", never unread, notified or the chat's
 * preview): today the one kind, `omemo_session`. Drawn as a centred line
 * of its own, and nowhere a message is -- no bubble run, no selection, no
 * menu, no arrival count, no typing ended.
 */
export function isNotice(m: NoticeLike): boolean {
    const type = m.content?.type;
    return type === 'omemo_session' || isServiceType(type) || isUnknownNotice(m);
}

/**
 * The notices a network wrote about the chat (libtacky's `service`, a
 * gateway's pin, timer, screenshot ...; and a Telegram secret chat's own
 * `mtproto_ttl` and `mtproto_screenshot`; a disappearing-messages timer
 * set, `ephemeral_timer`; a members-only room's change in who belongs,
 * `muc_membership`; a line of a chat's app, `webxdc_info`): one centred line each, in the reader's language (`views/rows/service-row.ts`).
 */
export function isService(m: NoticeLike): boolean {
    return isServiceType(m.content?.type) || isUnknownNotice(m);
}

type NoticeLike = { content?: { type?: string }; from_jid?: string; is_outgoing?: boolean };

/**
 * Whether the row came from a device its sender's list of devices does not
 * name: one signed out since, or one somebody else put there; nobody can
 * tell which. Its files are not fetched unasked.
 */
export function unlistedSender(m: Pick<Message, 'untrusted_sender' | 'untrusted_reason'>): boolean {
    return m.untrusted_sender === true && m.untrusted_reason === 'unlisted';
}

/** Every content type this app draws (`Message['content']['type']`, all of it: the check below fails the build on one left out). */
const CONTENT_TYPE_LIST = [
    'text', 'media', 'call', 'unreadable', 'omemo_session', 'location', 'contact', 'poll', 'service',
    'mtproto_ttl', 'mtproto_screenshot', 'ephemeral_timer', 'schedule_cancelled', 'subscription_request',
    'subscription_approved', 'subscription_accepted', 'muc_membership', 'webxdc_info', 'invite', 'call_invite',
] as const satisfies ReadonlyArray<NonNullable<Message['content']>['type']>;
const ALL_CONTENT_TYPES: Exclude<NonNullable<Message['content']>['type'], (typeof CONTENT_TYPE_LIST)[number]> extends never ? true : never = true;
const CONTENT_TYPES: ReadonlySet<string> = new Set<string>(ALL_CONTENT_TYPES ? CONTENT_TYPE_LIST : []);

/**
 * A notice of a kind this app does not know yet: a row nobody sent
 * (from_jid '', as libtacky serves its notices) with a content type none
 * of ours, from a libtacky ahead of the app. Drawn as a centred line with libtacky's English `body`, never
 * as a bubble with no sender (which would read as a stranger's message).
 */
export function isUnknownNotice(m: NoticeLike): boolean {
    const type = m.content?.type;
    return !!type && !CONTENT_TYPES.has(type) && m.from_jid === '' && !m.is_outgoing;
}

function isServiceType(type: string | undefined): boolean {
    return type === 'service' || type === 'mtproto_ttl' || type === 'mtproto_screenshot' || type === 'ephemeral_timer' || type === 'muc_membership' || type === 'webxdc_info' || type === 'schedule_cancelled' || isSubscriptionType(type);
}

/**
 * A contact request and its answer, rows libtacky writes into the
 * contact's chat: the request with its
 * line, our accepting it, their accepting ours. They date and preview the
 * chat, so it stays in the list once answered.
 */
export function isSubscriptionType(type: string | undefined): boolean {
    return type === 'subscription_request' || type === 'subscription_approved' || type === 'subscription_accepted';
}

/** A subscription row's line in the reader's language ('' for any other row). */
export function subscriptionLine(c: { type?: string; status?: string } | undefined): string {
    switch (c?.type) {
        case 'subscription_request': {
            const text = (c.status ?? '').trim();
            return text ? t('Subscription request: {text}', { text }) : t('Subscription request');
        }
        case 'subscription_approved':
            return t('Contact request accepted');
        case 'subscription_accepted':
            return t('Added to contacts');
        default:
            return '';
    }
}

/**
 * The rows drawn as a card of their own inside the bubble rather than as
 * words: a place, a shared contact, a poll. A `dice` row
 * that an older libtacky stored is no card: its body is its words.
 */
export function isCard(m: Message): boolean {
    const type = m.content?.type;
    return !m.retracted && (type === 'location' || type === 'contact' || type === 'poll');
}

/** The session an `omemo_session` notice tells of, or null for every other row. */
export function omemoSession(m: Message): OmemoSession | null {
    const c = m.content;
    if (!c || c.type !== 'omemo_session') return null;
    return { jid: c.jid ?? '', device: Number(c.device ?? 0) || 0, direction: c.direction === 'in' ? 'in' : 'out' };
}

/**
 * How a logged call ended.
 *
 * | `ended`        | connected, then someone hung up; the only state with a duration |
 * | `missed`       | incoming, and nobody here answered |
 * | `unanswered`   | ours, and the peer never picked up |
 * | `declined`     | incoming: we declined it (reason `other_device`: on another device of ours); outgoing: the peer did |
 * | `failed`       | media or negotiation broke |
 * | `other_device` | another device of this account took it, or ended it |
 */
export type CallLogState = 'ended' | 'missed' | 'declined' | 'unanswered' | 'failed' | 'other_device';

export type CallLogDirection = 'in' | 'out';

/**
 * A call that ended, as its history row records it.
 *
 * The backend writes a finished call into the chat like any message: a
 * `message <New>` and a row in every later `message/history` page, with
 * `content.type` of `call`. Its `body` is empty, its `timestamp` is when the
 * call ended, and its `is_outgoing` is false whichever way the call went --
 * `direction` here is the one to read. Nothing ever edits, reacts to or
 * retracts one.
 */
export interface CallLog {
    state: CallLogState;
    direction: CallLogDirection;
    /** Milliseconds connected; 0 unless `state` is `ended`. */
    duration_ms: number;
    video: boolean;
    sid: string;
    reason: string;
}

/** How a group-call invitation stands (libtacky's `call_invite` state). */
export type CallInviteState = 'pending' | 'joined' | 'declined' | 'missed' | 'elsewhere' | 'ended';

/** A group-call invitation (XEP-0482 with XEP-0272 Muji), as a `call_invite` row carries it. */
export interface CallInvite {
    room: string;
    id: string;
    inviter: string;
    video: boolean;
    state: CallInviteState;
    /** We are in that call right now. */
    active: boolean;
    /** Anyone is in the call, as its room last said: true, false, or null while the room has not answered. */
    live: boolean | null;
    /** A MUX voice channel's ("come to voice"): `room` is the channel; absent otherwise. */
    voice?: boolean;
}

/** How an invitation to a room stands (libtacky's `invite` state): `joined` while the room is bookmarked to join. */
export type RoomInviteState = 'pending' | 'joined' | 'declined';

/** An invitation to a group chat (XEP-0249 direct or XEP-0045 relayed), as an `invite` row carries it. */
export interface RoomInviteRow {
    room: string;
    inviter: string;
    reason: string;
    state: RoomInviteState;
}

/** The room invitation a row is, or null for every other kind of message (and a retracted one). */
export function roomInviteOf(m: Message): RoomInviteRow | null {
    const c = m.content;
    if (!c || c.type !== 'invite' || m.retracted || !c.room) return null;
    const state = String((c as { state?: unknown }).state ?? '');
    return {
        room: c.room,
        inviter: c.inviter ?? '',
        reason: c.reason ?? '',
        state: state === 'joined' || state === 'declined' ? state : 'pending',
    };
}

/** The group-call invitation a row is, or null for every other kind of message (and a retracted one). */
export function callInvite(m: Message): CallInvite | null {
    const c = m.content;
    if (!c || c.type !== 'call_invite' || m.retracted) return null;
    const state = String((c as { state?: unknown }).state ?? '');
    const states: readonly string[] = ['pending', 'joined', 'declined', 'missed', 'elsewhere', 'ended'];
    return {
        room: c.room ?? '',
        id: c.id ?? '',
        inviter: c.inviter ?? '',
        video: c.video === true,
        state: (states.includes(state) ? state : 'pending') as CallInviteState,
        active: c.active === true,
        live: typeof c.live === 'boolean' ? c.live : null,
        ...((c as { voice?: unknown }).voice === true ? { voice: true } : {}),
    };
}

/** The call a row logs, or null for every other kind of message. */
export function messageCall(m: Message): CallLog | null {
    const c = m.content;
    if (!c || c.type !== 'call' || m.retracted) return null;
    return {
        state: c.state ?? 'ended',
        direction: c.direction === 'out' ? 'out' : 'in',
        duration_ms: c.duration_ms ?? 0,
        video: c.video ?? false,
        sid: c.sid ?? '',
        reason: c.reason ?? '',
    };
}

/**
 * The text a bubble shows: a `text` content's body, a `media` one's caption,
 * and nothing at all for a tombstone or a call. The same rule as
 * `ChatModel::bodyOf`.
 */
export function messageBody(m: Message): string {
    if (m.retracted) return '';
    const c = m.content;
    if (!c || c.type === 'call' || c.type === 'unreadable' || c.type === 'omemo_session' || isServiceType(c.type)) return '';
    if (isTooLarge(m)) return tooLargeWords();
    if (isMailNotice(m)) return t('Not shown: this message could not be checked or opened');
    if (m.unreadable || offWords(m, c.body ?? '')) {
        const words = placeholderWords(m);
        if (words) return words;
    }
    const text = (c.type === 'media' ? c.caption : c.body) ?? '';
    // A caption that is one `aesgcm://` url is the share's stand-in, its key
    // in the fragment, never words to show: an older forward into a plain
    // chat carried the original's url beside a fresh upload.
    if (c.type === 'media' && /^aes(?:gcm|cbc):\/\/\S+$/i.test(text.trim())) return '';
    // A direct file's announcement: its words are the file row's stand-in
    // for a reader without XEP-0447, never a caption. An older libtacky
    // sealed it under OMEMO 2 with no XEP-0428 fallback, so the rows it
    // stored on a device the session did not go to keep the words.
    if (c.type === 'media' && isP2pFallback(c.attachments ?? [], text)) return '';
    return quoteLeft(m) ? withoutQuote(text) : text;
}

/**
 * Whether a row's leading quote is the replied-to message quoted again, for
 * the banner to replace (`withoutQuote`): it quotes where that message
 * begins (`reply_body`, its first line, cut short or not; `quotesStart`),
 * whether tacky cut a marked fallback before it or not -- a sender that
 * marks its quote may still put the message's start in a second time, and
 * an older one marks nothing. A quote of anything else is the sender's
 * own words and stays. With no `reply_body` to hold it against (the
 * message is not here), a row whose marked fallback tacky did not cut
 * (`reply_fallback` unset: stored before it said so, or an unmarked
 * sender) still loses its leading quote, as before.
 */
export function quoteLeft(m: Message): boolean {
    if (!isReply(m)) return false;
    const c = m.content;
    const lead = QUOTE_LEAD.exec((c?.type === 'media' ? c.caption : c?.body) ?? '');
    if (!lead) return false;
    if (m.reply_body) return quotesStart(lead[0], m.reply_body);
    return !(m.reply_fallback === true || m.reply_fallback === 1);
}

/** The `>` lines a text opens with, and one blank line after them. */
const QUOTE_LEAD = /^(?:>[^\n]*(?:\n|$))+\n?/;

/** Text with every run of white space one space, trimmed, and an ellipsis that cuts it short dropped. */
function squash(text: string): string {
    return text.replace(/\s+/g, ' ').trim().replace(/\s*(?:\u2026|\.\.\.)$/, '');
}

/**
 * Whether `lead`, a body's leading `>` lines, quotes where `target` begins:
 * one `>` level and its space off each line, white space collapsed, an
 * ellipsis at either end's cut dropped, the one the start of the other
 * (`target` may be cut short itself, a `reply_body` is a first line). A
 * quote that also quotes the target's own quote (nested `>` lines) is read
 * without those lines too. Libtacky's reply::echo_len, on the reply's
 * banner text.
 */
export function quotesStart(lead: string, target: string): boolean {
    const t = squash(target);
    if (!t) return false;
    const lines = lead.replace(/\n+$/, '').split('\n').map((l) => l.replace(/^> ?/, ''));
    for (const q of [lines, lines.filter((l) => !l.startsWith('>'))].map((ls) => squash(ls.join('\n')))) {
        if (q && (t.startsWith(q) || q.startsWith(t))) return true;
    }
    return false;
}

/** libtacky's fallback body of a direct file (message.tcl p2p_fallback_body). */
export function p2pFallbackBody(name: string): string {
    return `\u{1F4CE} ${name} (file offered directly)`;
}

/**
 * Whether `text` is the fallback body of the one direct file in
 * `attachments` that has no bytes here: the announcement's own words.
 */
export function isP2pFallback(attachments: ReadonlyArray<Attachment>, text: string): boolean {
    if (attachments.length !== 1) return false;
    const a = attachments[0]!;
    if (!(a.p2p === true || a.p2p === 1) || a.url) return false;
    return text.trim() === p2pFallbackBody(a.name ?? '');
}

/**
 * XEP-0245: the words after `/me ` when the row is an action (libtacky's
 * `me`, set when the shown text begins with `/me ` and its space), else
 * null. `shown` is the text drawn, `messageBody`'s.
 */
export function meRest(m: Pick<Message, 'me'>, shown: string): string | null {
    return m.me && shown.startsWith('/me ') ? shown.slice(4) : null;
}

/**
 * An action as one line, as libtacky's `me_text` and notify body read it:
 * "* <name> <rest>", the name standing where `/me` was. A chat entry's
 * `last_message` brings its own `me_text`, named by the author module; any
 * other row is named here, or "* <rest>" with no name to give. `own`, our
 * own name (`selfName`), names an outgoing row ahead of `me_text`: the
 * author module names our bare JID by the JID itself when we have no PEP
 * nick and no roster row of our own. A room's own row
 * is left to its nick: the caller passes no `own` there.
 */
export function meLine(m: Message, name = '', own = ''): string | null {
    const rest = meRest(m, messageBody(m));
    if (rest === null) return null;
    if (m.is_outgoing && own) return `* ${own} ${rest}`;
    if (m.me_text) return meLocalName(m.me_text, m.from_jid ?? '');
    return name ? `* ${name} ${rest}` : `* ${rest}`;
}

/**
 * libtacky's action line ("* <name> <rest>", `me_text` or a notify body)
 * with the sender's local part where it named them by their bare JID, the
 * stand-in it gives a peer with no roster name and no published nick:
 * "* alice@example.com waves" is "* alice waves", as the bubble and
 * the sender's own side draw it. Any other line is left as it is.
 */
export function meLocalName(line: string, from: string): string {
    const bare = from.split('/')[0] ?? '';
    const at = bare.indexOf('@');
    if (at <= 0) return line;
    const lead = `* ${bare} `;
    if (line.length < lead.length || line.slice(0, lead.length).toLowerCase() !== lead.toLowerCase()) return line;
    return `* ${bare.slice(0, at)} ${line.slice(lead.length)}`;
}

/** Whether a row answers another (XEP-0461): its banner shows what it quotes. */
export function isReply(m: Message): boolean {
    return m.reply_to_ts > 0 || !!m.reply_id;
}

/**
 * A reply's text without the quote at its start: the XEP-0428 fallback for
 * clients that draw no banner, which the banner already shows, in the
 * chat and in the chat list. Tacky cuts
 * it on arrival when the sender marked it; this is for rows stored before
 * it could (a legacy OMEMO reply's marker rides outside the ciphertext, and
 * an older version dropped it) and for senders that quote unmarked. Only
 * `>` lines at the very start go, with the blank line after them; a text
 * that is nothing else is left as it is.
 */
export function withoutQuote(text: string): string {
    const m = QUOTE_LEAD.exec(text);
    if (!m) return text;
    const rest = text.slice(m[0].length);
    return rest.trim() ? rest : text;
}

/**
 * A body without its XEP-0393 fence lines: a line that is ``` (with a
 * language word after it or not) opens or closes a preformatted block in
 * the bubble, and says nothing in a one-line preview ("Me: ``` ann@…" in
 * a chat-list row). The block's own lines stay; a text that
 * is nothing but fences is left as it is.
 */
export function withoutFences(text: string): string {
    if (!text.includes('```')) return text;
    const rest = text.replace(/^[ \t]*```[^\n]*(?:\n|$)/gm, '');
    return rest.trim() ? rest : text;
}

/** The same for a styled body: its leading quote blocks, and an empty line after them. */
export function withoutQuoteBlocks(blocks: StyledBlock[]): StyledBlock[] {
    let i = 0;
    while (i < blocks.length && blocks[i]!.kind === 'quote') i++;
    if (!i) return blocks;
    const b = blocks[i];
    if (b && b.kind === 'plain' && !(b.runs ?? []).some((r) => r.text.trim())) i++;
    return i < blocks.length ? blocks.slice(i) : blocks;
}

/** A message's attachments, which most messages do not have. */
export function messageAttachments(m: Message): Attachment[] {
    if (m.retracted) return [];
    return m.content?.attachments ?? [];
}

/**
 * One line for a chat-list row: who said the newest message, then what.
 *
 * Own messages are prefixed "You:", a room-mate's with their nick; a 1:1
 * peer gets none, since the row is already named after them. A tombstone
 * reads as deleted, a caption-less attachment as what it is, a logged call
 * as how it went. Whitespace collapses and anything past `limit` is cut
 * with an ellipsis. The same rule as tacky's `message_preview` and the Qt
 * client's `ChatListModel::previewOf`: the backend ships the message whole
 * (`chat_entry.last_message`) and the words are the frontend's.
 */
/**
 * The words a retracted row reads as. A disappearing message whose time ran
 * out (XEP-0466 or a Telegram secret chat's self-destruct timer) is
 * retracted too while `preserve_history` is on, its `ttl`
 * and `expires_at` left on it: it reads "Message disappeared", its history
 * viewable as a retraction's. Off, libtacky deletes it (`<Expired>`).
 * A room moderator's removal (XEP-0425) says who, by the nick the room
 * names them with, and why when there is a reason, as Gajim does.
 */
export function retractedWords(m: Pick<Message, 'ttl' | 'expires_at' | 'moderated_by' | 'retract_reason'>): string {
    if (m.ttl || m.expires_at) return t('Message disappeared');
    if (m.moderated_by) {
        const slash = m.moderated_by.indexOf('/');
        const nick = slash >= 0 ? m.moderated_by.slice(slash + 1) : m.moderated_by;
        const reason = (m.retract_reason ?? '').trim();
        return reason ? t('Removed by {nick}: {reason}', { nick, reason }) : t('Removed by {nick}', { nick });
    }
    return t('Message retracted');
}

/** A XEP-0382 spoiler's words in a preview: its hint, else "Spoiler"; never what it hides. */
export function spoilerWord(m: Pick<Message, 'spoiler_hint'>): string {
    const hint = (m.spoiler_hint ?? '').trim();
    return hint ? t('Spoiler: {hint}', { hint }) : t('Spoiler');
}

/** Whether a row is a XEP-0382 spoiler to veil (a tombstone is none). */
export function isSpoiler(m: Pick<Message, 'spoiler' | 'retracted'> | null | undefined): boolean {
    return !!m?.spoiler && !m.retracted;
}

export function messagePreview(m: Message, groupchat: boolean, limit = 60): string {
    const call = messageCall(m);
    let text: string;
    const card = m.retracted ? '' : cardPreview(m);
    // An action names its sender in its own words (XEP-0245), so no one leads it.
    const room = groupchat ? m.nick || (m.from_jid ?? '').split('/')[1] || '' : '';
    const action = m.retracted || call || m.sticker || card || isSpoiler(m) ? null : meLine(m, room);
    if (m.retracted) text = retractedWords(m);
    else if (isSpoiler(m)) text = spoilerWord(m);
    else if (action !== null) text = action;
    else if (call) text = callPreview(call);
    else if (m.sticker) text = stickerWord(m);
    else if (card) text = card;
    else {
        // The one line is the message's own words: a quote at its start
        // goes, a reply's (which messageBody cut already) or a plain
        // message's (a client's "Quote" action, no XEP-0461, whose reply
        // would otherwise show as the quote alone).
        // The bubble keeps such a quote: it is what was written.
        text = withoutFences(withoutQuote(messageBody(m)));
        if (!text && m.content?.type === 'media') text = attachmentPreview(messageAttachments(m));
    }
    text = text.replace(/\s+/g, ' ').trim();
    // A forward is marked before the cut, so the mark survives it. Words
    // rather than an arrow glyph, for the same reason the icons are SVG.
    if (text && !call && !m.retracted && (m.forward_author || m.forward_from)) text = t('Forwarded: {text}', { text });
    if ([...text].length > limit) text = [...text].slice(0, limit - 1).join('') + '\u2026';
    // A call is not said by anyone; the row's name already says who with.
    let who = '';
    if (!call && action === null) {
        if (m.is_outgoing) who = t('You');
        else if (groupchat) who = room;
    }
    return who && text ? t('{who}: {text}', { who, text }) : text;
}

/**
 * A forward whose author is not told: no address, and the word `someone`,
 * which libtacky writes where it withholds the address and has no name
 * (issue #319), and a gateway for its network's hidden author. The reader is
 * shown the app's own words for it. With an address it is a name like any.
 */
export function hiddenAuthor(m: Pick<Message, 'forward_author' | 'forward_from'>): boolean {
    return !m.forward_from && m.forward_author === 'someone';
}

/**
 * What a card row reads as in a line of words: "Location:
 * the name", "Contact: the name", "Poll: the question"; '' for every
 * other row.
 */
export function cardPreview(m: Message): string {
    const c = m.content;
    if (isSubscriptionType(c?.type)) return subscriptionLine(c);
    switch (c?.type) {
        case 'location': {
            const live = c.live_until && !c.live_stopped;
            const name = (c.name || c.address || c.text || '').trim();
            if (live) return name ? t('Live location: {name}', { name }) : t('Live location');
            return name ? t('Location: {name}', { name }) : t('Location');
        }
        case 'contact': {
            const name = (c.name || c.jid || c.tel?.[0] || '').trim();
            return name ? t('Contact: {name}', { name }) : t('Contact');
        }
        case 'poll': {
            const question = (c.poll?.question ?? '').trim();
            return question ? t('Poll: {question}', { question }) : t('Poll');
        }
        case 'call_invite':
            return c.video ? t('Video group call') : t('Group call');
        default:
            return '';
    }
}

/** One emoji, a skin tone or a ZWJ sequence included: a sticker named by it is said by it. */
const ONE_EMOJI = /^\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic}\uFE0F?)*$/u;

/** What a sticker is called where its picture is not drawn: its name when that is one emoji, else "Sticker". */
export function stickerWord(m: Message): string {
    const name = (m.content?.caption ?? m.content?.body ?? '').trim();
    return ONE_EMOJI.test(name) ? name : t('Sticker');
}

/**
 * A sticker as a reply's quote and the reply banner say it: "Sticker",
 * after its emoji when that is its name (`name`: the sticker's caption, or
 * libtacky's `reply_body` for one, which is the same).
 */
export function stickerQuote(name: string): string {
    const n = name.trim();
    return ONE_EMOJI.test(n) ? `${n} ${t('Sticker')}` : t('Sticker');
}

/** A caption-less attachment list: "Photo", the file's name, or a count. */
export function attachmentPreview(attachments: Attachment[]): string {
    if (attachments.length === 0) return '';
    if (attachments.length > 1) return tn('{n} attachment', '{n} attachments', attachments.length);
    const att = attachments[0]!;
    // A note is named for what it is, never for the file behind it: its
    // name is a timestamp the recorder made up.
    if (att.kind === 'voice') return t('Voice message');
    if (att.kind === 'video_note') return t('Video message');
    if (att.type === 'image') return t('Photo');
    return att.name || t('File');
}

/** What a caption-less file is called after its glyph: "Picture", "Video", a note's kind, a file's name. */
export function mediaWord(m: Message, kind: PreviewKind): string {
    const a = messageAttachments(m)[0];
    switch (kind) {
        case 'image':
            return t('Picture');
        case 'voice':
            return t('Voice message');
        case 'video':
            return a?.kind === 'video_note' ? t('Video message') : a?.kind === 'animation' ? t('GIF') : t('Video');
        default:
            return a?.name || t('File');
    }
}

/** What a notice names its message's file by (`notify <Notify>` `file_kind`, `file_duration`; libtacky 1.5.0), '' and 0 when it says nothing. */
export interface NoticeFile {
    /** `picture`, `video` (a video note too), `voice`, `audio` or `file`. */
    kind: string;
    ms: number;
}

/** The word for a `file_kind`, '' for none and for one this build does not know. */
export function fileKindWord(kind: string): string {
    switch (kind) {
        case 'picture':
            return t('Picture');
        case 'video':
            return t('Video');
        case 'voice':
            return t('Voice message');
        case 'audio':
            return t('Audio');
        case 'file':
            return t('File');
        default:
            return '';
    }
}

/** A voice message's or a video's word with its length after it, "Voice message, 0:12"; any other file's, or one of no stated length, as it is. */
function withLength(word: string, file: NoticeFile | undefined): string {
    if (!file || !(file.ms > 0) || (file.kind !== 'voice' && file.kind !== 'video')) return word;
    const s = Math.max(1, Math.round(file.ms / 1000));
    const pad = (n: number) => String(n).padStart(2, '0');
    const m = Math.floor(s / 60);
    return `${word}, ${m < 60 ? m : `${Math.floor(m / 60)}:${pad(m % 60)}`}:${pad(s % 60)}`;
}

/**
 * A message notice's words (`notify <Notify>`'s `body` is the body or the
 * caption, so empty for a file sent without one): the words when there are
 * any, else what the chat list says of the row -- "Picture", "Voice
 * message", a sticker's emoji or "Sticker", a file's name. `m` is the row,
 * when the page has it; without it `file`, what the event itself says of the
 * message's file (libtacky 1.5.0), whose length a voice message or a video
 * says either way. A lone `aesgcm://` link is still a file, and nothing at
 * all is "Message", never a blank line.
 */
export function noticeWords(body: string, m: Message | undefined, file?: NoticeFile): string {
    if (m && !m.retracted) {
        if (m.sticker) return stickerWord(m);
        const kind = previewKind(m);
        // An action's caption is the body tacky worded, "* <nick> <rest>".
        if (kind) return (m.me && body.startsWith('* ') ? body : (m.content?.caption ?? '')).replace(/\s+/g, ' ').trim() || (messageAttachments(m)[0]?.kind === 'animation' ? mediaWord(m, kind) : withLength(mediaWord(m, kind), file));
    }
    const text = body.trim();
    if (text === TOO_LARGE_BODY) return tooLargeWords();
    const named = fileKindWord(file?.kind ?? '');
    if (/^aes(?:gcm|cbc):\/\/\S+$/i.test(text)) return named ? withLength(named, file) : t('File');
    if (text) return body;
    if (!named) return t('Message');
    // Several files: how many, as the chat list says.
    const all = m && !m.retracted ? messageAttachments(m) : [];
    return all.length > 1 ? attachmentPreview(all) : withLength(named, file);
}

/** The media kind a glyph stands for ahead of a preview's words, `''` for words alone (`ChatListModel::previewKindOf`). */
export type PreviewKind = 'image' | 'video' | 'voice' | 'file' | '';

/** The glyph's kind for a message of one attachment; `''` for words, a tombstone, or several files. */
export function previewKind(m: Message): PreviewKind {
    const attachments = m.retracted || m.content?.type !== 'media' ? [] : messageAttachments(m);
    if (attachments.length !== 1) return '';
    const a = attachments[0]!;
    if (a.kind === 'voice') return 'voice';
    if (a.kind === 'video_note' || a.type === 'video' || (a.mime ?? '').startsWith('video/')) return 'video';
    if (a.type === 'image') return 'image';
    return 'file';
}

const IMAGE_EXT = /\.(?:jpe?g|png|gif|webp|avif|heic|heif|bmp)$/i;
const VIDEO_EXT = /\.(?:mp4|m4v|mov|webm|mkv|3gp)$/i;

/**
 * What a reply's quote shows, as the chat list does, never an encrypted
 * link: the glyph and the caption, or the glyph and
 * "Photo", "Video", a file's name. `reply_body` is the target's body as it
 * was sent, cut to 80 characters, which for a file is its URL -- for an
 * encrypted share an `aesgcm://` one with the key in its fragment, never
 * something to show. So the target row itself is asked when the page has
 * it (words stay words then, a link included), and a body that is one URL
 * is read from `reply_kind`, or a body that is one URL
 * by its extension where that is absent. A plain web link stays words:
 * only an `aesgcm://` URL or a picture's or a video's is taken for a file.
 */
export function quoteParts(body: string, target?: Message | null, replyKind = '', who = ''): { kind: PreviewKind; words: string } {
    // A spoiler (XEP-0382) is quoted by its hint, never what it hides:
    // the row's, else libtacky's `reply_body` under `reply_kind` spoiler.
    if (target ? isSpoiler(target) : replyKind === 'spoiler') {
        return { kind: '', words: spoilerWord(target ?? { spoiler_hint: body.split('\n')[0] ?? '' }) };
    }
    // An action (XEP-0245) is quoted as it is drawn, "* <who> <rest>".
    if (body.startsWith('/me ') && (target ? !!target.me && !target.retracted : !replyKind)) {
        const rest = body.slice(4).split('\n')[0] ?? '';
        return { kind: '', words: who ? `* ${who} ${rest}` : `* ${rest}` };
    }
    if (replyKind && !(target && !target.retracted)) {
        const words = body.split('\n')[0] ?? '';
        switch (replyKind) {
            case 'sticker':
                return { kind: '', words: stickerQuote(words) };
            case 'voice':
                return { kind: 'voice', words: words || t('Voice message') };
            case 'video_note':
                return { kind: 'video', words: words || t('Video message') };
            case 'image':
                return { kind: 'image', words: words || t('Photo') };
            case 'video':
                return { kind: 'video', words: words || t('Video') };
            case 'album':
                return { kind: 'image', words: words || t('Album') };
            default:
                return { kind: 'file', words: words || t('File') };
        }
    }
    if (target && !target.retracted) {
        if (target.sticker) return { kind: '', words: stickerQuote(target.content?.caption ?? target.content?.body ?? '') };
        const kind = previewKind(target);
        const card = cardPreview(target);
        if (card) return { kind: '', words: card };
        if (target.content?.type === 'media') {
            const caption = messageBody(target).replace(/\s+/g, ' ').trim();
            return { kind, words: caption || attachmentPreview(messageAttachments(target)) };
        }
        return { kind: '', words: body.split('\n')[0] ?? '' };
    }
    const line = body.trim();
    if (/\s/.test(line) || !/^(?:aesgcm|aescbc|https?):\/\//i.test(line)) return { kind: '', words: body.split('\n')[0] ?? '' };
    let path = line.replace(/[?#].*$/, '');
    try {
        path = decodeURIComponent(path);
    } catch {
        // A stray % in the name: the raw path reads well enough.
    }
    if (IMAGE_EXT.test(path)) return { kind: 'image', words: t('Photo') };
    if (VIDEO_EXT.test(path)) return { kind: 'video', words: t('Video') };
    if (!/^aes(?:gcm|cbc):/i.test(line)) return { kind: '', words: line };
    // Tacky cuts the quoted line at 80 characters, and an encrypted share's
    // URL is longer: its name is gone with its extension, so it is only
    // "an attachment".
    if (line.endsWith('\u2026')) return { kind: 'file', words: t('Attachment') };
    // An encrypted share's url names no file: 16 random
    // hex digits, which say nothing to a reader.
    const last = path.split('/').pop() ?? '';
    return { kind: 'file', words: last && !/^[0-9a-f]{16}$/.test(last) ? last : t('Attachment') };
}

/** How a logged call went, in the words `<aim-call-log-row>` uses, short. */
function callPreview(call: CallLog): string {
    const glyph = call.video ? '\u{1f4f9}' : '\u260e';
    switch (call.state) {
        case 'missed':
            return `${glyph} ${t('Missed call')}`;
        case 'unanswered':
            return `${glyph} ${t('No answer')}`;
        case 'declined':
            if (call.direction === 'in' && call.reason === 'other_device') return `${glyph} ${t('Declined on another device')}`;
            return `${glyph} ${call.direction === 'out' ? t('Call declined by contact') : t('Call declined')}`;
        case 'failed':
            return `${glyph} ${t('Call failed')}`;
        case 'other_device':
            return `${glyph} ${t('Answered on another device')}`;
        default:
            return `${glyph} ${call.direction === 'out' ? t('Outgoing call') : t('Incoming call')}`;
    }
}

export interface Attachment {
    url: string;
    path: string;
    type: string;
    name: string;
    size: number;
    mime: string;
    /**
     * A `data:` URI for the XEP-0264 thumbnail the message carried, or `''`.
     *
     * The reason SIMS is worth an envelope: this draws with no HTTP request at
     * all, so an image from outside the roster is a picture rather than a grey
     * box, and rendering a message tells the sender's chosen host nothing.
     * The backend resolves the `cid:` against the stanza's own XEP-0231
     * `<data/>` and will not fetch a remote one, so this is always inline.
     */
    thumb: string;
    /** The **thumbnail's** size, as XEP-0264 defines those attributes. */
    thumb_width: number;
    thumb_height: number;
    /**
     * `voice` or `video_note` for a recorded note, `animation` for a GIF (a
     * Telegram secret chat's: drawn playing, muted and looping), '' for any
     * other file.
     */
    kind?: string;
    /** A note's length, in milliseconds. */
    duration?: number;
    /**
     * A direct file's name came in the Jingle offer, in clear and
     * unauthenticated: the row marks it unconfirmed.
     */
    name_unauthenticated?: boolean | number;
    /** The original's size in pixels (XEP-0446), where the sender gave it: a video note's square. */
    width?: number;
    height?: number;
    /**
     * What `message media` adds to a row's attachments (MEDIA.md §4, `file
     * describe`): the file's hash, where the backend has a plaintext copy on
     * disk, whether it holds the file as ciphertext instead, and whether it
     * is on disk at all. Absent on a history row; the browser client keeps
     * its own copy of every file (`state/attachments.ts`), so it reads only
     * `downloaded` and `hash`. Thumbnails are the host's own: this page draws the XEP-0264 `thumb` the
     * message carried, else the bytes it fetched, scaled by the view.
     */
    hash?: string;
    /** The SHA-256 the share claims for the file, hex; absent where the backend does not say it. Only ever a word to look a file up by. */
    sha256?: string;
    localpath?: string;
    encrypted?: boolean | number;
    downloaded?: boolean | number;
    /**
     * JINGLE-FT.md §3.9: the file went, or is going, straight to the
     * contact's device. With a `p2p:` url the bytes are on this device (or
     * were sent from it); with no url and no transfer of this row in
     * `AppState.direct`, they are on another device of ours, and the row
     * says so instead of offering a download.
     */
    p2p?: boolean | number;
    /** The Jingle session behind a direct file, and how it ended: `received`, `declined`, `cancelled`, `failed`, `expired`, or '' in flight or for a file elsewhere. */
    p2p_sid?: string;
    p2p_state?: string;
    /** On the sender's row: the full JID the file went to. */
    p2p_to?: string;
    /**
     * A XEP-0448 share whose encrypted source cannot be
     * opened -- `cipher` (one the backend does not read) or `source` (no
     * usable key, iv or https source). Its `url` is then '' and the row
     * draws it as a file that cannot be downloaded.
     */
    unreadable?: string;
}

/**
 * The kinds of a message's `media` set (MEDIA.md §3): what a store row is
 * indexed under, and what the media browser's tabs ask for. `media` is the
 * browser's word for image-or-video and is never stored.
 */
export type MediaKind = 'image' | 'video' | 'audio' | 'file' | 'link';

/** The `kind` argument `message media` takes: a stored kind, or image ∪ video. */
export type MediaQueryKind = MediaKind | 'media';

/** `kind → count` as `message media_counts` answers it; `media` is image ∪ video. */
export type MediaCounts = Partial<Record<MediaQueryKind, number>>;

/**
 * Which of the media kinds one attachment is, by the same rule Tacky's
 * `media_kinds` files a row under (MEDIA.md §3): the media type, then the
 * note kinds a client that sends no media type marks.
 */
export function attachmentMediaKind(a: Pick<Attachment, 'type' | 'mime' | 'kind'>): Exclude<MediaKind, 'link'> {
    const mime = (a.mime ?? '').split(';')[0]!.trim().toLowerCase();
    if (a.type === 'image' || mime.startsWith('image/')) return 'image';
    if (a.kind === 'video_note' || a.type === 'video' || mime.startsWith('video/')) return 'video';
    if (a.kind === 'voice' || a.type === 'audio' || mime.startsWith('audio/')) return 'audio';
    return 'file';
}

/** An address runs to the first space or blank of any kind, as a linked one does (views/linkify.ts STOP). */
const LINK = /https?:\/\/[^\s<>"'`\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\u034F\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]+/giu;

/**
 * The `http://` and `https://` addresses in a body, in order, once each,
 * with the punctuation a sentence ends on taken off (`see https://x.y/z.`),
 * and without the message's own attachment URLs -- an OOB share repeats its
 * URL in the body, and that is a file, not a link. An encrypted share's
 * `https://` form counts as its own too.
 */
export function extractLinks(body: string, attachments: ReadonlyArray<Pick<Attachment, 'url'>> = []): string[] {
    if (!body) return [];
    const own = new Set<string>();
    for (const a of attachments) {
        own.add(a.url);
        const m = /^aes(?:gcm|cbc):\/\/([^#]*)/i.exec(a.url);
        if (m) own.add(`https://${m[1]}`);
    }
    const out: string[] = [];
    for (const hit of body.match(LINK) ?? []) {
        const url = trimLink(hit);
        if (!url || own.has(url) || out.includes(url)) continue;
        out.push(url);
    }
    return out;
}

/**
 * The punctuation a sentence hangs on a URL, taken off its end one character
 * at a time. A closing parenthesis goes only while it has no opening one to
 * match, so `(https://a/b(c))` keeps the one that is part of the address.
 */
function trimLink(hit: string): string {
    // The parentheses are counted once, and the count kept as the end comes
    // off: a body of one long run of `)` stays one pass, not one per character.
    let opens = 0;
    let closes = 0;
    for (const c of hit) {
        if (c === '(') opens++;
        else if (c === ')') closes++;
    }
    let end = hit.length;
    while (end > 0) {
        const last = hit[end - 1]!;
        if ('.,;:!?\'"»]}'.includes(last)) end--;
        else if (last === ')' && opens < closes) {
            closes--;
            end--;
        } else break;
    }
    return hit.slice(0, end);
}

/**
 * A voice note: marked as one, or -- from a client that does not mark them --
 * audio that knows its length. `MessageAttachment.qml`'s test, so both
 * clients draw the same rows as players.
 */
export function isVoiceNote(a: Pick<Attachment, 'kind' | 'mime' | 'type' | 'duration'>): boolean {
    return a.kind === 'voice' || ((a.type === 'audio' || a.mime.startsWith('audio/')) && (a.duration ?? 0) > 0);
}

/**
 * Anything a row plays with the voice-note player: a note, or any audio
 * file at all -- a song someone attached is heard in place, its length read
 * off the bytes once they are here, rather than offered as a download.
 */
export function isAudio(a: Pick<Attachment, 'kind' | 'mime' | 'type' | 'duration'>): boolean {
    return isVoiceNote(a) || a.type === 'audio' || a.mime.startsWith('audio/');
}

/**
 * Anything a row plays with a video element: a video note, or any video
 * file, which gets a poster and a play button before its bytes are fetched.
 */
export function isVideo(a: Pick<Attachment, 'kind' | 'mime' | 'type'>): boolean {
    return a.kind === 'video_note' || a.type === 'video' || a.mime.startsWith('video/');
}

/**
 * A GIF that is a clip (Telegram's silent MP4: a secret chat's, or a share
 * marked https://ns.another.im/animation/0 through the gateway): played in place at
 * once, muted and looping. A real image/gif is a picture.
 */
export function isAnimation(a: Pick<Attachment, 'kind' | 'mime' | 'type'>): boolean {
    return a.kind === 'animation' && a.type !== 'image' && isVideo(a);
}

/**
 * `message/upload_slot` -- a XEP-0363 slot, and whether to encrypt into it.
 *
 * The two answers come together on purpose. Only the backend knows a chat's
 * OMEMO mode, and a client that asked for the slot and the mode separately
 * could have the chat switched under it between the two and put the file on
 * the server in the clear.
 */
export interface UploadSlot {
    put_url: string;
    get_url: string;
    /** Flat `name, value, name, value`: the backend's `list` type is strings. */
    headers: string[];
    /** The server's advertised cap, or 0 when it advertised none. */
    max_file_size: number;
    encrypt: boolean;
    /**
     * The type the slot was asked for, which the PUT states:
     * application/octet-stream for a file encrypted for a chat
     * OMEMO seals, whose slot names a random name too, so the server
     * learns neither; the file's own type otherwise. Absent from an older
     * libtacky, whose slot was always the file's type.
     */
    content_type?: string;
}

/** A slot's headers as `fetch` and `XMLHttpRequest` want them. */
export function slotHeaders(slot: UploadSlot): Record<string, string> {
    const out: Record<string, string> = {};
    const list = slot.headers ?? [];
    for (let i = 0; i + 1 < list.length; i += 2) out[list[i] as string] = list[i + 1] as string;
    return out;
}

/**
 * What is happening to one attachment, in either direction.
 *
 * The vocabulary is taco's `file <Update>` (see `modules/file.tcl`), because
 * it is the right one and because the desktop clients draw from it: `idle` is
 * the neutral end -- held back by the autofetch policy, over its size cap, or
 * cancelled -- and reads the same to a view as a transfer that never ran,
 * which is exactly what it is.
 */
export interface Transfer {
    state: 'active' | 'done' | 'failed' | 'idle';
    loaded: number;
    /** 0 until the other end says how big it is. */
    total: number;
    /** An object URL for the bytes, once they are in hand. */
    src: string;
    /**
     * The image's natural size, when it was one and we decoded it.
     *
     * `src` is a *scaled* copy (see `protocol/thumbs.ts`), so these are the
     * only record of how big the picture really is -- and they are what lets a
     * row reserve the right box rather than reflow when the image lands.
     */
    width: number;
    height: number;
    /**
     * A video's poster, an object URL of one frame scaled for a row
     * (`protocol/thumbs.ts` videoPoster), once the bytes were decoded; ''
     * for anything else, or a video the browser would not decode.
     */
    poster?: string;
    /** Only ever set on `failed`. */
    error: string;
}

/** Whether a chat waits: it has unread messages, or its person marked it unread, here or on another device. */
export function waits(c: Pick<ChatEntry, 'unread' | 'marked_unread'>): boolean {
    return Number(c.unread) > 0 || !!c.marked_unread;
}

/** Whether `Api.chatRead` has something to read in a chat: a message to read up to, or the mark to take away. */
export function readable(c: Pick<ChatEntry, 'unread' | 'marked_unread' | 'last_message'>): boolean {
    return waits(c) && (!!c.last_message || !!c.marked_unread);
}

/** `chat_entry` -- one row of the chat list. */
export interface ChatEntry {
    jid: string;
    name?: string;
    groupchat: boolean;
    /**
     * What kind of conversation the row is: `muc` for a XEP-0045 room,
     * `secret` for an OTR v3 secret chat (state/otr.ts, libtacky module
     * `otr`), `mtproto` for a Telegram secret chat (state/mtproto.ts),
     * `chat` for anyone else. Absent from an older backend, which reads as
     * `groupchat ? 'muc' : 'chat'`.
     *
     * A secret chat is a row of its own beside the contact's `chat` row:
     * its `jid` is the peer's FULL JID (one device of theirs), `peer` the
     * contact's bare JID whose name, avatar and presence it shows, and
     * `resource` that device; it lives on this device only, with its own
     * unread count, order, pin and mute (`state/secret-chat.ts`).
     */
    kind?: 'chat' | 'muc' | 'secret' | 'mtproto';
    /**
     * A 1:1 chat whose contact is a bot: its disco identity (through its
     * caps, or a disco#info answer the backend has) is `client/bot`, on any
     * server. False for a room, a room PM, and a contact not (yet) known to
     * be a bot; absent from an older backend, which reads as false. Learnt
     * lazily and kept in the account's store; a
     * change re-emits the row, so the tags re-filter.
     */
    bot?: boolean;
    /**
     * A room (kind `muc`) that is a broadcast channel: its disco#info carries
     * the `https://ns.another.im/room/1` form with `kind` = `channel`
     * (a gateway's broadcast channel). False for every other room -- a group, a supergroup, a forum, a
     * gigagroup, a plain XMPP MUC -- and for every 1:1 chat; absent from an
     * older backend, which reads as false. Kept like `bot`.
     */
    channel?: boolean;
    /**
     * A secret chat's contact (`kind` `secret` or `mtproto`): the bare JID
     * whose name, picture and presence the row shows. A Telegram secret
     * chat's own `jid` is `<peer>+e2e-<chat id>@<gateway>` (a bare JID of its own, libtacky's mtproto/1), an OTR one's the
     * peer's full JID. Absent on other rows.
     */
    peer?: string;
    /** A `secret` row's device: the resource of its full JID. */
    resource?: string;
    /** A `secret` row's OTR session state; absent on other rows. */
    otr_state?: 'pending' | 'plaintext' | 'awaiting' | 'encrypted' | 'finished';
    /** A `secret` row's trust in the peer's fingerprint: `untrusted`, `smp` or `manual`. */
    otr_trust?: 'untrusted' | 'smp' | 'manual';
    /** A `secret` row's peer key changed and the chat holds its sends until the user has seen it. */
    otr_fingerprint_changed?: boolean;
    /** A Telegram secret chat's state (MtprotoChatState); absent on other rows. */
    mtproto_state?: 'requested' | 'offered' | 'ready' | 'ended' | 'elsewhere' | (string & {});
    /** The device of ours that owns a Telegram secret chat, a resource; absent on other rows. */
    mtproto_owner?: string;
    /**
     * On a contact's own row: their gateway relays Telegram secret chats, so
     * one can be started with them (`mtproto start`).
     */
    mtproto_capable?: boolean;
    /** A kind `mtproto` row: the user compared the key with the peer (`mtproto verify`). */
    mtproto_verified?: boolean;
    /** A contact with a device online whose caps announce OTR (https://ns.another.im/otr/0): "Start secret chat" prefers OTR. */
    otr_capable?: boolean;
    /** A contact whose message once carried OTR's v3 whitespace tag (remembered): OTR counts as announced. */
    otr_tagged?: boolean;
    /**
     * A XEP-0045 private message with one of a room's occupants: the row's
     * `jid` is `room@muc/nick`, the only chat JID with a resource, and
     * `groupchat` is false. `room` is the room's chat JID (`room@muc?join`),
     * `nick` the occupant's, `room_name` the room's bookmark name ('' for
     * none). On a room's own row `nick` is our nick there, from its bookmark.
     */
    pm?: boolean;
    room?: string;
    nick?: string;
    room_name?: string;
    /**
     * A MUX channel's room (libtacky's `mux` module, from the channel's
     * disco#info `https://ns.another.im/mux/0#channel` form): the room's
     * JID, the lobby's own on the lobby. The list groups a room's channels
     * under it by this, never by the channel's address. Absent on other rows.
     */
    mux_room?: string;
    /** A MUX channel's kind: `text` (a room row), later `voice` or `feed`. */
    mux_kind?: 'text' | 'voice' | 'feed' | (string & {});
    /**
     * The category the room's channel list puts a MUX channel under, as
     * last learnt; '' or absent for none or not known.
     * A workspace's category rules match it (state/tag-filter.ts ruleHits).
     */
    mux_category?: string;
    /**
     * A MUX room's or channel's row: how its messages go, `none`, `omemo` or
     * `megolm`, as this device holds it (libtacky 1.5); `unknown` until it
     * has said, `unsupported` in a way this app does not know (nothing is
     * written there in either). Absent for other chats.
     */
    mux_encryption?: string;
    /**
     * The page's own mark (state/mux.ts `sighted`): a channel its room shows us
     * no more. Its row counts nothing then; what it counted waits here.
     */
    mux_ended?: Pick<ChatEntry, 'unread' | 'unread_mentions' | 'unread_more' | 'marked_unread'>;
    /** Such a room, not encrypted, we encrypted in before: `ask` or `required` (state/lobby-choice.ts); absent with nothing to ask. */
    mux_lobby_choice?: string;
    /**
     * A MUX channel's `requires`: the feature vars a client must have to
     * join it (protocol/requires.ts).
     */
    requires?: string[];
    autojoin: boolean;
    last_activity: number;
    unread: number;
    unread_mentions: number;
    /**
     * `unread` is of a part: the archive may hold more that this device has
     * not fetched (libtacky 1.5.0). Drawn as "11+", and so is every total
     * with such a row in it, but for the number on the app's icon.
     */
    unread_more?: boolean;
    /**
     * How many of `unread` are messages read already that a correction made
     * unread again (Message.unread_again; libtacky 1.4). libtacky counts
     * them in `unread` already, and in `unread_mentions` those that are
     * `mention` (since 1.5.0; every one before): nothing here adds them.
     */
    unread_again?: number;
    /**
     * Since libtacky 1.4.0: a room that says it is threaded (libtacky reads
     * it from the room's own disco#info), which opens on its threads
     * (state/room-threads.ts); absent or false for every other row.
     */
    threaded?: boolean;
    /** The user marked the chat unread, here or on another device (`chatlist mark_unread`); `unread` stays the real count. Drawn as a dot (badge.ts `chatBadge`). */
    marked_unread?: boolean;
    approved: boolean;
    groups: string[];
    /**
     * Which list the chat is in: `roster` (a contact), `bookmarks` (a room),
     * or `free` -- history with someone in neither, who has no roster item to
     * rename or remove and is offered "Add to contacts" instead
     * (`ChatRowMenu.qml`). Not in the typed table, so a string.
     */
    source?: 'roster' | 'bookmarks' | 'free' | (string & {});
    /**
     * On a person's row: what `name` comes from --
     * `roster` (the user's own name for them), `pep` (the nick they
     * publish) or `carried` (the nick a stranger's own message or subscribe
     * carried, nobody vouching for it); '' or absent for a room, a PM or no
     * name. `state/stranger-name.ts` puts the address beside an unvouched one.
     */
    name_source?: 'roster' | 'pep' | 'carried' | '' | (string & {});
    /** The roster item's, carried whole: `none`, `to`, `from`, `both`. */
    subscription?: string;
    /** `subscribe` while our own request is unanswered. */
    ask?: string;
    /**
     * Rooms only: `joined`, `joining`, `idle`, `disconnected` or `error`,
     * and when it is `error`, room_reason (English) and room_error say why.
     */
    room_state?: string;
    room_reason?: string;
    /**
     * The stanza error condition a failed join came back with
     * (`registration-required`, `conflict`, ...), which
     * {@link joinFailure} words; "" or absent unless room_state is `error`.
     */
    room_error?: string;
    /**
     * The chat's newest message, whole, in the shape `message/history`
     * returns; absent when the chat has no history. What the row previews
     * from (see {@link messagePreview}) without a history call per row.
     */
    last_message?: Message;
    /**
     * NOTIFY.md §2: the chat is muted (0|1, tacky applies the expiry) and
     * until when -- "", `never` or an RFC 3339 stamp. Absent from a backend
     * from before muting.
     */
    muted?: number | boolean;
    muted_until?: string;
    /** NOTIFY.md §3: the draft other devices published, and its stamp. */
    draft?: string;
    draft_ts?: string;
    /**
     * `1` on the chat with one's own bare JID -- the self chat (STORAGE.md
     * §6.2), labelled by the client without comparing JIDs. Absent from a
     * backend from before it, so `state/self-chat.ts` keeps the comparison.
     */
    self?: number | boolean;
    /**
     * The chat's 1-based place among the chats pinned to the top of the
     * list, 0 for the rest (`chatlist pin` / `unpin`). Kept per device in
     * the account's settings, so it never arrives from another client;
     * optional only because a backend from before pins sends none.
     */
    pinned?: number;
    /**
     * The user closed the chat (`chatlist close`): the row stays -- a
     * contact is still a contact, a room's bookmark still there, the
     * history kept -- but the list of conversations leaves it out until a
     * new message, ours or theirs, or `chatlist reopen` (opening it again)
     * clears it. Kept per device, like the pins.
     */
    closed?: boolean;
    /**
     * Whether the peer can take a call right now: an online resource of a
     * 1:1 contact advertises the Jingle call features (`taco_caps`). `false`
     * for a room and a MUC PM, for a contact with nothing online, and while
     * a resource's caps are still being resolved; the entry is re-emitted as
     * `<Item>` when the value moves. A call offered regardless would ring
     * out for a minute and end unanswered, so the call buttons follow it.
     * Absent from a backend from before it, which reads as `false`.
     */
    callable?: boolean;
    /** The module that carries the chat its own way (`chatmail`: Delta Chat), absent for an ordinary chat and for one with no encrypted mail yet (libtacky 1.5.0; state/chatmail.ts `carries`). */
    carrier?: string;
    /**
     * CHATLIST.md §4: a 1:1 contact's best show (`available`, `chat`,
     * `away`, `xa`, `dnd`), `""` offline and always for a room -- the dot
     * on the row's avatar; tacky re-emits the row when it moves. And the
     * notification policy in one word, `all` | `mentions` | `none`, from
     * which a room's bell is drawn. Both absent from a backend from before.
     */
    presence?: 'available' | 'chat' | 'away' | 'xa' | 'dnd' | '' | (string & {});
    /** XEP-0319: the contact's idle time across their devices, µs; 0 or absent for none (`state/idle.ts`). */
    idle_since?: number;
    /**
     * A 1:1 contact's one status (libtacky's status module): their
     * mood's text, else the presence <status/> of the device they used
     * last that has one, the emoji and the text as one line; '' or absent
     * for none and for a room. Tacky re-emits the row when it moves.
     */
    status?: string;
    notify?: 'all' | 'mentions' | 'none' | (string & {});
    /**
     * A chat on every message (`notify` `all`) whose
     * alerts make no sound unless they mention us (`notify set -quiet`).
     */
    quiet?: boolean | number;
    /**
     * The page's own, never the backend's: `presence` (and `idle_since`)
     * is the last known one, kept while the account's session is not sure
     * of it yet -- reconnecting, or a fresh session's presence still coming
     * in (state/last-presence.ts). Drawn dimmed.
     */
    presence_stale?: boolean;
    /**
     * The page's own, never the backend's: a room the account follows by
     * MUC/Sub (subscribed: its messages come without a join,
     * state/room-follow.ts), whether or not it is joined too. A followed
     * room is listed like a joined one; one not joined takes no message
     * until it is (`roomGate`'s "Join to write").
     */
    followed?: boolean;
    /**
     * A Matrix chat -- a 1:1 or a room through a gateway that carries
     * Matrix end-to-end encryption (https://ns.another.im/matrix-e2e/0) --: whether its
     * room is encrypted and how far its members' devices are verified, in a
     * word (`verified`, `unverified`, `mixed`, `none`). Absent on every other
     * row, and from a gateway without the feature (state/matrix.ts).
     */
    matrix?: MatrixChatEntry;
    /**
     * The account the row is of. The list shows every account's chats at
     * once, so a chat is (account, JID), never the JID alone; the store
     * stamps it on every row it takes in (`chatlist get`, `<Item>`), which
     * is why it is set on every row a view sees. Optional only for a row
     * built by hand -- a test's, a synthetic one -- which `chatAcc` reads
     * as the account in front.
     */
    acc?: string;
}

/**
 * A chat's synced style, as the sync store keeps it (`chatstyle/<chat>`,
 * `chatstyle`; sync-0.md §7.2, chatstyle-0.md): what is behind the
 * conversation and the chat column's accent. `wallpaper` pattern | plain |
 * image | none; `accent` `#rrggbb`, `auto` (from the picture) or absent (the
 * app's own); `dim` and `blur` 0..1. `image` is the picture's reference on
 * the server, encrypted (state/style-picture.ts). Numbers may come as
 * strings.
 */
export interface ChatStyle {
    wallpaper?: string;
    accent?: string;
    dim?: number | string;
    blur?: number | string;
    image?: ChatStyleImage;
    /** The account's default only: the account's colour among the user's accounts (state/account-color.ts), never the chat's look. */
    color?: string;
    /** The account's default only: the account's name among the user's accounts (state/account-color.ts accountLabel). */
    label?: string;
    /** A chat only: which look it draws -- the contact's published one, the account's default, or its own (state/chat-style.ts). */
    look?: 'theirs' | 'default' | 'own' | string;
}

export interface ChatStyleImage {
    url?: string;
    type?: string;
    size?: number | string;
    width?: number | string;
    height?: number | string;
    /** `sha-256:BASE64` of the plain bytes. */
    hash?: string;
    /** Never kept: a picture of this device's (the workspace layer's) at a path. */
    path?: string;
    /** Never kept: a device's flag of the 0.9 betas' (dropped by `keptStyle`). */
    encrypted?: boolean;
}

/**
 * One chat's key across accounts, for a map or lit's `repeat`: the account
 * and the JID with a NUL between, a character neither can hold.
 */
export function chatKey(acc: string, jid: string): string {
    return `${acc}\u0000${jid}`;
}

/** Whether the user closed the chat (`chatlist close`); the backend sends a boolean or 1. */
export function isClosedChat(c: Pick<ChatEntry, 'closed'>): boolean {
    return c.closed === true || (c.closed as unknown) === 1;
}

/**
 * The account a row is of: its own `acc`, else `fallback` (the account in
 * front) for a row nobody stamped.
 */
export function chatAcc(c: Pick<ChatEntry, 'acc'>, fallback: string): string {
    return c.acc || fallback;
}

/** The room a chat JID names: `?join` is the chat list's mark for a room, not part of it. */
export function roomOf(jid: string): string {
    return jid.replace(/\?join$/, '');
}

/**
 * The rows without a 1:1 row whose address is a room the same account
 * lists (`room?join`): a room is never a person's chat. An older build
 * filed a room's traffic and our own sends to it under the room's bare
 * address; libtacky clears that chat at a run's first catch-up
 * (TidyRoomChats), and until then its row, unread count and old words would
 * pass for the room. The same array when there is none.
 */
export function withoutRoomShadows<T extends ChatEntry>(rows: T[]): T[] {
    const rooms = new Set<string>();
    for (const c of rows) if (c.groupchat && /\?join$/.test(c.jid)) rooms.add(`${c.acc ?? ''}\n${roomOf(c.jid).toLowerCase()}`);
    if (!rooms.size) return rows;
    const anyAcc = new Set([...rooms].map((k) => k.slice(k.indexOf('\n') + 1)));
    const shadow = (c: T): boolean => {
        if (c.groupchat || /[/?]/.test(c.jid) || (c.kind ?? 'chat') !== 'chat') return false;
        const bare = c.jid.toLowerCase();
        return c.acc ? rooms.has(`${c.acc}\n${bare}`) || rooms.has(`\n${bare}`) : anyAcc.has(bare);
    };
    return rows.some(shadow) ? rows.filter((c) => !shadow(c)) : rows;
}

/**
 * Whether `c` is the chat (`acc`, `jid`). A row with no account of its own
 * (see `ChatEntry.acc`) matches on its JID alone.
 */
export function sameChat(c: Pick<ChatEntry, 'acc' | 'jid'>, acc: string, jid: string): boolean {
    return c.jid === jid && (!c.acc || c.acc === acc);
}

/**
 * Whether the account lists `jid` (a bare address) as a room. libtacky names
 * a room's row `room?join`; an older or mock row may carry the bare address.
 */
export function listsRoom(chats: readonly Pick<ChatEntry, 'acc' | 'jid' | 'groupchat'>[], acc: string, jid: string): boolean {
    return chats.some((c) => !!c.groupchat && sameChat({ acc: c.acc, jid: roomOf(c.jid) }, acc, jid));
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
    /** `""` (available), `chat`, `away`, `xa`, `dnd`. */
    show?: string;
    /** Their own presence text. */
    status?: string;
    /** XEP-0421: stable across nick changes; '' unless the room vouches for occupant ids. */
    occupant_id?: string;
    caps: OccupantCaps;
    /** XEP-0317: the hats they wear, for the absent the ones they last wore (`muc people`). */
    hats?: OccupantHat[];
    /** `muc people`: the same person for every read (their bare JID, `occ:<id>` or `nick:<nick>`). */
    key?: string;
    /** `muc people`: false for someone not in the room (the absent: members, subscribers, recent senders). */
    present?: boolean;
    /** `muc people`: the other nicks of the same person here (another device), merged into this row. */
    also?: string[];
    /** `muc people`, the absent: subscribed to the room (MUC/Sub). */
    subscribed?: boolean;
    /** `muc people`, the absent: known from their messages alone. */
    sender?: boolean;
    /** `muc people`: this row is us. */
    self?: boolean;
    /** `muc people`, the absent: when this device last saw them leave, Unix seconds; absent when it never did. */
    left?: number;
    /**
     * `muc people`, the absent: what to call them -- the
     * roster's name, else their nick, else their XEP-0172 or vCard name;
     * '' for none. The app's own `memberName` puts its roster first.
     */
    name?: string;
}

/** A XEP-0317 hat: a named role a room puts on someone, shown as a badge (libtacky's `Hat`). */
export interface OccupantHat {
    uri: string;
    title: string;
    /** XEP-0392 hue angle, 0 to 360; absent when the room gives none. */
    hue?: number;
}

/**
 * What we may do to an occupant, or to an absent person of
 * `muc people`: libtacky's reading of XEP-0045's rules from our role and
 * affiliation and theirs. The affiliation verbs need their real JID; the
 * absent never get a role verb. Newer fields are missing from an older
 * backend's answer.
 */
export interface OccupantCaps {
    kick: boolean;
    ban: boolean;
    make_moderator: boolean;
    grant_voice: boolean;
    revoke_voice: boolean;
    grant_membership: boolean;
    revoke_membership: boolean;
    /** `role participant` for a moderator who is no admin or owner. */
    revoke_moderator?: boolean;
    /** `affiliation member` for an admin or owner (we own the room); grant_membership is for someone with none. */
    make_member?: boolean;
    /** `affiliation admin` (we own the room). */
    make_admin?: boolean;
    /** `affiliation owner` (we own the room). */
    make_owner?: boolean;
    /** The absent only: `mucsub unsubscribe_user`, a subscriber of a MUC/Sub room we moderate. */
    unsubscribe?: boolean;
}

/**
 * A vCard's name fields as `vcard fetch` (another JID's) and `vcard get`
 * (our own) answer them: every one empty for a vCard that is not there.
 */
export interface VCardName {
    fn: string;
    given: string;
    family: string;
    nickname: string;
    /** What else a contact's card says, where it says it (a gateway's contact): DESC, every TEL, BDAY, URL. */
    desc?: string;
    tel?: string[];
    bday?: string;
    url?: string;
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

/** `omemo_trust` -- one row of the trust list. */
export interface OmemoTrust {
    device: number;
    /** Whose device: a room's list holds every member's. */
    jid?: string;
    active: boolean;
    fingerprint?: string;
    new_fingerprint?: string;
    trust?: string;
    label?: string;
    /** When its latest message decrypted here, unix seconds (to within an hour); 0 for never. */
    last_active?: number;
    /** When this device first took note of it, unix seconds; 0 or absent when not known. */
    first_seen?: number;
    /** Trusted by the user themselves, this very key, rather than by blind trust. */
    verified?: boolean;
    /** Of the account's own devices (libtacky 1.5): that trust rests on compared codes. */
    compared?: boolean;
    /** The OMEMO versions it speaks, newest first: `v2` (OMEMO 2), `legacy` (OMEMO 0.3). */
    profiles?: string[];
    /** Our own devices: the resource it was last seen sending from; display only. */
    resource?: string;
    /** When it was seen sending from `resource`, unix seconds; 0 for never. */
    resource_seen?: number;
}

/** `audio_device` */
export interface AudioDevice {
    id?: string;
    name?: string;
    default: boolean;
}

/** One of `video enumerate_cameras`' rows; `facing` is the backend's own number. */
export interface CameraDevice {
    id?: string;
    name?: string;
    facing?: number;
}

/** `call_row` -- one live call, as `calls list` reports it after a restart. */
export interface CallRow {
    peer_ringing: boolean;
    video_local: boolean;
    video_remote: boolean;
    sid?: string;
    /** Bare, as the events report it. */
    peer?: string;
    /** `proposed|ringing|proceeded|new|connecting|active`; nothing terminal is ever listed. */
    state?: string;
    direction?: 'incoming' | 'outgoing' | string;
    /** `none`, or `omemo` once the peer's DTLS fingerprint was opened with OMEMO. */
    encryption?: string;
    /** The sealing device's trust (`undecided|trusted|...`) when `encryption` is `omemo`. */
    omemo_trust?: string;
    /**
     * The short authentication string once both DTLS fingerprints are known
     * (calls.tcl, "The SAS"): seven indices into the SAS emoji (eight with
     * `sas_committed`), and the emoji and names they stand for, in order.
     * Empty before.
     */
    sas?: number[];
    /** Since libtacky 1.3.5: the SAS is the committed eight; false, the older seven, weaker. */
    sas_committed?: boolean;
    sas_emoji?: string[];
    sas_names?: string[];
    /** Since libtacky 1.5.0, docs/modules/calls.md "Camera and screen at the same time": the two go together in this call. */
    screen_with_camera?: boolean;
    /** Our screen's own self-view while it is shared beside the camera (a frame stream). */
    screen_preview?: string;
    /** The peer's screen beside its camera: its line's mid, and its frame stream. */
    peer_screen?: string;
    peer_screen_track?: string;
    /** For one leg of a group call the call's room, '' or absent for a one-to-one call: a leg is left out of the one-to-one screens. */
    group?: string;
    /** The peer's own mute and hold (<PeerState>), as the backend last heard them. */
    peer_audio_muted?: boolean;
    peer_video_muted?: boolean;
    peer_held?: boolean;
    /** What the peer's video shows (XEP-0507): `camera`, or `screen` while it shares its screen. */
    category?: 'camera' | 'screen';
    /** When it was answered, in microseconds, as `<Active>`'s; absent from a libtacky whose `calls list` does not say. */
    since?: number;
    /** The frame streams of `<VideoTrack>` and `<VideoPreview>` (their `name`) while they are up; absent likewise. */
    video_track?: string;
    video_preview?: string;
    /** Our video is muted: turned off by us, or no camera opened. */
    video_muted?: boolean;
}

/** One emoji of a call's SAS, as the two ends read it aloud. */
export interface SasEmoji {
    emoji: string;
    name: string;
}

/**
 * One STUN/TURN server from XEP-0215, already in `RTCIceServer` shape: the
 * backend takes the credentials out of the URL because a browser refuses
 * userinfo in a TURN url. Empty strings mean none.
 */
export interface IceServer {
    urls: string;
    username: string;
    credential: string;
}

/** Which side of the pipe holds a call's peer connection (`audio engine`); the schema's enum. */
export type { MediaEngine };

/**
 * `form` / `form_field` -- an XEP-0004 data form as the backend flattens it.
 * The same shape serves registration, MUC configuration and voice requests,
 * which is why the renderer is one component (`views/data-form.ts`).
 */
export interface DataForm {
    /** Made from a service's legacy fields (XEP-0077 without a data form): libtacky answers the form by it, so it goes back with it. */
    legacy?: boolean;
    /** `form` (questions), `result` (an answer, read-only), `submit`, `cancel`; absent reads as `form`. */
    type?: string;
    title?: string;
    instructions?: string;
    fields: FormField[];
    /** A result table's columns (XEP-0004 §3.4), when the form has one. */
    reported?: ReportedField[];
    /** The table's rows: each a list of {var, values}. */
    items?: ReportedItem[][];
}

/** One column of a result table. */
export interface ReportedField {
    var: string;
    type?: string;
    label?: string;
}

/** One cell of a result table row. */
export interface ReportedItem {
    var: string;
    values: string[];
}

export interface FormField {
    /**
     * The field's name, which the answer is keyed by. `var` is what tacky's
     * `form` dict calls it and what the wire carries; `name` is the older
     * spelling this client's fixtures used. Read it through `fieldVar`.
     */
    var?: string;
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

/**
 * `service` -- one of the domain's services, as `search services` lists them
 * (XEP-0030, GATEWAYS-CONTRACT.md): every disco#info identity in
 * `identities`, with `category`/`type`/`name` the gateway identity when the
 * service has one, else the first.
 */
export interface DiscoIdentity {
    category: string;
    type: string;
    name: string;
}

/** `disco info {acc jid [node]}` */
export interface DiscoInfo {
    identities: DiscoIdentity[];
    features: string[];
}

/** `disco items {acc jid [node]}` -- one row. */
export interface DiscoItem {
    jid: string;
    name: string;
    node: string;
}

/**
 * `gateway resolve {acc address}` -- what a typed address is and where it
 * leads. `kind` is `xmpp`, `sip` or `unknown`; `jid` is what to chat with
 * once resolved; `gateway` the gateway's own JID; `label` the words to show
 * ("+372 5550 0001 by telephone"); `ok` false with `error` (`no-gateway`,
 * `lookup-unsupported`, ...) when the address leads nowhere on this server.
 * `room` is the client's own: set on a Matrix room alias translated locally
 * (`#room:server` → `#room%server@gateway`), which is joined as a MUC, not
 * chatted with; tacky's answers never carry it.
 */
export interface GatewayResolution {
    kind: string;
    jid: string;
    gateway: string;
    label: string;
    ok: boolean;
    error: string;
    room?: boolean;
}

/** A field's name, whichever key carried it. */
export function fieldVar(f: FormField): string {
    return f.var ?? f.name ?? '';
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
    /**
     * The RFC 7395 WebSocket endpoint the backend dials instead of any TCP
     * one; "" means none. In a browser it is the only way to connect, so
     * the sign-in form asks for it (README.md §6 row 16).
     */
    websocket_url?: string;
    /**
     * A TCP endpoint named by hand (schema v8), for a server whose XMPP
     * host is not its domain: the host dialled in place of the domain ("" for
     * none), its port (a number; null or absent for the default, 5222 or
     * 5223 under direct TLS) and `tls`, `starttls` or `direct`, "" meaning
     * STARTTLS. The URL above outranks them; with all of them unset the
     * backend looks the domain up (SRV) and falls back to the domain.
     */
    host?: string;
    port?: number | null;
    tls?: string;
    /**
     * The route: a SOCKS5 URL
     * every connection goes through, "" to dial directly; through Tor at
     * it (127.0.0.1:9050 when ""), or through I2P's SOCKS proxy at it
     * (127.0.0.1:4447 when ""). See state/route.ts.
     */
    proxy?: string;
    tor?: boolean;
    i2p?: boolean;
    /**
     * The sign-in protocol (libtacky 1.3.7): true for XEP-0388 SASL2 only,
     * false for RFC 6120 SASL only; absent on an older backend, read as true.
     * See state/sign-in-protocol.ts.
     */
    sasl2?: boolean;
    /** The sign-in pin: SASL2 was used before, and the weakest mechanism class taken since. */
    sasl2_used?: boolean;
    sasl_floor?: string;
}

/**
 * What `account link_device` answers: a FAST token (XEP-0484) the server
 * issued for a device that does not exist yet, bound to a user agent id made
 * for it and to `mech`; `ws` is the account's WebSocket endpoint, '' on TCP.
 * `uri` is the same six as an `xmpp:` link (`protocol/xmpp-uri.ts`,
 * `DeviceLoginUri`), which is what the QR code shows.
 */
export interface DeviceLink {
    jid: string;
    token: string;
    ua: string;
    mech: string;
    ws: string;
    /** How this account reaches its server: tor, i2p or proxy, '' for directly (libtacky 1.5). */
    way?: string;
    uri: string;
}

/**
 * The states `conn <State>` reports (connection.tcl's list). A `waiting`
 * event also carries `retry_in` (ms until the next attempt) and `attempt`.
 * `offline` is `waiting` for a host that said there is no network
 * (`conn set_online`, LIVENESS.md §9): nothing counts down, nothing is
 * counted, and the session dials when the network is back.
 */
export type { ConnState };

/**
 * `storage.status` -- a **bare string**, not an object.
 *
 * `storage.tcl`'s `status` method returns the store's state directly, and the
 * `tackywire` schema table has no entry for it, so it crosses as a JSON
 * string. Getting this wrong is quiet rather than loud: reading a `.state`
 * property off a string yields `undefined`, the gate opens, and the UI happily
 * writes into a store that is still locked.
 */
export type { StorageStatus };

/** Which file `storage export` writes: the XEP-0227 document sealed under a passphrase (`.aimbak`), or plain (`.xml`). */
export type { BackupFormat };

/**
 * What a backup file says about itself before a passphrase is asked for
 * (`storage inspect_backup`). `created` is unix seconds. `version` is 1 for a
 * 0.3.x `.aimbak` (`entries` its stores), 2 for a sealed XEP-0227 document
 * and 0 for a plain one (`entries` their accounts); `encrypted` says whether
 * a passphrase opens it and `format` names it.
 */
export interface BackupInfo {
    version: number;
    created: number;
    entries: number;
    encrypted?: boolean;
    format?: 'aimbak1' | 'pie-sealed' | 'pie' | (string & {});
}

/** A backup written or restored (`storage export` / `storage import`). */
export interface BackupSummary {
    /** The size of the file. */
    bytes: number;
    /** The account JIDs it carries. */
    accounts: string[];
    /** One per store inside: the accounts store and each account's own. */
    entries: Array<{ name?: string; size: number }>;
}

/**
 * The states that hold the UI back, as `StorageController::gating` has them.
 *
 * A pending migration gates as hard as a locked store: while one is pending,
 * tacky installs no module but `storage`, so anything else the UI asked would
 * go unanswered.
 */
export function storageGating(status: StorageStatus): boolean {
    // `call` (the split vault): accounts.db is open so a
    // call can ring and connect, but the messages are not, and the chat UI
    // stays behind the gate until the person opens them.
    return status === 'locked' || status === 'call' || status === 'pending-encrypt' || status === 'pending-decrypt';
}
