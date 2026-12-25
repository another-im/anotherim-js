import { normJid, unescapeNode } from '../protocol/jid.js';
import type { Summary } from './envelope.js';
import type { PushRecord } from './keystore.js';
import { whoIs } from './who.js';

/** What apushd sends a browser (apushd's README, "What it sends"): `{v: 2, kind, t, enc}`. */
export interface PushBody {
    v?: number;
    kind?: 'message' | 'call' | 'callend';
    t?: string;
    enc?: string;
}

/** What the page mirrored for the worker (`keystore.ts` names and mutes). */
export interface NoticeContext {
    /** The sender's roster name, when the page knew one. */
    name?: string;
    /**
     * The chat is muted (NOTIFY.md §2): shown silent, since a push must show
     * something. `pushNotice` leaves it off for a push flagged a mention in a
     * chat muted with mentions getting through (`mentionGetsThrough`).
     */
    muted?: boolean;
}

/**
 * A JID as notice keys compare it: the local part and the domain lower-cased,
 * a resource (a room PM's nick) kept as it is. mod_apush writes the account
 * and the sender nodeprepped, so a push for `Ann@Example.org` says
 * `ann@example.org`; the page, the worker and the shells (PushNotices.kt,
 * push_notice.rs) key by this form so that the push's notice and the page's
 * own for the same chat replace each other, whatever case the account was
 * typed in.
 */
export function noticeJid(jid: string): string {
    return normJid(jid);
}

/** A chat's notice key, `acc\u001fjid` with both sides as `noticeJid` writes them. A JID cannot contain a control character, so this cannot collide. */
export function noticeKey(acc: string, jid: string): string {
    return `${noticeJid(acc)}\u001f${noticeJid(jid)}`;
}

/** "1 new message", "3 new messages": what a push says came, never what it said. */
export function newMessages(count: number): string {
    const n = Number.isFinite(count) && count >= 1 ? Math.floor(count) : 1;
    return n === 1 ? '1 new message' : `${n} new messages`;
}

/** A mention's body (push_notice.rs `mentioned`): "Mentioned you", "Mentioned you · 3 new messages". */
export function mentioned(count: number): string {
    const n = Number.isFinite(count) && count >= 1 ? Math.floor(count) : 1;
    return n === 1 ? 'Mentioned you' : `Mentioned you · ${newMessages(n)}`;
}

/** A contact request's body (push_notice.rs `wants_contact`): "Wants to be your contact", with the line it carried. */
export function wantsContact(status = ''): string {
    const text = status.replace(/\s+/g, ' ').trim();
    return text ? `Wants to be your contact: ${text}` : 'Wants to be your contact';
}

/**
 * What a push's notification says. A push never carries a message's text
 * (mod_apush sends none), only who, how many and what. With a sealed summary
 * it names the sender -- by the name the page mirrored, else by the address,
 * after the name the server gives where it gives one (`who.ts`: that may be
 * the sender's own word); in a room "nick · room", the room by its bookmark's
 * name or its address's local part -- and counts: "3 new messages", or "Mentioned
 * you" for a push the summary flags a mention of this user; a call is
 * "Call from ...". Without one (a browser with no X25519, a keyless registration, a
 * server that sealed nothing) it can only say that something came, and for
 * which account. The words are English: the worker has no session and the
 * page mirrors it no language, as the desktop and Android shells' push
 * notices are English too. A muted chat's push is shown silent (but a
 * mention where mentions get through, `mentionGetsThrough`): the browser
 * promised a notice for every push (`userVisibleOnly`), so none at all would
 * become its own generic one. A message sent quietly (the summary's
 * `silent`) is shown silent too, a call never. A call over elsewhere (a
 * `callend` push: answered or declined on another device, or given up by
 * the caller) replaces the call's notice, under its tag, silently: "Answered
 * on another device" or "Missed call".
 */
