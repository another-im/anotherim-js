import type { TagFilter } from '../protocol/generated/api.js';
import type { ChatEntry } from '../protocol/model.js';
import { isPm } from './muc-pm.js';
import { isMuted } from './mute.js';

/**
 * A tag's filter with the two kind keys of libtacky 1.2.0-beta5 (anotherim-js
 * #84): `bot` and `channel`, booleans like `unread`. The generated
 * `TagFilter` gains them when api.ts is next made from libtacky's schema.
 */
export type KindTagFilter = TagFilter & { bot?: boolean; channel?: boolean };

/**
 * A tag's filter with the host's own `online` key (the tag editor's "Offline
 * contacts" under Left out): libtacky keeps it verbatim across devices, as
 * it keeps any key it does not know, and the host applies it here.
 */
export type OnlineTagFilter = KindTagFilter & { online?: boolean; picked_on?: PickedOn };

/**
 * Which accounts a tag's hand-picked chats were picked on (anotherim-js
 * #108): per list (`chats`, `exclude`), a chat's key to the bare JIDs of
 * the accounts it was ticked in. The host's own key, kept per installation
 * by the tag's id (state/tags.ts, TAG_PICKED_ON) as `online` is: libtacky's
 * `chats` and `exclude` are bare chat JIDs and `tags set` refuses a key it
 * does not know. A chat with no entry was picked before 0.8.6 or on another
 * device and stays a pick on every account, as it was.
 */
export type PickedOn = { chats?: Record<string, string[]>; exclude?: Record<string, string[]> };

/*
 * Whether a chat row is shown under a tag: the rule of the backend's
 * `tags match`, applied here to the rows the page already holds rather than
 * asked per redraw. Kept apart from `tags.ts` so the mock backend can match
 * with it without pulling the store in.
 */

/**
 * Whether `row` is shown under a tag of `filter`; an empty filter matches
 * everything. The account is the row's own `acc`, or `acc` for a row nobody
 * stamped.
 *
 * This mirrors `proc Matches` in libtacky's tacky/xmpp/modules/tags.tcl key
 * for key, and must stay in step with it: a tag that shows one set of chats
 * here and another to `tags match` (or to another client) is a bug in
 * whichever side moved.
 *
 * The order (libtacky 1.1.5, docs/protocol/tags-0.md): `exclude`,
 * `accounts`, `unread` and `muted` hold for every chat, a chosen one too;
 * a chat in `chats` is then shown; any other is shown when the selectors
 * (`groups`, `jid`, `kind`, `bot`, `channel`) all hold, and -- with no
 * selector -- only when the tag chose no chats.
 *
 * - `exclude`: the row's chat, bare (a room's `?join` taken off) and
 *   lowercased, is not in the list.
 * - `chats`: the row's chat, likewise, is in the list: shown.
 * - `accounts`: the row's account, bare and lowercased, is in the list; an
 *   empty list is any account.
 * - `unread`: the row has unread messages (true) or none (false).
 * - `kind`: `chat` or `muc`, the row's `kind` (from `groupchat` for a backend
 *   that sends none); `""` is either.
 * - `bot`: the row is a bot's 1:1 chat (true) or not (false); a row without
 *   the field is not (libtacky 1.2.0-beta5).
 * - `channel`: the row is a broadcast channel (true) or not (false); a row
 *   without the field is not (libtacky 1.2.0-beta5).
 * - `jid`: a glob (`*`, `?`) over the row's bare chat JID -- a room's
 *   `?join` taken off -- case-insensitively; `""` is any.
 * - `groups`: at least one of the row's roster groups is in the list; an
 *   empty list is any.
 * - `muted`: the row is muted (true) or not (false), the expiry applied.
 * - `online` (the host's, not tags.tcl's yet): true leaves out a one-to-one
 *   chat whose contact is offline or never said; a room, a private message
 *   in one and the chat with ourselves (no presence) are unaffected. Held
 *   for every chat, a chosen one too, as `unread` and `muted` are; false
 *   or absent narrows nothing.
 *
 * - `picked_on` (the host's, see {@link PickedOn}): a chat in `chats` or
 *   `exclude` with an entry there counts only on the accounts it names, so
 *   Bob picked on the work account is not picked on the home one.
 *
 * A key this version does not know is ignored, as the backend ignores it.
 */
