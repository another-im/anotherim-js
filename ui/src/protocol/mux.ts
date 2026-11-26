import type { ChatEntry } from './model.js';
import { roomOf } from './model.js';
import { parseXmppUri } from './xmpp-uri.js';

/*
 * MUX rooms as libtacky's `mux` module reports them (the MUX design §2-§5,
 * the component's specs mux-0, mux-perm-0, mux-policy-0): a room is a
 * place with members, hats and channels; its JID is also its first text
 * channel (the lobby), every other text channel a XEP-0045 room of its own.
 * The chat itself is the muc module's; these are the room's facts around it.
 *
 * Every field an older or partial backend may leave out is optional, so a
 * report with less still types.
 */

export const MUX_NS = 'https://ns.another.im/mux/0';
export const MUX_HAT = 'https://ns.another.im/mux/hat/';
export const HAT_EVERYONE = `${MUX_HAT}everyone`;
export const HAT_MEMBER = `${MUX_HAT}member`;
export const HAT_MODERATOR = `${MUX_HAT}moderator`;
export const HAT_ADMIN = `${MUX_HAT}admin`;
export const HAT_OWNER = `${MUX_HAT}owner`;

export type MuxJoinModel = 'open' | 'knock' | 'invite' | 'closed';
export const JOIN_MODELS: readonly MuxJoinModel[] = ['open', 'knock', 'invite', 'closed'];
/** A room's initial channels; `meeting` (the lobby and a voice channel, open to guests, its link made with it) only from Invite a guest. */
export type MuxTemplate = 'private-group' | 'team' | 'community' | 'meeting';
export const TEMPLATES: readonly MuxTemplate[] = ['private-group', 'team', 'community'];
export type MuxKind = 'text' | 'voice' | 'feed';
export type MuxLevel = 'all' | 'mentions' | 'none';

/** A room whose rules subscribe members by hat and category says this in its disco#info (mux-0 §8.2). */
export const MUX_DEFAULT_SUBSCRIPTIONS = `${MUX_NS}#default-subscriptions`;

/**
 * One of our subscriptions in a room (mux-0 §8, §8.2): the channel's level,
 * whether it is our own choice (`explicit`) or the room's (`default`; ''
 * from a service before default subscriptions), and for a rule's default
 * the rule's hat.
 */
export interface MuxSubscription {
    channel: string;
    level: MuxLevel | 'presence' | (string & {});
    origin?: 'explicit' | 'default' | '';
    hat?: string;
}

/** One rule of a room's default subscriptions: the members wearing `hat`, in the channels of `category` ('' all), at `level`. */
export interface MuxDefaultRule {
    hat: string;
    category?: string;
    level: MuxLevel;
}

/** A room's rules in their order, with the list's version (d-N). */
export interface MuxDefaultRules {
    version: string;
    rules: MuxDefaultRule[];
}

/** The rule list RULES with RULE put in place of one for its hat and category, or added at the end. */
export function withRule(rules: readonly MuxDefaultRule[], rule: MuxDefaultRule): MuxDefaultRule[] {
    const key = (r: MuxDefaultRule) => `${r.hat}\n${r.category ?? ''}`;
    const i = rules.findIndex((r) => key(r) === key(rule));
    if (i < 0) return [...rules, rule];
    return rules.map((r, j) => (j === i ? rule : r));
}

/** The level a subscription shows as: presence is all of the messages. */
export function shownLevel(level: string | undefined): MuxLevel {
    return level === 'all' || level === 'presence' ? 'all' : level === 'mentions' ? 'mentions' : 'none';
}