export function notice(
    body: PushBody,
    rec: Pick<PushRecord, 'acc'> | undefined,
    summary: Summary | null,
    ctx: NoticeContext = {},
): { title: string; options: NotificationOptions & { renotify?: boolean; silent?: boolean } } {
    const acc = rec?.acc ?? '';
    const sender = summary?.sender ?? '';
    const ended = body.kind === 'callend' || summary?.kind === 'callend';
    const call = !ended && (body.kind === 'call' || summary?.kind === 'call');
    const who = summary && sender ? called(summary, ctx.name ?? '', call) : '';
    const title = call ? (who ? `Call from ${who}` : 'Incoming call') : who || 'another.im';
    const count = summary?.count ?? 1;
    // A push naming no sender (stock mod_cloud_notify, the public path, an
    // envelope that did not open) says only that something came: shown,
    // since the browser wants a notice for every push, but silent -- the
    // page's session alerts for what deserves it once it connects, and
    // withdraws this one then (state/notifications.ts).
    const quiet = ended || !!ctx.muted || (!call && summary?.silent === true) || (!call && !sender);
    // A contact request (mod_apush kind `subscribe`): who asks and their
    // line; opening it opens their chat, where the request is answered.
    const asks = !call && !ended && summary?.kind === 'subscribe' && !!sender;
    const text = asks
        ? wantsContact(summary?.status)
        : ended
        ? summary?.reason === 'retracted'
            ? 'Missed call'
            : 'Answered on another device'
        : call
          ? 'Open another.im to answer.'
          : sender
            ? summary?.mention
                ? mentioned(count)
                : newMessages(count)
            : 'New message';
    return {
        title,
        options: {
            body: acc && !sender ? `${text} (${acc})` : text,
            icon: './icons/icon-192.png',
            badge: './icons/badge-96.png',
            // One notice per chat, replaced as more arrive -- and replaced by the
            // page's own notice for the same chat once the session has opened the
            // message (state/notifications.ts keyFor, the same acc\u001fjid tag);
            // without a sender, one per account. A call and its end under a
            // tag of their own, so a call's end replaces the call's notice,
            // never the chat's unread messages' (`callTag`).
            tag: call || ended ? callTag(acc, sender) : noticeKey(acc, sender || '*'),
            renotify: !quiet,
            silent: quiet,
            requireInteraction: call && !ctx.muted,
            // A room's message opens the room's own chat (`room?join`), never a
            // 1:1 chat with the room's bare address (push_notice.rs notice_chat).
            data: { acc, jid: noticeChat(summary) },
        },
    };
}

/** Who a summary's `sender` is, for a title; `mirrored`: the name the page wrote for them. */
function called(s: Summary, mirrored: string, call: boolean): string {
    const { sender, name = '', claimed = '', nick } = s;
    if (nick && !call) return `${nick} · ${mirrored || name || unescapeNode(sender.split('@')[0] ?? '') || sender}`;
    // The server's word for nobody known: the address again.
    const known = name.toLowerCase() === sender.toLowerCase() ? '' : name;
    return mirrored || whoIs(known || claimed, sender, call ? 'Call from '.length : 0);
}

/** A call's push notice tag: the chat's with `\u001fcall`, never the chat's message notice's. */
export function callTag(acc: string, sender: string): string {
    return `${noticeKey(acc, sender || '*')}\u001fcall`;
}

/** The account's senderless push notices: the worker's tag and the shells' key (`acc\u001f`). */
export function senderlessKeys(acc: string): string[] {
    return [noticeKey(acc, '*'), noticeKey(acc, '')];
}

/**
 * The chat a push's notice opens: the sender, but a room's message (a
 * `nick` beside the room's bare address) as the room's own chat,
 * `room@service?join`, as libtacky and the list name it -- never a 1:1
 * chat with the room's address, which an older build may have left holding
 * the room's old words. A room's private message (`room/nick`) stays itself;
 * the notice's tag stays the bare address's (one chat). As push_notice.rs
 * `notice_chat`.
 */
export function noticeChat(summary: Summary | null): string {
    const sender = summary?.sender ?? '';
    const room = !!summary?.nick && summary.kind === 'message' && !!sender && !/[/?]/.test(sender);
    return room ? `${sender}?join` : sender;
}

/**
 * How long after a chat's push notice rang another push for that chat only
 * replaces it, silently. The server can push one message several times in a
 * burst -- an announcement from the server itself reached each of an
 * account's sessions and their carbons, and every copy was pushed: three
 * alerts for one message -- and nothing in a push says which
 * message it is, so a burst for one chat rings once. 30 s, longer than
 * anotherim-server's mod_apush push_window (20 s): its one trailing push for
 * a burst updates the notice silently instead of ringing a second time.
 */
export const REPEAT_WINDOW_MS = 30_000;

/**
 * Whether a push rings: always when the chat has no notice up (none yet, or
 * withdrawn because it was read), else only once the window since the last
 * ring (`last`, ms) has passed.
 */
export function ringsAgain(last: number | undefined, showing: boolean, now: number): boolean {
    return !(last !== undefined && showing && now >= last && now - last < REPEAT_WINDOW_MS);
}

/**
 * Whether a push in a chat whose mirrored mute holds rings anyway: the
 * summary flags it a mention of this user and the mute lets mentions
 * through (a room on mentions only). A mute outright keeps even a mention
 * quiet -- shown silent here, where the browser wants a notice for every
 * push, dropped by the shells (push_mutes.rs, PushMutes.kt).
 */
export function mentionGetsThrough(summary: Pick<Summary, 'mention'> | null, mute: { mentions?: boolean } | undefined): boolean {
    return summary?.mention === true && mute?.mentions === true;
}

/** Whether a mirrored mute row still holds (an expired one reads unmuted). */
export function mutedNow(until: string | undefined, now = Date.now()): boolean {
    if (until === undefined) return false;
    if (!until || until === 'never') return true;
    const at = Date.parse(until);
    return Number.isNaN(at) || at > now;
}
