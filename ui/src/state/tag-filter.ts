import type { ChatEntry } from '../protocol/model.js';
import { isPm } from './muc-pm.js';
import { isMuted } from './mute.js';

/*
 * The workspace records are this app's JSON in the account sync store
 * (state/tags.ts, key `workspaces`): libtacky 1.3 keeps no tags of its own
 * and reads none of it. The shapes below were libtacky's TagFilter, Tag,
 * TagCategoryRule and TagMatch (docs/protocol/tags-0.md), kept here as
 * the host's own.
 */

/** One chat on an account: a workspace's pin (TagFilter.pins), the chat JID as the chat list keys it (a room with `?join`). */
export type TagMatch = { acc: string; jid: string };

/** One category rule of a workspace: the channels of a MUX room on an account listed under these headings. */
export type TagCategoryRule = { acc: string; room: string; categories: string[] };

/**
 * A workspace's rules and look, each key optional (see tagMatches for the
 * rule; docs/protocol/tags-0.md for each key's meaning). A key this
 * version does not know is kept as it came and ignored.
 */
export type TagFilter = {
    accent?: string;
    accounts?: string[];
    /** `default` for Default; `account <acc>` or `room <acc> <room>` on a record an older version made by itself. */
    auto?: string;
    bot?: boolean;
    channel?: boolean;
    chat_accounts?: Record<string, string[]>;
    chats?: string[];
    color?: string;
    description?: string;
    domains?: string[];
    exclude?: string[];
    exclude_accounts?: Record<string, string[]>;
    groups?: string[];
    jid?: string;
    kind?: string;
    muted?: boolean;
    notify?: string;
    /** Leaves out a one-to-one chat whose contact is offline (the editor's "Offline contacts"). */
    online?: boolean;
    pins?: TagMatch[];
    room_categories?: TagCategoryRule[];
    shape?: string;
    skip_accounts?: string[];
    skip_domains?: string[];
    skip_types?: string[];
    symbol?: string;
    theme?: string;
    types?: string[];
    unread?: boolean;
    wallpaper?: string;
};

/** One workspace as the app holds it: its id (`t` and 8 hex digits), its name and its rules. */
export type Tag = { id: string; name: string; filter: TagFilter };

/** The filter with its kind keys `bot` and `channel` (now in TagFilter itself). */
export type KindTagFilter = TagFilter;

/** The filter with the older host key `picked_on` (PickedOn), which an older version kept per installation. */
export type OnlineTagFilter = TagFilter & { picked_on?: PickedOn };

/**
 * Which accounts a tag's hand-picked chats were picked on: per list
 * (`chats`, `exclude`), a chat's key to the bare JIDs of the accounts it
 * was ticked in. An older version kept it per installation; state/tags.ts
 * folds it once into `chat_accounts` and `exclude_accounts`, and a record
 * that still carries it is read the same way.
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
 * This is the rule libtacky's tags.tcl `proc Matches` applied before 1.3,
 * key for key: another host of the user that reads the same synced records
 * applies the same one, so a workspace shows the same chats everywhere.
 *
 * The order (docs/protocol/tags-0.md): `exclude`,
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
 *   neither (false), as tags.tcl counts it.
 * - `kind`: `chat` or `muc`, the row's `kind` (from `groupchat` for a backend
 *   that sends none); `""` is either.
 * - `bot`: the row is a bot's 1:1 chat (true) or not (false); a row without
 *   the field is not.
 * - `channel`: the row is a broadcast channel (true) or not (false); a row
 *   without the field is not.
 * - `jid`: a glob (`*`, `?`) over the row's bare chat JID -- a room's
 *   `?join` taken off -- case-insensitively; `""` is any.
 * - `groups`: at least one of the row's roster groups is in the list; an
 *   empty list is any.
 * - `muted`: the row is muted (true) or not (false), the expiry applied.
 * - `online` (the host's own key): true leaves out a one-to-one
 *   chat whose contact is offline or never said; a room, a private message
 *   in one and the chat with ourselves (no presence) are unaffected. Held
 *   for every chat, a chosen one too, as `unread` and `muted` are; false
 *   or absent narrows nothing.
 *
 * - `picked_on` (the host's, see {@link PickedOn}): a chat in `chats` or
 *   `exclude` with an entry there counts only on the accounts it names, so
 *   Bob picked on the work account is not picked on the home one.
 * - `room_categories` (tags.tcl's RuleHits): a MUX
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
    // The workspace rules: kinds and domains left out, then the ones taken.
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

/** The id an older version gave its own workspace of auto key `key`: `t` and SHA-1(key)'s first 8 hex digits. */
export function autoId(key: string): string {
    return `t${sha1Hex(key).slice(0, 8)}`;
}

/** tags.tcl's NormAuto: `account <acc>`, `room <acc> <room>` (bare, lowercased) or `default`; '' otherwise. */
export function normAuto(raw: unknown): string {
    const w = String(raw ?? '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    if (w.length === 1 && w[0] === 'default') return 'default';
    if (w[0] === 'account' && w.length === 2) {
        const a = normJid(w[1]!);
        return a ? `account ${a}` : '';
    }
    if (w[0] === 'room' && w.length === 3) {
        const a = normJid(w[1]!);
        const r = normJid(w[2]!.replace(/\?join$/, ''));
        return a && r ? `room ${a} ${r}` : '';
    }
    return '';
}

// -- SHA-1, for the ids older versions gave their own workspaces ------------------

function sha1Hex(text: string): string {
    const msg = new TextEncoder().encode(text);
    const len = msg.length;
    const words = new Uint32Array((((len + 8) >> 6) + 1) * 16);
    for (let i = 0; i < len; i++) words[i >> 2]! |= msg[i]! << (24 - (i % 4) * 8);
    words[len >> 2]! |= 0x80 << (24 - (len % 4) * 8);
    words[words.length - 1] = len * 8;
    let h0 = 0x67452301;
    let h1 = 0xefcdab89;
    let h2 = 0x98badcfe;
    let h3 = 0x10325476;
    let h4 = 0xc3d2e1f0;
    const w = new Uint32Array(80);
    for (let i = 0; i < words.length; i += 16) {
        for (let j = 0; j < 16; j++) w[j] = words[i + j]!;
        for (let j = 16; j < 80; j++) {
            const x = w[j - 3]! ^ w[j - 8]! ^ w[j - 14]! ^ w[j - 16]!;
            w[j] = (x << 1) | (x >>> 31);
        }
        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        for (let j = 0; j < 80; j++) {
            const f = j < 20 ? (b & c) | (~b & d) : j < 40 ? b ^ c ^ d : j < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
            const k = j < 20 ? 0x5a827999 : j < 40 ? 0x6ed9eba1 : j < 60 ? 0x8f1bbcdc : 0xca62c1d6;
            const tmp = (((a << 5) | (a >>> 27)) + f + e + k + w[j]!) >>> 0;
            e = d;
            d = c;
            c = (b << 30) | (b >>> 2);
            b = a;
            a = tmp;
        }
        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
    }
    return [h0, h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
}