/** A MUX service of the account's server (`mux services`). */
export interface MuxService {
    jid: string;
    name?: string;
    /** This account may create rooms there (the service's #create feature for it). */
    may_create?: boolean;
    /** The service's policy form (mux-policy-0), the fields the page reads. */
    policy?: {
        slug_max_length?: number;
        rules_url?: string;
        invite_max_lifetime?: number;
        invite_max_uses?: number;
        /** How the service finds anonymous logins of its server (mux-policy-0); '' when the operator says there are none, so no guest signs in there. */
        anonymous_users?: string;
        /** The web app whose guest page takes the service's guests (mux -web, since libtacky 1.3.0-rc1); '' when it names none. */
        web?: string;
    };
}

/** A public room as the service lists it (`mux rooms`). */
export interface MuxListing {
    jid: string;
    name?: string;
    description?: string;
    members?: number;
    online?: number;
    join_model?: MuxJoinModel | (string & {});
}

/** A room's disco#info, its `#room` form read (`mux room`). */
export interface MuxRoom {
    jid: string;
    name?: string;
    description?: string;
    join_model?: MuxJoinModel | (string & {});
    public?: boolean;
    members?: number;
    online?: number;
    mls?: boolean;
    /** Who may make invite links: admins, moderators, members, or hats:URI. */
    invite_create?: string;
    /** How many channels it has. */
    channels?: number;
    features?: string[];
    /** The JID is a room (its lobby), not one of its other channels. */
    is_room?: boolean;
    /** It takes XEP-0488 tokens in a join link. */
    token_invite?: boolean;
    /** Guests may join it (its #room form's `guests`, mux-0 §8.1). */
    guests?: boolean;
    /** A room's JID only, from our <permissions/> there: whether we are a member; absent from a service that does not say. */
    member?: boolean;
    /** Our affiliation there (owner, admin, member; '' for none or untold). */
    affiliation?: string;
    /** The hats we wear there. */
    hats?: Array<{ uri: string; title: string; hue?: number }>;
}

/** What the page knows of a room: its facts, and our standing there (from our permissions and joins). */
export interface MuxRoomState extends MuxRoom {
    /** We hold everything there (an owner's, or a hat's `administrator`). */
    owner?: boolean;
    /** Our join was filed and waits for a moderator (a knock room). */
    knocked?: boolean;
}

/** A channel of a room (`mux channels`, the space node's items). */
export interface MuxChannel {
    jid: string;
    name?: string;
    kind?: MuxKind | (string & {});
    position?: number;
    category?: string;
    privacy?: 'inherit' | 'hats' | 'explicit' | (string & {});
    /** The feature vars a client must have to join it (an MLS channel's holds https://ns.another.im/mls/1). */
    requires?: string[];
    autojoin?: boolean;
}

/** One's own permissions in a room or a channel (`<permissions/>`, mux-perm-0 §6). */
export interface MuxPermissions {
    version?: string;
    allow: string[];
    /** While timed out: when it ends (µs since the epoch); 0 or absent otherwise. */
    until?: number;
}

/** The answer to `mux join`. */
export interface MuxJoined {
    room?: string;
    nick?: string;
    occupant_id?: string;
    permissions?: MuxPermissions;
    subscriptions?: MuxSubscription[];
}

/** What `mux create` and `create_channel` answer: the room and the channels made. */
export interface MuxCreated {
    room: string;
    channels: MuxChannel[];
    /** A meeting's link, made with it (token, uri, expire; no id). */
    invite?: MuxInvite;
}

/** One overwrite of a channel (mux-perm-0 §6): a hat's or a member's. */
export interface MuxOverwrite {
    hat?: string;
    jid?: string;
    allow?: string[];
    deny?: string[];
    until?: number;
}

export interface MuxOverwrites {
    version?: string;
    overwrites: MuxOverwrite[];
}