export function tagMatches(filter: TagFilter, row: ChatEntry, acc = row.acc ?? ''): boolean {
    const f = filter as Record<string, unknown>;
    const bare = chatKeyOf(row.jid);
    const on = (f.picked_on ?? {}) as PickedOn;
    if (Array.isArray(f.exclude) && f.exclude.includes(bare) && pickedHere(on.exclude, bare, acc)) return false;
    const accounts = f.accounts;
    if (Array.isArray(accounts) && accounts.length && !accounts.includes(normJid(acc))) return false;
    if ('unread' in f && f.unread !== undefined) {
        if ((Number(row.unread) || 0) > 0 !== asBool(f.unread)) return false;
    }
    if ('muted' in f && f.muted !== undefined) {
        if (isMuted(row) !== asBool(f.muted)) return false;
    }
    if (asBool(f.online) && !isOnline(row, acc)) return false;
    const listed = Array.isArray(f.chats) ? f.chats : [];
    if (listed.includes(bare) && pickedHere(on.chats, bare, acc)) return true;
    if (listed.length && !SELECTORS.some((key) => hasValue(f[key]))) return false;
    if (typeof f.kind === 'string' && f.kind !== '') {
        if ((row.kind ?? (row.groupchat ? 'muc' : 'chat')) !== f.kind) return false;
    }
    if (hasValue(f.bot) && (row.bot === true) !== asBool(f.bot)) return false;
    if (hasValue(f.channel) && (row.channel === true) !== asBool(f.channel)) return false;
    if (typeof f.jid === 'string' && f.jid !== '') {
        if (!globToRegExp(f.jid).test(bare)) return false;
    }
    const groups = f.groups;
    if (Array.isArray(groups) && groups.length) {
        const mine = Array.isArray(row.groups) ? row.groups : [];
        if (!groups.some((g) => mine.includes(g))) return false;
    }
    return true;
}

/** Whether `row` passes `online`: a room, a PM, the self chat, or a contact with some presence but offline. */
function isOnline(row: ChatEntry, acc: string): boolean {
    if (row.groupchat || isPm(row)) return true;
    if (row.self === 1 || row.self === true || chatKeyOf(row.jid) === normJid(acc)) return true;
    const p = row.presence ?? '';
    return p !== '' && p !== 'offline';
}

/** Whether a listed chat counts for a row of `acc`: on every account without an entry, else on the ones it names. */
function pickedHere(on: Record<string, string[]> | undefined, key: string, acc: string): boolean {
    const accs = on && Object.hasOwn(on, key) ? on[key] : undefined;
    return !Array.isArray(accs) || accs.includes(normJid(acc));
}

/** The criteria that pick chats (tags.tcl's SELECTOR_KEYS). */
const SELECTORS = ['groups', 'jid', 'kind', 'bot', 'channel'] as const;

function hasValue(v: unknown): boolean {
    if (Array.isArray(v)) return v.length > 0;
    return v !== undefined && v !== null && v !== '';
}

/**
 * A chat as `chats` and `exclude` name it: its JID with a room's `?join`
 * taken off, lowercased (tags.tcl's Matches; `tags set` keeps the lists so).
 */
export function chatKeyOf(jid: string): string {
    return jid.replace(/\?join$/, '').toLowerCase();
}

/**
 * Tcl's `string match -nocase` for the two wildcards a tag's address pattern
 * uses: `*` any run, `?` any one character; everything else stands for
 * itself. Anchored at both ends.
 */
export function globToRegExp(glob: string): RegExp {
    let src = '';
    for (const ch of glob) {
        if (ch === '*') src += '.*';
        else if (ch === '?') src += '.';
        else src += ch.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    }
    return new RegExp(`^${src}$`, 'is');
}

/** tags.tcl's AsBool: a Tcl boolean word that is true; anything else is false. */
function asBool(v: unknown): boolean {
    if (v === true || v === 1) return true;
    if (typeof v !== 'string') return false;
    return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
}

/** tags.tcl's NormJid: the bare JID, lowercased; "" for none. */
export function normJid(j: string): string {
    const bare = j.trim().split('/')[0] ?? '';
    return bare.toLowerCase();
}
