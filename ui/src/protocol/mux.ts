import type { ChatEntry } from './model.js';
import { roomOf, waits } from './model.js';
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

/** The channel a row stands for: its room JID, lower case. */
export function channelOfRow(c: Pick<ChatEntry, 'jid'>): string {
    return roomOf(c.jid).toLowerCase();
}

/**
 * Whether a chat row is a voice channel's chat (mux-voice-0 §12: the
 * voice channel's own JID joined as a room): the row's kind as libtacky
 * learnt it, else the room's list's. The list never draws it as a second
 * row: it rides on the voice channel's own (`chat` of a ghost, a shown
 * voice row, the live row).
 */
export function isVoiceChat(c: Pick<ChatEntry, 'jid' | 'mux_kind'>, all?: readonly MuxChannel[] | null): boolean {
    if (c.mux_kind === 'voice') return true;
    const j = channelOfRow(c);
    return !!all?.some((ch) => ch.kind === 'voice' && ch.jid.toLowerCase() === j);
}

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

/** A channel's own form in its disco#info (mux-0 §6). */
export const MUX_CHANNEL_FORM = `${MUX_NS}#channel`;

/**
 * Whether a channel's disco#info (`disco info`) says the members' real
 * JIDs reach its guests with an account: its #channel form's `guest-jids`
 * (mux-0 §6, §8.1; an OMEMO chat of a room taking guests). False for any
 * other answer, a service before the field included.
 */
export function guestJidsOf(info: unknown): boolean {
    const forms = (info as { forms?: unknown } | null)?.forms;
    if (!Array.isArray(forms)) return false;
    for (const f of forms as Array<{ fields?: Array<{ var?: string; value?: unknown }> }>) {
        const fields = Array.isArray(f?.fields) ? f.fields : [];
        const val = (name: string) => {
            const v = fields.find((x) => x?.var === name)?.value;
            return (Array.isArray(v) ? v : [v]).map((x) => String(x ?? '').trim().toLowerCase());
        };
        if (val('FORM_TYPE')[0] !== MUX_CHANNEL_FORM) continue;
        const g = val('guest-jids')[0];
        return g === '1' || g === 'true';
    }
    return false;
}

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
        /** A room's lobby can be made end-to-end encrypted (mux-0 §6.4). */
        encrypted_lobby?: boolean;
        rules_url?: string;
        invite_max_lifetime?: number;
        invite_max_uses?: number;
        /** How the service finds anonymous logins of its server (mux-policy-0); '' when the operator says there are none, so no guest signs in there. */
        anonymous_users?: string;
        /** The web app whose guest page takes the service's guests (mux -web); '' when it names none. */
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
    /** The feature vars a client must have to join it (protocol/requires.ts). */
    requires?: string[];
    /** `none` for the lobby and a channel made without encryption, `omemo` or `megolm`, as this device holds it (libtacky 1.5). */
    encryption?: string;
    autojoin?: boolean;
    /** A channel in Megolm mode: its room key's rotation period in ms (the item's <megolm/>; libtacky says 604800000 when it says none). */
    rotation_period_ms?: number;
    /** A channel in Megolm mode: its room key's rotation period in messages (100 when the item says none). */
    rotation_period_msgs?: number;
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
    /** When it expires, µs since the epoch. */
    expire?: number;
    /** Its lifetime in seconds. */
    delay?: number;
    /** How many times it was used. */
    uses?: number;
    /** Its `counter`: the uses granted on a link just made, the uses left in a listing; 0 also when unbounded. */
    counter?: number;
    /** The uses it has left, 0 once used up; absent when it has no count. */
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
 * (`jid-malformed`), else ''. By the condition where the error named one
 * (libtacky 1.5.0); before, libtacky handed the page words alone -- the
 * service's own text, else its sentence per condition.
 */
export function addressRefusal(words: string, condition = ''): 'taken' | 'malformed' | '' {
    if (condition === 'conflict') return 'taken';
    if (condition === 'jid-malformed') return 'malformed';
    const w = words.toLowerCase();
    if (/\bconflict\b|\btaken\b|used before/.test(w)) return 'taken';
    if (/jid-malformed|not a slug|not a valid address|not an address|address is (?:letters|1 to)/.test(w)) return 'malformed';
    return '';
}

/**
 * Whether a new room's encryption is asked for: a private group or a team,
 * kept to those invited, on a service that can make its own chat (the
 * lobby) encrypted. Any other room's is in the clear.
 */