/** An invite link made (`mux invite`) or listed (`mux invites`, no token). */
export interface MuxInvite {
    id?: string;
    token?: string;
    uri?: string;
    /** The https page mux 0.1 still sends; never shown or shared: invite links are `xmpp:` only (2026-11-23). */
    landing_url?: string;
    /** When it expires, µs since the epoch. */
    expire?: number;
    /** Its lifetime in seconds. */
    delay?: number;
    /** How many times it was used. */
    uses?: number;
    /** Its `counter`: the uses granted on a link just made, the uses left in a listing; 0 also when unbounded. */
    counter?: number;
    /** The uses it has left, 0 once used up; absent when it has no count (libtacky 1.3.0-rc1). */
    uses_left?: number;
    /** Revoked (a listing keeps it, marked). */
    revoked?: boolean;
    label?: string;
    grant?: 'member' | 'admin' | (string & {});
    scope?: string;
    creator?: string;
}

/** The invite card (`mux preview`): what a link opens, before joining. */
export interface MuxPreview {
    name?: string;
    description?: string;
    avatar?: string;
    members?: number;
    online?: number;
    inviter?: string;
    scope?: string;
    /** When the link expires, µs since the epoch. */
    expire?: number;
    /** The room lets guests in. */
    guests?: boolean;
}

/** The longest slug a service takes when its policy does not say (mux-0 §5.1 `slug-max-length`). */
export const SLUG_MAX = 32;

/** Cyrillic letters in Latin (Russian, Ukrainian and Belarusian, passport style), for a slug made from a name. */
const CYRILLIC: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', ё: 'e', є: 'ye', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'yi', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ў: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch',
    ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** `s` in lower case with its Cyrillic letters in Latin, everything else as it was. */
export function transliterate(s: string): string {
    return [...s.toLowerCase()].map((ch) => CYRILLIC[ch] ?? ch).join('');
}

/**
 * A slug from a room's or a channel's name (`[a-z0-9_-]{1,max}`, mux-0
 * §3): lower case, Cyrillic in Latin, accents off, every run of anything
 * else one `-`, trimmed to `max`; '' when nothing is left.
 */
export function slugOf(name: string, max = SLUG_MAX): string {
    // Cyrillic first: NFKD would take й and ё apart.
    return transliterate(name)
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, max)
        .replace(/-+$/, '');
}

/** Whether `s` is a slug a service takes: 1 to `max` of a-z, 0-9, `_` and `-`, no dot. */
export function isSlug(s: string, max = SLUG_MAX): boolean {
    return s.length >= 1 && s.length <= max && /^[a-z0-9_-]+$/.test(s);
}

/**
 * What a create's refusal says of the address asked for: `taken` (the
 * service's `conflict`: taken, or used before), `malformed`
 * (`jid-malformed`), else ''. libtacky hands the page words, not the
 * condition -- the service's own text, else its sentence per condition --
 * so both are read here.
 */
export function addressRefusal(words: string): 'taken' | 'malformed' | '' {
    const w = words.toLowerCase();
    if (/\bconflict\b|\btaken\b|used before/.test(w)) return 'taken';
    if (/jid-malformed|not a slug|not a valid address|not an address|address is (?:letters|1 to)/.test(w)) return 'malformed';
    return '';
}

/** Whether a chat row is a MUX channel (the lobby included). */
export function isMux(c: Pick<ChatEntry, 'mux_room'>): boolean {
    return !!c.mux_room;
}

/** Whether a row is a room's lobby: the channel whose JID is the room's. */
export function isLobby(c: Pick<ChatEntry, 'jid' | 'mux_room'>): boolean {
    return !!c.mux_room && roomOf(c.jid).toLowerCase() === roomOf(c.mux_room).toLowerCase();
}

/*
 * The channel presets of the room view (the brief's "who may view / send"):
 * four shapes of overwrites over the built-in hats, never a grid of
 * permissions. `hats` gates the channel on one hat of the room's.
 */
export type MuxPreset = 'open' | 'announcements' | 'hats' | 'private';
export const PRESETS: readonly MuxPreset[] = ['open', 'announcements', 'hats', 'private'];

