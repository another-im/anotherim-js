import type { ChatEntry } from './model.js';

/*
 * MLS in MUC2 channels (https://ns.another.im/mls/1, muc2-mls-1.md; the
 * MUC2 design §9 with docs/mls-addendum.md): the ONE place that names
 * libtacky's MLS channel API -- the module, its verbs, its event, the
 * fields of its answers, the chat row's flag and the notice rows. The
 * rest of the app (state/mls-channels.ts, the views) speaks only through
 * these names, so the switch to the real API (MLS-API.md of lane MLS) is
 * a change of this file.
 *
 * Until MLS-API.md exists the verbs are the mock's (mock/mls.ts), on the
 * pattern of mls/0's `mls status` / `members` / `enable`.
 */

export const MLS1_NS = 'https://ns.another.im/mls/1';

/** libtacky's names. */
export const MLS_API = {
    module: 'mls',
    /** Whether the build carries MLS (mls/0's `available`). */
    available: 'available',
    /** A channel's state, {@link MlsChannelStatus}. */
    status: 'channel_status',
    /** The channel group's devices, {@link MlsChannelDevice}[]. */
    members: 'channel_members',
    /** Join: the MUC2 native join, GroupInfo, the external commit (a `conflict` retried by libtacky, then here). */
    join: 'channel_join',
    /** Leave the group (SelfRemove). */
    leave: 'channel_leave',
    /** An owner or admin turns MLS on for a channel (change-config mls=1). */
    enable: 'channel_enable',
    /** Ask the service to remove a leaf (`<remove reason='unvouched'/>`). */
    remove: 'channel_remove',
    /** An owner's channel setting: `history_from_members`. */
    set: 'channel_set',
    /** A voice channel's frame keys over its MLS group (§12). */
    voice: 'voice_keys',
    /** The event: a channel's status changed (fields as {@link MlsChannelStatus}, plus acc and jid). */
    event: 'ChannelStatus',
    /** `muc2 create_channel`'s list of the features a client must have to join (a new MLS channel: [MLS1_NS]). */
    requiresArg: 'requires',
} as const;

/** What a channel is to this device. */
export type MlsChannelState =
    /** Not an MLS channel. */
    | 'off'
    /** Joining: GroupInfo read, the external commit on its way (or retried). */
    | 'joining'
    /** In the group, every leaf vouched: sending works. */
    | 'ready'
    /** The service removed this device (lost access, a moderator). */
    | 'removed'
    /** This device left (SelfRemove). */
    | 'left'
    /** The join failed for good; `error` says why. */
    | 'failed';

export interface MlsChannelStatus {
    state: MlsChannelState | (string & {});
    /** The group's epoch, 0 before joining. */
    epoch?: number;
    /** Devices in the group, this one included. */
    devices?: number;
    /** Distinct people among them. */
    people?: number;
    /** Leaves whose credential does not check against OMEMO, or whose JID lost view: sending stops while above 0. */
    unvouched?: number;
    /** When this device joined (µs): the history before it comes from members only. */
    joined_at?: number;
    /** The channel lets verified members' devices fill in older history. */
    history_from_members?: boolean;
    /** A failed join's condition (`forbidden`, `resource-constraint`, `not_available`, ...). */
    error?: string;
}

/** One device of the channel's group. */
export interface MlsChannelDevice {
    jid: string;
    /** Its OMEMO device id (the credential's). */
    device: number;
    /** Its OMEMO fingerprint (hex). */
    fingerprint: string;
    /** OMEMO's trust in it: trusted, undecided, untrusted, compromised; `own` for this device. */
    trust: string;
    /** The user compared its key (OMEMO verification). */
    verified?: boolean;
    /** Its credential checks against the device's OMEMO identity and its JID may view the channel. */
    vouched: boolean;
    /** Its leaf index in the group, for a removal. */
    leaf?: number;
}

/** A voice channel's frame keys (`voice#e2ee` mls): ready once this device holds the epoch's key. */
export interface MlsVoiceKeys {
    state: 'ready' | 'waiting' | 'none' | (string & {});
    epoch?: number;
}

/**
 * What a channel requires of a client (the channel's `requires`, feature
 * vars; the row's and the room's channel list's alike): an MLS channel is
 * one whose list holds MLS1_NS.
 */
export function requiresOf(c: { requires?: readonly string[] | null } | undefined | null): readonly string[] {
    return Array.isArray(c?.requires) ? c!.requires! : [];
}

export function requiresMls(c: { requires?: readonly string[] | null } | undefined | null): boolean {
    return requiresOf(c).includes(MLS1_NS);
}

/** Whether the chat row is an MLS channel's. */
export function chatIsMls(c: Pick<ChatEntry, 'requires'> | undefined | null): boolean {
    return requiresMls(c);
}

/** The features this app knows by name: the word "Needs an app with {X}" names. */
export const FEATURE_NAMES: Readonly<Record<string, string>> = { [MLS1_NS]: 'MLS' };

/**
 * What of `requires` this build lacks: every feature it does not know,
 * and MLS where the build carries none (`mls` false; undefined while not
 * read counts as had, so nothing blinks).
 */
export function missingOf(requires: readonly string[], mls: boolean | undefined): string[] {
    return requires.filter((ns) => (ns === MLS1_NS ? mls === false : true));
}

/** The notice rows libtacky writes into an MLS channel's chat: Message content `type`. */
export const MLS_NOTICE = 'mls_channel';

/**
 * What a notice says (`content.kind`): `joined` (we joined: history since
 * then), `enabled` / `disabled` (an owner turned MLS on or off, `by`),
 * `removed` (the service removed us), `left`, `unvouched` (a device that
 * does not check was found and reported).
 */
export type MlsNoticeKind = 'joined' | 'enabled' | 'disabled' | 'removed' | 'left' | 'unvouched';

/**
 * A service refusal of a join to a channel that requires what the client
 * lacks: not-acceptable with `<requires/>` (the row's `room_requires`, the
 * feature vars), or, from a service that only says it in words, "needs a
 * client with MLS". The features it names; null for any other refusal.
 */
export function refusalRequires(c: Pick<ChatEntry, 'room_error' | 'room_reason' | 'room_requires'>): string[] | null {
    if (c.room_error !== 'not-acceptable') return null;
    if (Array.isArray(c.room_requires) && c.room_requires.length) return [...c.room_requires];
    return /needs a client with MLS/i.test(c.room_reason ?? '') ? [MLS1_NS] : null;
}

/** A join error whose first word says the epoch moved: tried again without a word. */
export function isConflict(why: string): boolean {
    return /^conflict\b/.test(why.trim());
}
