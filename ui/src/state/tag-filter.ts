import type { TagCategoryRule, TagFilter } from '../protocol/generated/api.js';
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
 * - `unread`: the row has unread messages or is marked unread (true) or
 *   neither (false), as tags.tcl counts it (libtacky 1.2.14).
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
 * - `room_categories` (libtacky 1.3.0-rc4, tags.tcl's RuleHits): a MUX
 *   channel row (`mux_room`) of a rule's room, on its account, whose
 *   `mux_category` is one of the rule's, is shown as a chat of `chats`
 *   is; a filter with rules counts as one that names chats.
 *
 * A key this version does not know is ignored, as the backend ignores it.
 */
export function tagMatches(filter: TagFilter, row: ChatEntry, acc = row.acc ?? ''): boolean {
    const f = filter as Record<string, unknown>;
    const bare = chatKeyOf(row.jid);
    const on = (f.picked_on ?? {}) as PickedOn;
    if (words(f.skip_accounts).includes(normJid(acc))) return false;
    if (Array.isArray(f.exclude) && f.exclude.includes(bare) && pickedHere(on.exclude, bare, acc) && pickedHere(asMap(f.exclude_accounts), bare, acc)) return false;
    const accounts = f.accounts;
    if (Array.isArray(accounts) && accounts.length && !accounts.includes(normJid(acc))) return false;
    if ('unread' in f && f.unread !== undefined) {
        if (((Number(row.unread) || 0) > 0 || asBool(row.marked_unread)) !== asBool(f.unread)) return false;
    }
    if ('muted' in f && f.muted !== undefined) {
        if (isMuted(row) !== asBool(f.muted)) return false;
    }
    if (asBool(f.online) && !isOnline(row, acc)) return false;
    const listed = Array.isArray(f.chats) ? f.chats : [];
    if (listed.includes(bare) && pickedHere(on.chats, bare, acc) && pickedHere(asMap(f.chat_accounts), bare, acc)) return true;
    const rules = categoryRules(f.room_categories);
    if (rules.length && ruleHits(rules, row, acc)) return true;
    if ((listed.length || rules.length) && !SELECTORS.some((key) => hasValue(f[key]))) return false;
    // The workspace rules (libtacky 1.3.0-rc1): kinds and domains left out, then the ones taken.
    const type = chatType(row);
    const domain = domainOf(row.jid);
    if (words(f.skip_types).includes(type) || domainHits(words(f.skip_domains), domain)) return false;
    const types = words(f.types);
    if (types.length && !types.includes(type)) return false;
    const domains = words(f.domains);
    if (domains.length && !domainHits(domains, domain)) return false;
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

/** A workspace's category rules as the filter holds them, the malformed ones left out. */
export function categoryRules(v: unknown): TagCategoryRule[] {
    if (!Array.isArray(v)) return [];
    return v.filter((r): r is TagCategoryRule => !!r && typeof r === 'object' && typeof r.acc === 'string' && typeof r.room === 'string' && Array.isArray(r.categories));
}

/** tags.tcl's RuleHits: a MUX channel row of a rule's room, on its account, under one of its categories. */
export function ruleHits(rules: readonly TagCategoryRule[], row: Pick<ChatEntry, 'mux_room' | 'mux_category'>, acc: string): boolean {
    const cat = (row.mux_category ?? '').trim();
    if (!row.mux_room || !cat) return false;
    const room = normRoom(row.mux_room);
    const me = normJid(acc);
    return rules.some((r) => r.acc.toLowerCase() === me && r.room.toLowerCase() === room && r.categories.includes(cat));
}

function normRoom(jid: string): string {
    return (jid.replace(/\?join$/, '').split('/')[0] ?? '').toLowerCase();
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
const SELECTORS = ['groups', 'jid', 'kind', 'bot', 'channel', 'types', 'domains'] as const;

/** The kinds of chat a workspace takes or leaves out (tags.tcl's TYPES). */
export const CHAT_TYPES = ['people', 'groups', 'rooms', 'channels', 'bots', 'secret'] as const;
export type ChatType = (typeof CHAT_TYPES)[number];

/**
 * tags.tcl's ChatType: secret (an OTR or MTProto secret chat), rooms (a
 * MUX room's channel), channels or groups (a room or MIX channel by its
 * `channel` flag), bots or people.
 */
export function chatType(row: Pick<ChatEntry, 'kind' | 'groupchat' | 'mux_room' | 'channel' | 'bot'>): ChatType {
    const kind: string = row.kind ?? (row.groupchat ? 'muc' : 'chat');
    if (kind === 'secret' || kind === 'mtproto') return 'secret';
    if (row.mux_room) return 'rooms';
    if (kind === 'muc' || kind === 'mix') return row.channel === true ? 'channels' : 'groups';
    return row.bot === true ? 'bots' : 'people';
}

/** tags.tcl's DomainOf: a chat JID's domain, lowercased. */
export function domainOf(jid: string): string {
    const bare = jid.replace(/\?join$/, '').replace(/\/.*$/, '');
    return bare.slice(bare.lastIndexOf('@') + 1).toLowerCase();
}

/** tags.tcl's DomainHits: `domain` is one of `list`, or under a `*.` one. */
export function domainHits(list: readonly string[], domain: string): boolean {
    return list.some((d) => (d.startsWith('*.') ? domain === d.slice(2) || domain.endsWith(d.slice(1)) : domain === d));
}

/** A workspace list as the filter holds it: an array (or a string of words, as an older host may keep one). */
function words(v: unknown): string[] {
    if (Array.isArray(v)) {
        // A filter's lists are made once and never changed in place (a
        // change is a new filter): each read lowercased once, not per row.
        const seen = wordsOf.get(v);
        if (seen) return seen;
        const out = v.filter((x): x is string => typeof x === 'string' && x !== '').map((x) => x.toLowerCase());
        wordsOf.set(v, out);
        return out;
    }
    return typeof v === 'string' ? v.toLowerCase().split(/\s+/).filter(Boolean) : [];
}
const wordsOf = new WeakMap<readonly unknown[], string[]>();

function asMap(v: unknown): Record<string, string[]> | undefined {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string[]>) : undefined;
}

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
    // A list draw asks this of the same account for every row (tagMatches,
    // the workspaces): the last answer is kept.
    if (j === lastJid) return lastNorm;
    const bare = j.trim().split('/')[0] ?? '';
    lastJid = j;
    lastNorm = bare.toLowerCase();
    return lastNorm;
}
let lastJid = '';
let lastNorm = '';
