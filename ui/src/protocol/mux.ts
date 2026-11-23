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
    subscriptions?: Array<{ channel: string; level: MuxLevel | (string & {}) }>;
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
    /** The uses it has left, 0 once used up; absent when it has no count (libtacky 1.3.0-beta7). */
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

/** The head row of a room in the chat list, above its channels. */
export interface MuxHead {
    mux_head: true;
    acc: string;
    /** The room's JID. */
    room: string;
    name: string;
    /** Unread in the channels that are not muted. */
    unread: number;
    mentions: number;
    /** Unread in the muted channels: drawn muted when nothing else is. */
    mutedUnread: number;
    /** The room's channels: the room's own count when known, else the rows grouped. */
    channels: number;
    /** The newest activity of its rows. */
    last_activity: number;
    collapsed: boolean;
    /** The rows grouped under it, folded or not, in the room's order. */
    members: ChatEntry[];
}

/**
 * A channel of a room we are in that is not in the chat list (never joined,
 * or a voice channel): drawn dimmed under its room, Discord's way; a press
 * joins and opens a text one.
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

export type ListItem = ChatEntry | MuxHead | MuxGhost;

export function isHead(x: ListItem): x is MuxHead {
    return (x as MuxHead).mux_head === true;
}

export function isGhost(x: ListItem): x is MuxGhost {
    return (x as MuxGhost).mux_ghost === true;
}

/** A chat row of the list: neither a room's head nor a channel not joined. */
export function isRow(x: ListItem): x is ChatEntry {
    return !isHead(x) && !isGhost(x);
}

/** Whether `groupRooms` puts a row under its room: a MUX channel that is not pinned (a pin keeps its own place). */
export function grouped(c: ChatEntry): boolean {
    return !!c.mux_room && !c.pinned;
}

/**
 * The chat list with each MUX room's channels grouped under one head row,
 * where the room's first row (the most recent) stood: the head (`room`'s
 * name, the channels' unread summed, the muted apart), then the channels
 * in the room's order (`order`, by JID; else by name), unless collapsed.
 * A pinned channel stays in the pinned run as a row of its own. A room
 * with a single row left in the list is grouped all the same, so a room
 * always reads as one.
 */
export function groupRooms(
    rows: readonly ChatEntry[],
    opts: {
        acc: (c: ChatEntry) => string;
        collapsed: (acc: string, room: string) => boolean;
        name: (acc: string, room: string, rows: ChatEntry[]) => string;
        order: (acc: string, room: string) => readonly string[] | null;
        muted?: (c: ChatEntry) => boolean;
        total?: (acc: string, room: string) => number | null;
        /**
         * The room's channels when read, for the ones not in the list (a
         * {@link MuxGhost} each, in the room's order among the rows); none
         * when absent or null.
         */
        channels?: (acc: string, room: string) => readonly MuxChannel[] | null;
    },
): ListItem[] {
    const groups = new Map<string, ChatEntry[]>();
    const key = (c: ChatEntry) => `${opts.acc(c)}\u001f${roomOf(c.mux_room!).toLowerCase()}`;
    for (const c of rows) {
        if (!grouped(c)) continue;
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
        if (!grouped(c)) {
            out.push(c);
            continue;
        }
        const k = key(c);
        if (done.has(k)) continue;
        done.add(k);
        const acc = opts.acc(c);
        const room = roomOf(c.mux_room!);
        const members = groups.get(k)!;
        const order = opts.order(acc, room);
        const at = (r: ChatEntry) => {
            const i = order ? order.indexOf(roomOf(r.jid).toLowerCase()) : -1;
            return i < 0 ? Number.MAX_SAFE_INTEGER : i;
        };
        const sorted = [...members].sort((a, b) => Number(isLobby(b)) - Number(isLobby(a)) || at(a) - at(b) || (a.name ?? a.jid).localeCompare(b.name ?? b.jid));
        const loud = members.filter((r) => !muted(r));
        const collapsed = opts.collapsed(acc, room);
        out.push({
            mux_head: true,
            acc,
            room,
            name: opts.name(acc, room, members),
            unread: loud.reduce((n, r) => n + (r.unread ?? 0), 0),
            mentions: loud.reduce((n, r) => n + (r.unread_mentions ?? 0), 0),
            mutedUnread: members.filter((r) => muted(r)).reduce((n, r) => n + (r.unread ?? 0), 0),
            channels: opts.total?.(acc, room) ?? members.length,
            last_activity: Math.max(0, ...members.map((r) => r.last_activity ?? 0)),
            collapsed,
            members: sorted,
        });
        if (collapsed) continue;
        const all = opts.channels?.(acc, room);
        const listed = new Set(members.map((r) => roomOf(r.jid).toLowerCase()));
        const ghosts: MuxGhost[] = (all ?? [])
            .filter((ch) => !listed.has(ch.jid.toLowerCase()))
            .map((ch) => ({ mux_ghost: true, acc, room, jid: ch.jid.toLowerCase(), name: ch.name || ch.jid.split('@')[0]!, kind: ch.kind ?? 'text', ...(ch.requires?.length ? { requires: ch.requires } : {}) }));
        if (!ghosts.length) {
            out.push(...sorted);
            continue;
        }
        // The lobby first, then every channel in the room's order, the ones not joined among them.
        const place = (x: ChatEntry | MuxGhost) => {
            const jid = isGhost(x) ? x.jid : roomOf(x.jid).toLowerCase();
            if (jid === room.toLowerCase()) return -1;
            const i = order ? order.indexOf(jid) : -1;
            return i < 0 ? Number.MAX_SAFE_INTEGER : i;
        };
        out.push(...[...sorted, ...ghosts].map((x, i) => ({ x, i })).sort((a, b) => place(a.x) - place(b.x) || a.i - b.i).map(({ x }) => x));
    }
    return out;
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