export function lobbyEncryptable(service: MuxService | null | undefined, o: { template: MuxTemplate; join_model: MuxJoinModel; public: boolean }): boolean {
    return service?.policy?.encrypted_lobby === true && (o.template === 'private-group' || o.template === 'team') && o.join_model !== 'open' && !o.public;
}

/**
 * What a new room or channel turned out to be where the service made another mode
 * than asked for (libtacky 1.5's `mode_mismatch\n<jid>\n<encryption>`: it
 * exists; `unknown` when it did not say); null for another refusal.
 */
export function modeMismatch(words: string): { jid: string; encryption: string } | null {
    const m = /(?:^|\s)mode_mismatch\n([^\n]*)\n(\S*)/.exec(words);
    return m ? { jid: m[1]!.toLowerCase(), encryption: m[2] || 'unknown' } : null;
}

/** Whether a new room was refused for being encrypted: its service makes none. */
export function encryptedRefusal(words: string): boolean {
    return /no encrypted rooms/.test(words);
}

/** Whether a new channel was refused for being unencrypted: a service without such channels, or libtacky's own word that this one cannot be. */
export function clearRefusal(words: string): boolean {
    return /unencrypted channel|can be unencrypted|goes without encryption/.test(words);
}

/** Whether a chat row is a MUX channel (the lobby included). */
export function isMux(c: Pick<ChatEntry, 'mux_room'>): boolean {
    return !!c.mux_room;
}

/**
 * Whether a channel is kept to some of the room's members (its `privacy`
 * `hats` or `explicit`, mux-0 §4) rather than seen by every member
 * (`inherit`): a lock on the room page, a globe otherwise (the owner,
 * 2026-12-03, Mattermost's private and public channels).
 */
export function isPrivateChannel(c: Pick<MuxChannel, 'privacy'> | null | undefined): boolean {
    return c?.privacy === 'hats' || c?.privacy === 'explicit';
}

/** Whether a row is a room's lobby: the channel whose JID is the room's. */
export function isLobby(c: Pick<ChatEntry, 'jid' | 'mux_room'>): boolean {
    return !!c.mux_room && roomOf(c.jid).toLowerCase() === roomOf(c.mux_room).toLowerCase();
}

/**
 * Whether a row takes nothing in the clear, with no switch to plain text
 * (2026-11-28): a MUX channel, unless libtacky knows it as made without
 * encryption (`mux_encryption` none); and a room itself (its lobby) that says
 * it is encrypted, or has not said yet (mux-0 §6.4). A lobby of which nothing
 * is said (an older libtacky) is the room's open face.
 */
export function isEncryptedChannel(c: Pick<ChatEntry, 'jid' | 'mux_room' | 'groupchat' | 'mux_encryption'>): boolean {
    if (!c.groupchat) return false;
    if (isMux(c) && !isLobby(c)) return c.mux_encryption !== 'none';
    return !!c.mux_encryption && c.mux_encryption !== 'none';
}

/**
 * Whether a row is a MUX channel made without encryption, as libtacky holds
 * it: marked so in the list, the header and at the composer. A room's own
 * lobby in the clear may be written in encrypted all the same: `isClearRoom`
 * (state/omemo-room.ts) tells the two.
 */