/** The overwrites a preset stands for. */
export function presetOverwrites(preset: MuxPreset, hat = ''): MuxOverwrite[] {
    switch (preset) {
        case 'open':
            return [];
        case 'announcements':
            // Everyone reads; the moderators (admins and owners wear the hat too) write.
            return [
                { hat: HAT_EVERYONE, deny: ['send'] },
                { hat: HAT_MODERATOR, allow: ['send'] },
            ];
        case 'hats':
            return hat
                ? [
                      { hat: HAT_EVERYONE, deny: ['view'] },
                      { hat, allow: ['view', 'send'] },
                  ]
                : [];
        case 'private':
            // Seen by the admins alone (owners hold everything anyway).
            return [
                { hat: HAT_EVERYONE, deny: ['view'] },
                { hat: HAT_ADMIN, allow: ['view', 'send'] },
            ];
    }
}

function same(a: string[] | undefined, b: string[] | undefined): boolean {
    const x = [...(a ?? [])].sort().join(' ');
    const y = [...(b ?? [])].sort().join(' ');
    return x === y;
}

function sameEntries(have: MuxOverwrite[], want: MuxOverwrite[]): boolean {
    const live = have.filter((o) => (o.allow?.length || o.deny?.length) && !o.until);
    if (live.length !== want.length) return false;
    return want.every((w) => live.some((o) => o.hat === w.hat && !o.jid && same(o.allow, w.allow) && same(o.deny, w.deny)));
}

/**
 * Which preset a channel's overwrites are, with the hat of a hat-gated one;
 * `custom` for anything else (set by another client, or a member's own).
 */
export function presetOf(list: MuxOverwrite[]): { preset: MuxPreset | 'custom'; hat?: string } {
    for (const p of ['open', 'announcements', 'private'] as const) if (sameEntries(list, presetOverwrites(p))) return { preset: p };
    const hat = list.find((o) => o.hat && o.hat !== HAT_EVERYONE && same(o.allow, ['view', 'send']))?.hat;
    if (hat && sameEntries(list, presetOverwrites('hats', hat))) return { preset: 'hats', hat };
    return { preset: 'custom' };
}

/**
 * The entries one set sends to go from `have` to the preset's: the preset's
 * own, and an empty one (removed) for every hat entry it no longer names.
 * A member's own entry and any timed one (a timeout, `until`) are never
 * the presets' to clear: they are left as they are.
 */
export function presetChange(have: MuxOverwrite[], preset: MuxPreset, hat = ''): MuxOverwrite[] {
    const want = presetOverwrites(preset, hat);
    const keep = new Set(want.map((o) => o.hat));
    const gone = have.filter((o) => !!o.hat && !o.until && !keep.has(o.hat)).map((o) => ({ hat: o.hat!, allow: [], deny: [] }));
    return [...want.map((w) => ({ ...w, allow: w.allow ?? [], deny: w.deny ?? [] })), ...gone];
}

/** A channel's place in its room's list: by category's first place, then position, then name. */
export function channelOrder(channels: readonly MuxChannel[]): MuxChannel[] {
    const catAt = new Map<string, number>();
    for (const c of [...channels].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
        const k = c.category ?? '';
        if (!catAt.has(k)) catAt.set(k, c.position ?? 0);
    }
    return [...channels].sort(
        (a, b) =>
            (catAt.get(a.category ?? '') ?? 0) - (catAt.get(b.category ?? '') ?? 0) ||
            (a.position ?? 0) - (b.position ?? 0) ||
            (a.name ?? a.jid).localeCompare(b.name ?? b.jid),
    );
}

/**
 * A voice channel the user shows in the chat list ("Show in chat list" on
 * the room page): a row of its own, "Voice · Room", whose press joins its
 * call. A text channel shown so is its own chat row.
 */
export interface MuxVoiceRow {
    mux_voice: true;
    acc: string;
    room: string;
    jid: string;
    name: string;
    /** The channel's `requires`: the features a client must have to join it. */
    requires?: string[];
}

/**
 * A channel of a room that has no chat row (not joined, or a voice or feed
 * channel), drawn dimmed in its place among the room's channels: under an
 * unfolded room in the nested list, or in the room's own workspace. A
 * press joins a text one and opens it, or joins a voice one's call.
 */
export interface MuxGhost {
    mux_ghost: true;
    acc: string;
    room: string;
    jid: string;
    name: string;
    /** `text`, `voice`, `feed`, or a kind this version does not know. */
    kind: string;
    /** The channel's `requires`: the features a client must have to join it. */
    requires?: string[];
}

/**
 * How a chat row stands in the nested list or a room's workspace: `head`, a
 * room's row with its fold (the room, whether unfolded, and how many
 * channels fold under it); `inner`, a channel drawn under its room's row
 * (set in) or in its room's own workspace (not set in), by its channel name.
 */
export interface MuxPlace {
    head?: { room: string; open: boolean; channels: number };
    inner?: { room: string; setIn: boolean };
}

/** A chat row with its place among its room's (`mux_place`), when it has one. */
export type PlacedRow = ChatEntry & { mux_place?: MuxPlace };

export type ListItem = PlacedRow | MuxVoiceRow | MuxGhost;

export function isVoiceRow(x: ListItem): x is MuxVoiceRow {
    return (x as MuxVoiceRow).mux_voice === true;
}

export function isGhost(x: ListItem): x is MuxGhost {
    return (x as MuxGhost).mux_ghost === true;
}

/** A chat row of the list: not a voice channel's nor a channel without a chat. */
export function isRow(x: ListItem): x is PlacedRow {
    return !isVoiceRow(x) && !isGhost(x);
}

function ghostOf(acc: string, room: string, ch: MuxChannel): MuxGhost {
    const jid = ch.jid.toLowerCase();
    return { mux_ghost: true, acc, room, jid, name: ch.name || jid.split('@')[0]!, kind: ch.kind ?? 'text', ...(ch.requires?.length ? { requires: ch.requires } : {}) };
}