export function isClearChannel(c: Pick<ChatEntry, 'jid' | 'mux_room' | 'groupchat' | 'mux_encryption'>): boolean {
    return !!c.groupchat && isMux(c) && !isLobby(c) && c.mux_encryption === 'none';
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

/**
 * A channel's place in its room's list: by category's first place, then
 * position, then name. The channels in no category (`category=''`) come
 * first, under no heading, whatever their positions: placed by position
 * they could follow the last category's and read as under its heading
 * (interop #57, a channel made with no category under MODERATION).
 */
export function channelOrder(channels: readonly MuxChannel[]): MuxChannel[] {
    const catAt = new Map<string, number>([['', -Infinity]]);
    for (const c of [...channels].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
        const k = (c.category ?? '').trim();
        if (!catAt.has(k)) catAt.set(k, c.position ?? 0);
    }
    return [...channels].sort(
        (a, b) =>
            (catAt.get((a.category ?? '').trim()) ?? 0) - (catAt.get((b.category ?? '').trim()) ?? 0) ||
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
    /** The voice channel's chat row, once joined (mux-voice-0 §12): its unread on the voice row, a press of its chat button opens it. */
    chat?: ChatEntry;
}

/**
 * A channel of a room that has no chat row (not joined, or a voice or feed
 * channel), drawn dimmed in its place among the room's channels: on the
 * room's page, or in the room's own window. A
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
    /**
     * A voice channel's chat row, once joined (mux-voice-0 §12): the
     * channel stays one item, its press the call's, the chat's unread and
     * its chat button beside its name.
     */
    chat?: ChatEntry;
    /** What the room says is unread in a text channel we are not in (`mux summary`), and how much of it names us. */
    unread?: number;
    unread_mentions?: number;
}

/** What a room says is unread in one of its channels (`mux summary`). */
export interface MuxUnread {
    unread: number;
    mentions: number;
}

/**
 * How a chat row stands among its room's: `head`, a room's one row in the
 * chat list (the room, how many channels it holds), a press its page;
 * `inner`, a channel on its room's page (or the room's own window), by its
 * channel name.
 */
export interface MuxPlace {
    /** `live`: the room's row is at the top while we are in one of its voice calls. */
    /**
     * `from`: the channel (lower-case JID) whose message the room's row shows
     * as its preview, when that is not the row's own -- the room's newest
     * message across its channels ("#dev · pavel: text").
     */
    /**
     * `open`: the space unfolded in the list, its channels and Direct
     * messages under it (`mux_child`), their badges then, not its own.
     * `quiet`: none of the unread rolled onto it is a loud chat's, its badge grey.
     */
    head?: { room: string; channels: number; live?: boolean; from?: string; open?: boolean; quiet?: boolean };
    inner?: { room: string };
    /** One of the room's members' one-to-one chats, under its unfolded space's row. */
    dm?: { room: string };
}

/** Whether an item stands under an unfolded space's row in the chat list (state/mux.ts `flat`). */
export function isChild(x: ListItem): boolean {
    return (x as { mux_child?: boolean }).mux_child === true;
}

/** `x` as a row under an unfolded space's row. */
export function asChild<T extends ListItem>(x: T): T {
    return { ...x, mux_child: true };
}

/** A chat row with its place among its room's (`mux_place`), when it has one. */
export type PlacedRow = ChatEntry & { mux_place?: MuxPlace };

/**
 * The voice channel whose call we are in (Discord's live channel), in its
 * room's block at the top of the list:
 * its row, with who is in the call under it ({@link MuxLiveOccupant}).
 */
export interface MuxLiveVoice {
    mux_live: true;
    acc: string;
    room: string;
    jid: string;
    name: string;
    /** The voice channel's chat row, once joined (mux-voice-0 §12). */
    chat?: ChatEntry;
}

/** One participant of the call we are in, under its voice channel's row. */
export interface MuxLiveOccupant {
    mux_occupant: true;
    acc: string;
    room: string;
    /** The voice channel's JID. */
    jid: string;
    occupant_id: string;
}

/** What the list knows of a call we are in: the voice channel and who is in it (occupant ids, in order). */
export interface MuxLiveCall {
    jid: string;
    occupants: readonly string[];
}

/**
 * A small heading between a room's channels on its page: the category the channels after it are under (TEXT, VOICE, ...),
 * drawn whenever a channel has one. Not a chat row: its press folds the category.
 */
export interface MuxCategoryHead {
    mux_cat: true;
    acc: string;
    room: string;
    /** The room's JID (the heading stands for no chat of its own). */
    jid: string;
    name: string;
}

export type ListItem = PlacedRow | MuxVoiceRow | MuxGhost | MuxLiveVoice | MuxLiveOccupant | MuxCategoryHead;

export function isCategoryHead(x: ListItem): x is MuxCategoryHead {
    return (x as MuxCategoryHead).mux_cat === true;
}

export function isVoiceRow(x: ListItem): x is MuxVoiceRow {
    return (x as MuxVoiceRow).mux_voice === true;
}

export function isGhost(x: ListItem): x is MuxGhost {
    return (x as MuxGhost).mux_ghost === true;
}

export function isLiveVoice(x: ListItem): x is MuxLiveVoice {
    return (x as MuxLiveVoice).mux_live === true;
}

export function isLiveOccupant(x: ListItem): x is MuxLiveOccupant {
    return (x as MuxLiveOccupant).mux_occupant === true;
}

/** A chat row of the list: not a voice channel's nor a channel without a chat. */
export function isRow(x: ListItem): x is PlacedRow {
    return !isVoiceRow(x) && !isGhost(x) && !isLiveVoice(x) && !isLiveOccupant(x) && !isCategoryHead(x);
}

/**
 * The live call's voice channel and its participants, where the channel's
 * own row or ghost would stand: `name` the channel's (from the room's list,
 * else its local part's last label).
 */
function liveItems(acc: string, room: string, call: MuxLiveCall, name: string, chat?: ChatEntry): ListItem[] {
    const jid = call.jid.toLowerCase();
    return [
        { mux_live: true, acc, room, jid, name: name || jid.split('@')[0]!.split('.').pop()!, ...(chat ? { chat } : {}) },
        ...call.occupants.map((occupant_id): MuxLiveOccupant => ({ mux_occupant: true, acc, room, jid, occupant_id })),
    ];
}

/**
 * A room's channels in its order with the live call put in: the live voice
 * channel's ghost (or, when the room's list is not read yet, the place
 * right after the lobby) becomes its live row and its participants.
 */
function withLive(acc: string, room: string, items: ListItem[], call: MuxLiveCall, all: readonly MuxChannel[] | null): ListItem[] {
    const jid = call.jid.toLowerCase();
    const name = all?.find((c) => c.jid.toLowerCase() === jid)?.name ?? '';
    const at = items.findIndex((x) => isGhost(x) && x.jid === jid);
    const chat = at >= 0 ? (items[at] as MuxGhost).chat : undefined;
    const live = liveItems(acc, room, call, name, chat);
    if (at >= 0) return [...items.slice(0, at), ...live, ...items.slice(at + 1)];
    return [...items.slice(0, 1), ...live, ...items.slice(1)];
}

function ghostOf(acc: string, room: string, ch: MuxChannel, chat?: ChatEntry, said?: MuxUnread): MuxGhost {
    const jid = ch.jid.toLowerCase();
    return {
        mux_ghost: true,
        acc,
        room,
        jid,
        name: ch.name || jid.split('@')[0]!,
        kind: ch.kind ?? 'text',
        ...(ch.requires?.length ? { requires: ch.requires } : {}),
        ...(chat ? { chat } : {}),
        ...(said?.unread && (ch.kind ?? 'text') === 'text' ? { unread: said.unread, unread_mentions: said.mentions } : {}),
    };
}

/** A shown voice channel's row of its own, with its chat row when joined. */
function voiceRowOf(acc: string, room: string, jid: string, all: readonly MuxChannel[] | null, chat?: ChatEntry): MuxVoiceRow {
    const v = all?.find((ch) => ch.jid.toLowerCase() === jid);
    const name = v?.name || (chat?.name ?? '').split(' · ').pop() || jid.split('@')[0]!;
    return { mux_voice: true, acc, room, jid, name, ...(v?.requires?.length ? { requires: v.requires } : {}), ...(chat ? { chat } : {}) };
}

/** A voice channel's chat row the room's list does not name (not read yet): its channel, as the row says it. */
function chatGhost(acc: string, room: string, r: ChatEntry): MuxGhost {
    const jid = channelOfRow(r);
    const name = (r.name ?? '').split(' · ').pop() || jid.split('@')[0]!.split('.').pop()!;
    return { mux_ghost: true, acc, room, jid, name, kind: 'voice', ...(r.requires?.length ? { requires: r.requires } : {}), chat: r };
}

/**
 * A room's channels drawn without a row of their own: those of the room's
 * list `take` keeps, and every voice channel whose chat row is joined
 * (`chats`, by channel) with that row on it; then the chats of voice
 * channels the list does not name yet.
 */
function ghostsOf(
    acc: string,
    room: string,
    all: readonly MuxChannel[] | null,
    chats: ReadonlyMap<string, ChatEntry>,
    take: (ch: MuxChannel) => boolean,
    said?: ReadonlyMap<string, MuxUnread>,
): MuxGhost[] {
    const out: MuxGhost[] = [];
    const named = new Set<string>();
    for (const ch of all ?? []) {
        const j = ch.jid.toLowerCase();
        named.add(j);
        if (j !== room && (chats.has(j) || take(ch))) out.push(ghostOf(acc, room, ch, chats.get(j), said?.get(j)));
    }
    for (const [j, r] of chats) if (!named.has(j)) out.push(chatGhost(acc, room, r));
    return out;
}

/** A room's rows split: its voice channels' chats (by channel, never the lobby), and the rest. */
function splitVoiceChats(room: string, rows: readonly ChatEntry[], all: readonly MuxChannel[] | null): { chats: Map<string, ChatEntry>; rest: ChatEntry[] } {
    const chats = new Map<string, ChatEntry>();
    const rest: ChatEntry[] = [];
    for (const r of rows) {
        const j = channelOfRow(r);
        if (j !== room && isVoiceChat(r, all)) chats.set(j, r);
        else rest.push(r);
    }
    return { chats, rest };
}

/** Rows and channels without rows of one room, in the room's order: the lobby first, the rest by `order` (lower-case JIDs), else by name. */
function inRoomOrder(room: string, rows: readonly ChatEntry[], ghosts: readonly MuxGhost[], order: readonly string[] | null): Array<ChatEntry | MuxGhost> {
    const place = (x: ChatEntry | MuxGhost) => {
        const jid = isGhost(x) ? x.jid : channelOfRow(x);
        if (jid === room) return -1;
        const i = order ? order.indexOf(jid) : -1;
        return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const label = (x: ChatEntry | MuxGhost) => (isGhost(x) ? x.name : (x.name ?? x.jid));
    return [...rows, ...ghosts].sort((a, b) => place(a) - place(b) || label(a).localeCompare(label(b)));
}

/**
 * The rows of a MUX room libtacky has not said are the room's (no
 * `mux_room`), taken in as its own: a room row whose address is a MUX room
 * another row of the same account names (its lobby, a bookmark the room's
 * disco#info has not answered for yet), or a channel of such a room's list.
 * Left alone, the lobby's bookmark stood as a second row of the room beside
 * the room's own, with no last message (the owner, 2026-12-05: two
 * "lovesyou" in Groups, one green with no preview and no date). The address
 * is compared bare and in lower case (`room?join`, `Room@Mux`). The same
 * array when there is none.
 */
function adoptRoomRows(rows: readonly ChatEntry[], opts: Pick<RoomListOpts, 'acc' | 'channels'>): readonly ChatEntry[] {
    const rooms = new Map<string, string>();
    for (const c of rows) {
        if (!c.mux_room) continue;
        const acc = opts.acc(c);
        const room = roomOf(c.mux_room).toLowerCase();
        const k = `${acc}\u001f${room}`;
        if (rooms.has(k)) continue;
        rooms.set(k, room);
        for (const ch of opts.channels(acc, room) ?? []) rooms.set(`${acc}\u001f${ch.jid.toLowerCase()}`, room);
    }
    if (!rooms.size) return rows;
    let out: ChatEntry[] | null = null;
    rows.forEach((c, i) => {
        if (c.mux_room || !c.groupchat) return;
        const room = rooms.get(`${opts.acc(c)}\u001f${channelOfRow(c)}`);
        if (!room) return;
        out ??= [...rows];
        out[i] = { ...c, mux_room: room };
    });
    return out ?? rows;
}

interface RoomListOpts {
    acc: (c: ChatEntry) => string;
    /**
     * The call we are in among the room's voice channels, null for none: that
     * room's row goes to the top of the list, above the pinned rows (on its
     * page its live channel with its participants); back in its place once
     * we leave.
     */
    live?: (acc: string, room: string) => MuxLiveCall | null;
    /** The channels the user shows as rows of their own (lower-case JIDs, the room's bookmark), beside the room's. */
    listed: (acc: string, room: string) => readonly string[];
    muted?: (c: ChatEntry) => boolean;
    /** A room's channels as its list says, in its order; null while not read. */
    channels: (acc: string, room: string) => readonly MuxChannel[] | null;
    /** What the room says is unread by channel (lower-case JIDs), for those without a row. */
    said?: (acc: string, room: string) => ReadonlyMap<string, MuxUnread>;
}

/**
 * The chat list with each MUX room one row (the all-chats list and any
 * window not made for one room; the user, 2026-12-01: no nesting, a room
 * is a page of its own): the room's row (its lobby under the room's name,
 * or its newest row while the lobby is not in the list) where the room's
 * newest row stood, what its channels hold rolled up onto it (`rollUp`). A
 * press opens the room's page (state/mux.ts `page`, `roomPageRows`). A
 * channel the user shows on its own ("Show in chat list") and a pinned one
 * keep a row of their own; a shown voice channel follows the room's row.
 * The room whose call we are in has its row first, above the pinned rows.
 */
export function roomRows(given: readonly ChatEntry[], opts: RoomListOpts): ListItem[] {
    const rows = adoptRoomRows(given, opts);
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
    // The row of the room whose call we are in, above everything else.
    const top: ListItem[] = [];
    const done = new Set<string>();
    for (const c of rows) {
        if (!foldable(c)) {
            out.push(c);
            continue;
        }
        const acc = opts.acc(c);
        const room = roomOf(c.mux_room!).toLowerCase();
        const listed = new Set(opts.listed(acc, room).map((j) => roomOf(j).toLowerCase()));
        const all = opts.channels(acc, room);
        const live = !!opts.live?.(acc, room);
        const jid = channelOfRow(c);
        if (jid !== room && listed.has(jid)) {
            // A shown voice channel with its chat: its voice row where the chat's row stood.
            out.push(isVoiceChat(c, all) ? voiceRowOf(acc, room, jid, all, c) : c);
            continue;
        }
        const k = key(c);
        if (done.has(k)) continue;
        done.add(k);
        const group = groups.get(k)!.filter((r) => channelOfRow(r) === room || !listed.has(channelOfRow(r)));
        const { chats, rest: plain } = splitVoiceChats(room, group, all);
        const head = plain.find(isLobby) ?? plain[0] ?? [...chats.values()][0]!;
        // A channel out of our sight is none of the room's any more: no line, no count.
        const others = [...plain, ...chats.values()].filter((r) => r !== head && !r.mux_ended);
        const count = Math.max(others.length, (all?.length ?? 0) - 1 - [...listed].filter((j) => j !== room).length, 0);
        // The newest message across the room's channels, and their unread (a muted channel's not).
        // ...and what the room says of its channels without a row, but for those shown on their own.
        const have = new Set(rows.filter((r) => opts.acc(r) === acc && r.groupchat).map(channelOfRow));
        const missed = [...(opts.said?.(acc, room) ?? [])].filter(([j]) => j !== room && !have.has(j) && !listed.has(j) && (!all || all.some((x) => x.jid.toLowerCase() === j))).map(([, u]) => u);
        const { row: shownHead, from, quiet } = rollUp(head, others, muted, missed);
        const item: ListItem = { ...shownHead, mux_place: { head: { room, channels: count, quiet, ...(live ? { live } : {}), ...(from ? { from } : {}) } } };
        (live ? top : out).push(item);
        // The shown voice channels without a chat row (one with it stands where its chat's row stood).
        const own = new Set(groups.get(k)!.filter((r) => isVoiceChat(r, all)).map((r) => channelOfRow(r)));
        for (const v of all ?? []) {
            const vj = v.jid.toLowerCase();
            if (v.kind !== 'voice' || !listed.has(vj) || own.has(vj)) continue;
            out.push(voiceRowOf(acc, room, vj, all));
        }
    }
    return top.length ? [...top, ...out] : out;
}

/**
 * A room's page in the chat list, and a window of one room alone
 * ("Mattermost mode"): every channel of `room` a row of its own as the
 * room lists them -- the lobby first under the room's name, then each
 * channel by its name in the room's order, the ones without a chat row
 * ({@link MuxGhost}) dimmed among them -- where the room's first row stood.
 * A row is the room's by its `mux_room`, or by its JID among the room's
 * channels while libtacky has not said it yet. Other rows (the workspace's
 * rules may take more) and pinned rows keep their places. With `heads` (the
 * page) a small heading where the category changes.
 */
export function roomWorkspaceRows(
    rows: readonly ChatEntry[],
    acc: string,
    room: string,
    opts: Pick<RoomListOpts, 'acc' | 'channels' | 'live' | 'said'> & { only?: (ch: MuxChannel) => boolean; heads?: boolean },
): ListItem[] {
    const r = room.toLowerCase();
    const all = opts.channels(acc, r);
    const jids = new Set([r, ...(all ?? []).map((c) => c.jid.toLowerCase())]);
    const ofRoom = (c: ChatEntry) =>
        opts.acc(c) === acc && (c.mux_room ? roomOf(c.mux_room).toLowerCase() === r : !!c.groupchat && jids.has(channelOfRow(c)));
    const mine = (c: ChatEntry) => !c.pinned && ofRoom(c);
    // A voice channel's chat rides on its channel's item, never a row of its own beside it.
    const { chats, rest: members } = splitVoiceChats(r, rows.filter(mine), all);
    // A pinned channel keeps its own place, and is no channel without a chat.
    const have = new Set(rows.filter(ofRoom).map((c) => channelOfRow(c)));
    // A groups' tab in front (a category, chatlist-view.ts): only its channels never joined.
    const ghosts = ghostsOf(acc, r, all, chats, (ch) => !have.has(ch.jid.toLowerCase()) && (!opts.only || opts.only(ch)), opts.said?.(acc, r));
    const order = all ? channelOrder(all).map((x) => x.jid.toLowerCase()) : null;
    const items: ListItem[] = inRoomOrder(r, members, ghosts, order).map((x) => (isGhost(x) ? x : { ...x, mux_place: { inner: { room: r } } }));
    // In one of its voice calls: the live channel with who is in it where its channel stands.
    const call = opts.live?.(acc, r) ?? null;
    const withCall = call ? withLive(acc, r, items, call, all) : items;
    // On the room's page, its categories' headings between them.
    const block = opts.heads ? withHeads(acc, r, withCall, all) : withCall;
    // ...and the room's rows at the top, above the pinned ones.
    if (call) return [...block, ...rows.filter((c) => !mine(c))];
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

/**
 * A room's channels with a small heading where the category changes
 * (TEXT, VOICE, ...), whenever a channel has one (Discord's categories;
 * the channels in none above them): the room's page.
 * The live call's people stay under their channel.
 */
function withHeads(acc: string, room: string, items: ListItem[], all: readonly MuxChannel[] | null): ListItem[] {
    const catOf = new Map((all ?? []).map((ch) => [ch.jid.toLowerCase(), (ch.category ?? '').trim()]));
    if (![...catOf.values()].some(Boolean)) return items;
    const out: ListItem[] = [];
    let at: string | null = null;
    for (const x of items) {
        if (!isLiveOccupant(x) && !isCategoryHead(x)) {
            const j = isGhost(x) || isLiveVoice(x) || isVoiceRow(x) ? x.jid : channelOfRow(x);
            const cat = j === room ? '' : (catOf.get(j) ?? (isRow(x) && !x.mux_ended ? (x.mux_category ?? '').trim() : ''));
            if (cat !== at) {
                if (cat) out.push({ mux_cat: true, acc, room, jid: room, name: cat });
                at = cat;
            }
        }
        out.push(x);
    }
    return out;
}

/**
 * Whether `roomRows` may roll a row into its room's: a MUX channel that is
 * not pinned (a pin keeps its own row), and the lobby pinned or not: a
 * pinned room is still the room's row, its page on a press, in the pin's
 * place (#190: a pinned room's row opened its lobby).
 */
export function foldable(c: ChatEntry): boolean {
    return !!c.mux_room && (!c.pinned || isLobby(c));
}

/** A channel's row as one its room shows us no more, or as it was: it counts nothing while it is. */
export function endedRow(c: ChatEntry, ended: boolean): ChatEntry {
    if (ended) {
        const { unread, unread_mentions, unread_more, marked_unread } = c;
        return c.mux_ended ? c : { ...c, unread: 0, unread_mentions: 0, unread_more: false, marked_unread: false, mux_ended: { unread, unread_mentions, unread_more, marked_unread } };
    }
    if (!c.mux_ended) return c;
    const { mux_ended, ...rest } = c;
    return { ...rest, ...mux_ended };
}

/**
 * The room's row with what its other channels hold: a newer last message
 * (and `from`, the channel it came from), and their unread and mentions, a muted channel's too;
 * `missed`: what the room says is unread in its channels without a row.
 */
function rollUp(
    head: ChatEntry,
    others: readonly ChatEntry[],
    muted: (c: ChatEntry) => boolean,
    missed: readonly MuxUnread[] = [],
): { row: ChatEntry; from: string; quiet: boolean } {
    if (!others.length && !missed.length) return { row: head, from: '', quiet: muted(head) };
    // Every channel's unread, a muted one's too, as its own row shows it (the owner, 2026-12-17:
    // the space's count the sum of its channels'), and so a mention of us, whatever the channel's
    // level (the owner, 2026-12-25); the badge grey while no loud chat has any.
    const loud = others.filter((r) => !muted(r));
    const unread = others.reduce((n, r) => n + (r.unread ?? 0), 0) + missed.reduce((n, u) => n + u.unread, 0);
    const mentions = others.reduce((n, r) => n + (r.unread_mentions ?? 0), 0) + missed.reduce((n, u) => n + u.mentions, 0);
    // A channel without a row is on a room's default, mentions only: quiet, as one with it.
    const loudUnread = (!muted(head) && waits(head)) || loud.some(waits);
    const marked = others.some((r) => !!r.marked_unread);
    const quiet = loudUnread ? false : muted(head) || unread > 0 || marked;
    const at = (r: ChatEntry) => r.last_message?.timestamp ?? r.last_activity ?? 0;
    const newest = others.reduce<ChatEntry | null>((a, r) => (r.last_message && (!a || at(r) > at(a)) ? r : a), null);
    const newer = !!newest && at(newest) > at(head);
    if (!unread && !mentions && !marked && !newer) return { row: head, from: '', quiet };
    return {
        quiet,
        row: {
            ...head,
            unread: (head.unread ?? 0) + unread,
            unread_mentions: (head.unread_mentions ?? 0) + mentions,
            ...(others.some((r) => !!r.unread_more) ? { unread_more: true } : {}),
            ...(marked ? { marked_unread: true } : {}),
            ...(newer ? { last_message: newest!.last_message, last_activity: Math.max(head.last_activity ?? 0, newest!.last_activity ?? 0) } : {}),
        },
        from: newer ? channelOfRow(newest!) : '',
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

/** A member of a room, as `mux participants` lists it (mux-0 §3.5). */
export interface MuxParticipant {
    occupant_id: string;
    nick?: string;
    /** owner, admin, member; none (or absent) for a guest. */
    affiliation?: string;
    hats?: Array<{ uri: string; title: string; hue?: number }>;
    /** The bare JID, only where we hold view-jids. */
    jid?: string;
    /** A session in some channel of the room. */
    online?: boolean;
}

/** One page of a room's members (`mux participants`). */
export interface MuxParticipants {
    participants: MuxParticipant[];
    /** How many there are, -1 or absent when the room does not say. */
    count?: number;
    /** The page's last occupant id: the next page's `after`. */
    last?: string;
    version?: string;
}

/** The member list's sections, in their order (the lobby's Members panel). */
export type MemberRank = 'owners' | 'admins' | 'moderators' | 'members' | 'guests';
export const MEMBER_RANKS: readonly MemberRank[] = ['owners', 'admins', 'moderators', 'members', 'guests'];

/** The hats a member wears that are names of their own, not the service's built-in ones (everyone, member, moderator...). */
export function ownHats(p: Pick<MuxParticipant, 'hats'>): Array<{ uri: string; title: string; hue?: number }> {
    return (p.hats ?? []).filter((h) => h && h.title && !h.uri.startsWith(MUX_HAT));
}

/**
 * Where a member is listed: by affiliation, a member wearing the built-in
 * moderator hat under Moderators, anyone without an affiliation (or whose
 * address is the service's anonymous kind, `anonymous`) a guest.
 */
export function memberRank(p: MuxParticipant, anonymous?: RegExp | null): MemberRank {
    const a = p.affiliation ?? '';
    if (a === 'owner') return 'owners';
    if (a === 'admin') return 'admins';
    const local = (p.jid ?? '').split('@')[0] ?? '';
    if (a !== 'member' || (anonymous && local && anonymous.test(local))) return 'guests';
    if ((p.hats ?? []).some((h) => h.uri === HAT_MODERATOR)) return 'moderators';
    return 'members';
}

/**
 * The members in their sections, only the non-empty ones: online first in
 * each, then by nick, as the room's own order (highest hat first) leaves
 * them otherwise.
 */
export function memberSections(list: readonly MuxParticipant[], anonymous?: RegExp | null): Array<{ rank: MemberRank; members: MuxParticipant[] }> {
    const by = new Map<MemberRank, MuxParticipant[]>();
    for (const p of list) {
        const r = memberRank(p, anonymous);
        let l = by.get(r);
        if (!l) by.set(r, (l = []));
        l.push(p);
    }
    const name = (p: MuxParticipant) => (p.nick || p.jid || p.occupant_id).toLowerCase();
    return MEMBER_RANKS.filter((r) => by.has(r)).map((rank) => ({
        rank,
        members: [...by.get(rank)!].sort((a, b) => Number(!!b.online) - Number(!!a.online) || name(a).localeCompare(name(b))),
    }));
}

/**
 * Channels grouped by their category, the room's order kept within each:
 * the channels in none first (drawn under no heading, so never after
 * another category's), then each category where it first comes, one group
 * however its channels are spread.
 */
export function channelsByCategory<T extends Pick<MuxChannel, 'category'>>(list: readonly T[]): Array<[string, T[]]> {
    const by = new Map<string, T[]>([['', []]]);
    for (const c of list) {
        const k = (c.category ?? '').trim();
        let l = by.get(k);
        if (!l) by.set(k, (l = []));
        l.push(c);
    }
    return [...by].filter(([, l]) => l.length > 0);
}