/** Rows and channels without rows of one room, in the room's order: the lobby first, the rest by `order` (lower-case JIDs), else by name. */
function inRoomOrder(room: string, rows: readonly ChatEntry[], ghosts: readonly MuxGhost[], order: readonly string[] | null): Array<ChatEntry | MuxGhost> {
    const place = (x: ChatEntry | MuxGhost) => {
        const jid = isGhost(x) ? x.jid : roomOf(x.jid).toLowerCase();
        if (jid === room) return -1;
        const i = order ? order.indexOf(jid) : -1;
        return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const label = (x: ChatEntry | MuxGhost) => (isGhost(x) ? x.name : (x.name ?? x.jid));
    return [...rows, ...ghosts].sort((a, b) => place(a) - place(b) || label(a).localeCompare(label(b)));
}

interface RoomListOpts {
    acc: (c: ChatEntry) => string;
    /** The channels the user shows as rows of their own (lower-case JIDs, the room's bookmark), beside the room's. */
    listed: (acc: string, room: string) => readonly string[];
    muted?: (c: ChatEntry) => boolean;
    /** A room's channels as its list says, in its order; null while not read. */
    channels: (acc: string, room: string) => readonly MuxChannel[] | null;
}

/**
 * The chat list with each MUX room nested (the user's ruling of 2026-11-27,
 * in the all-chats list and any workspace not made for one room): the
 * room's row (its lobby under the room's name, or its newest row while the
 * lobby is not in the list) where the room's newest row stood, folded by
 * default (`open` says which rooms are unfolded); folded, what its channels
 * hold rolls up onto it (`rollUp`). Unfolded, every other channel of
 * the room follows it, set in, in the room's order: the joined ones as
 * their chat rows, the others ({@link MuxGhost}, when `ghosts`) dimmed. A
 * channel the user shows on its own ("Show in chat list") and a pinned one
 * keep a row of their own; a shown voice channel follows the room's row.
 */
export function nestRooms(rows: readonly ChatEntry[], opts: RoomListOpts & { open: (acc: string, room: string) => boolean; ghosts: boolean }): ListItem[] {
    const groups = new Map<string, ChatEntry[]>();
    const key = (c: ChatEntry) => `${opts.acc(c)}\u001f${roomOf(c.mux_room!).toLowerCase()}`;
    for (const c of rows) {
        if (!foldable(c)) continue;
        const k = key(c);
        const g = groups.get(k);
        if (g) g.push(c);
        else groups.set(k, [c]);
    }
    if (!groups.size) return [...rows];
    const muted = opts.muted ?? (() => false);
    const out: ListItem[] = [];
    const done = new Set<string>();
    for (const c of rows) {
        if (!foldable(c)) {
            out.push(c);
            continue;
        }
        const acc = opts.acc(c);
        const room = roomOf(c.mux_room!).toLowerCase();
        const listed = new Set(opts.listed(acc, room).map((j) => roomOf(j).toLowerCase()));
        const jid = roomOf(c.jid).toLowerCase();
        if (jid !== room && listed.has(jid)) {
            out.push(c);
            continue;
        }
        const k = key(c);
        if (done.has(k)) continue;
        done.add(k);
        const members = groups.get(k)!.filter((r) => roomOf(r.jid).toLowerCase() === room || !listed.has(roomOf(r.jid).toLowerCase()));
        const head = members.find(isLobby) ?? members[0]!;
        const rest = members.filter((r) => r !== head);
        const all = opts.channels(acc, room);
        const have = new Set(members.map((r) => roomOf(r.jid).toLowerCase()));
        const ghosts = opts.ghosts ? (all ?? []).filter((ch) => !have.has(ch.jid.toLowerCase()) && !listed.has(ch.jid.toLowerCase()) && ch.jid.toLowerCase() !== room).map((ch) => ghostOf(acc, room, ch)) : [];
        const count = Math.max(rest.length + ghosts.length, (all?.length ?? 0) - 1 - [...listed].filter((j) => j !== room).length, 0);
        const open = opts.open(acc, room);
        const shownHead = open ? head : rollUp(head, rest, muted);
        out.push({ ...shownHead, mux_place: { head: { room, open, channels: count } } });
        for (const v of all ?? []) {
            const vj = v.jid.toLowerCase();
            if (v.kind !== 'voice' || !listed.has(vj)) continue;
            out.push({ mux_voice: true, acc, room, jid: vj, name: v.name || vj.split('@')[0]!, ...(v.requires?.length ? { requires: v.requires } : {}) });
        }
        if (!open) continue;
        const order = all ? channelOrder(all).map((x) => x.jid.toLowerCase()) : null;
        for (const x of inRoomOrder(room, rest, ghosts, order)) {
            out.push(isGhost(x) ? x : { ...x, mux_place: { inner: { room, setIn: true } } });
        }
    }
    return out;
}

/**
 * A room's own workspace (the user's ruling of 2026-11-27, "Mattermost
 * mode"): no nesting, every channel of `room` a row of its own as the
 * room lists them -- the lobby first under the room's name, then each
 * channel by its name in the room's order, the ones without a chat row
 * ({@link MuxGhost}) dimmed among them -- where the room's first row stood.
 * A row is the room's by its `mux_room`, or by its JID among the room's
 * channels while libtacky has not said it yet. Other rows (the workspace's
 * rules may take more) and pinned rows keep their places.
 */
export function roomWorkspaceRows(rows: readonly ChatEntry[], acc: string, room: string, opts: Pick<RoomListOpts, 'acc' | 'channels'>): ListItem[] {
    const r = room.toLowerCase();
    const all = opts.channels(acc, r);
    const jids = new Set([r, ...(all ?? []).map((c) => c.jid.toLowerCase())]);
    const ofRoom = (c: ChatEntry) =>
        opts.acc(c) === acc && (c.mux_room ? roomOf(c.mux_room).toLowerCase() === r : !!c.groupchat && jids.has(roomOf(c.jid).toLowerCase()));
    const mine = (c: ChatEntry) => !c.pinned && ofRoom(c);
    const members = rows.filter(mine);
    // A pinned channel keeps its own place, and is no channel without a chat.
    const have = new Set(rows.filter(ofRoom).map((c) => roomOf(c.jid).toLowerCase()));
    const ghosts = (all ?? []).filter((ch) => !have.has(ch.jid.toLowerCase())).map((ch) => ghostOf(acc, r, ch));
    const order = all ? channelOrder(all).map((x) => x.jid.toLowerCase()) : null;
    const block: ListItem[] = inRoomOrder(r, members, ghosts, order).map((x) => (isGhost(x) ? x : { ...x, mux_place: { inner: { room: r, setIn: false } } }));
    const out: ListItem[] = [];
    let placed = false;
    for (const c of rows) {
        if (!mine(c)) {
            out.push(c);
            continue;
        }
        if (!placed) out.push(...block);
        placed = true;
    }
    if (!placed) out.push(...block);
    return out;
}

/** Whether `nestRooms` may fold a row into its room's: a MUX channel that is not pinned (a pin keeps its own row). */
export function foldable(c: ChatEntry): boolean {
    return !!c.mux_room && !c.pinned;
}

/** The room's row with what its folded channels hold: their unread, mentions and newer last message. */
function rollUp(head: ChatEntry, folded: readonly ChatEntry[], muted: (c: ChatEntry) => boolean): ChatEntry {
    if (!folded.length) return head;
    const loud = folded.filter((r) => !muted(r));
    const unread = loud.reduce((n, r) => n + (r.unread ?? 0), 0);
    const mentions = loud.reduce((n, r) => n + (r.unread_mentions ?? 0), 0);
    const at = (r: ChatEntry) => r.last_message?.timestamp ?? r.last_activity ?? 0;
    const newest = folded.reduce<ChatEntry | null>((a, r) => (!a || at(r) > at(a) ? r : a), null);
    const newer = !!newest?.last_message && at(newest) > at(head);
    if (!unread && !mentions && !newer) return head;
    return {
        ...head,
        unread: (head.unread ?? 0) + unread,
        unread_mentions: (head.unread_mentions ?? 0) + mentions,
        ...(newer ? { last_message: newest!.last_message, last_activity: Math.max(head.last_activity ?? 0, newest!.last_activity ?? 0) } : {}),
    };
}

/**
 * A channel's own name under its room: the space node's, else the row's
 * with the room's "Room · " in front taken off (a channel's disco name is
 * "Room · channel").
 */
export function channelName(c: Pick<ChatEntry, 'jid' | 'name'>, roomName: string, channel?: MuxChannel): string {
    if (channel?.name) return channel.name;
    const n = c.name ?? '';
    const lead = `${roomName} · `;
    if (roomName && n.startsWith(lead)) return n.slice(lead.length);
    return n || c.jid.split('@')[0]!.split('.').pop()!;
}

/** The invite token a join link carries (`xmpp:room?join;password=TOKEN`, XEP-0488's shape). */
export function tokenOfLink(text: string): { room: string; token: string } | null {
    // A web page's link carries the URI as its fragment (`https://host/i/#xmpp:...`).
    const s = text.trim().replace(/^https?:\/\/[^#\s]*#/i, '');
    // RFC 5122: the query split on `;` first, each value decoded after (an escaped `;` stays in the token).
    const u = parseXmppUri(s);
    if (!u || u.action.toLowerCase() !== 'join' || !u.params.password) return null;
    return { room: u.jid.split('/')[0]!, token: u.params.password };
}
