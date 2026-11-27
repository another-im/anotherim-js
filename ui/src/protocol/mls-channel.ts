import type { ChatEntry } from './model.js';

/*
 * MLS in MUX channels (https://ns.another.im/mls/1, mux-mls-1.md; the
 * MUX design §9 with docs/mls-addendum.md): the ONE place that names
 * libtacky's MLS channel API -- the module, its verbs, its event, the
 * fields of its answers, the chat row's flag and the notice rows. The
 * rest of the app (state/mls-channels.ts, the views) speaks only through
 * these names, so the switch to the real API (MLS-API.md of lane MLS) is
 * a change of this file.
 *
 * The names are libtacky 1.3.0-rc1's (round-notes MLS-API.md,
 * schema/tacky.schema.json); the mock (mock/mls.ts) answers the same.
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
    /** Join: the MUX native join, GroupInfo, the external commit (a `conflict` retried by libtacky, then here). */
    join: 'channel_join',
    /** Leave the group (SelfRemove). */
    leave: 'channel_leave',
    /** An owner turns MLS on (`-on 1`) or off for a channel: mls/1 in or out of its `requires` (mux update_channel). */
    enable: 'channel_enable',
    /** Ask the service to remove a leaf (`<remove reason='unvouched'/>`). */
    remove: 'channel_remove',
    /** An owner's channel setting: `history_from_members`. */
    set: 'channel_set',
    /** The user's confirmation of a `locked` channel: plaintext from then on (`lock` off), or the new group (regroup). */
    unlock: 'channel_unlock',
    /**
     * The only way to bring someone in (the user's ruling: nobody is added
     * without knowing it): a single-use room token scoped to the channel,
     * sent as a XEP-0249 invitation naming it; the invitee accepts the
     * ordinary invite row (`muc accept_invite`) and their own device joins.
     */
    invite: 'channel_invite',
    /** A voice channel's frame keys over its own MLS group (mux-mls-1 §12): polled on each groupcall <State>, no event of its own. */
    voice: 'voice_keys',
    /** The event: a channel's status changed (fields as {@link MlsChannelStatus}, plus acc and jid). */
    event: 'ChannelStatus',
    /** `mux create_channel`'s list of the features a client must have to join (a new MLS channel: [MLS1_NS]). */
    requiresArg: 'requires',
} as const;

/** What a channel is to this device. */
export type MlsChannelState =
    /** Not an MLS channel (or not known as one yet). */
    | 'off'
    /** MLS, not joined. */
    | 'none'
    /** Joining: GroupInfo read, the external commit on its way (or retried). */
    | 'joining'
    /** In, a device's OMEMO key still being fetched: sends wait. */
    | 'verifying'
    /** In the group, every leaf vouched: sending works. */
    | 'ready'
    /** Every device checks, but our own trust declines one (an unverified new device under blind trust): sends wait, nobody is reported. */
    | 'untrusted'
    /** An unvouched device in the group (or a foreign external sender): nothing is sent, the service was asked to remove it. */
    | 'compromised'
    /** Encryption turned off by the owner, or the group replaced (`lock`): nothing sent until channel_unlock. */
    | 'locked'
    /** The service removed this device (lost access, a moderator). */
    | 'removed'
    /** This device left (SelfRemove). */
    | 'left'
    /** The join failed for good; `error` says why. */
    | 'failed';

export interface MlsChannelStatus {
    jid?: string;
    state: MlsChannelState | (string & {});
    /** The epoch we joined at, -1 when not in. */
    joined_epoch?: number;
    /** The channel's device cap (`mls#max-devices`). */
    max_devices?: number;
    /** The channel's history rule (`since-join` for an MLS channel). */
    history?: string;
    /** Devices our own trust policy declines (state `untrusted`). */
    untrusted?: number;
    /** RFC 9420 epoch authenticator (hex): with `epoch`, compared out of band it shows a fork by the service. */
    authenticator?: string;
    /** Why a channel is `locked`: `off` (the owner turned encryption off) or `regroup` (its group replaced). */
    lock?: 'off' | 'regroup' | '' | (string & {});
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
    /** OMEMO's trust in it: trusted, undecided, untrusted, compromised; `own` for this device, `unknown` when the credential names nobody. */
    trust: string;
    /** The user compared its key (OMEMO verification). */
    verified?: boolean;
    /** Its credential checks against the device's OMEMO identity and its JID may view the channel. */
    vouched: boolean;
    /** Its leaf index in the group, for a removal. */
    leaf?: number;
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

/**
 * A voice channel's frame keys (`voice#e2ee` mls, §12): `none` (no frame
 * encryption: a plain channel, or no call), `waiting` (our key not out
 * yet), `partial` (some participants' keys not here: their audio is
 * silent, never in the clear; `missing` their occupant ids), `ready`.
 */
export interface MlsVoiceKeys {
    jid?: string;
    state: 'none' | 'waiting' | 'partial' | 'ready' | (string & {});
    index?: number;
    missing?: string[];
    error?: string;
}

/**
 * A compromised channel whose cause is the service itself (a commit it
 * should have forbidden): removing a device fixes nothing, only leaving or
 * joining again does. libtacky's `error` starts "The channel's service".
 */
export function serviceAtFault(st: { state?: string; error?: string } | null | undefined): boolean {
    return st?.state === 'compromised' && /^The channel's service/.test(st.error ?? '');
}

/** Whether the chat row is an MLS channel's: libtacky's `mux_mls`, or its `requires`. */
export function chatIsMls(c: Pick<ChatEntry, 'requires' | 'mux_mls'> | undefined | null): boolean {
    return !!c?.mux_mls || requiresMls(c);
}

/** The features this app knows by name: the word "Needs an app with {X}" names. */
export const FEATURE_NAMES: Readonly<Record<string, string>> = { [MLS1_NS]: 'MLS', 'https://ns.another.im/mux-megolm/0': 'Matrix encryption' };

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
export type MlsNoticeKind = 'joined' | 'enabled' | 'disabled' | 'removed' | 'left' | 'unvouched' | 'refused' | 'locked';

/**
 * The features a refusal names, or null for any other refusal: libtacky's
 * `missing_features` (mux join: the service's not-acceptable with
 * `<requires/>`) and `no_muc_face` (muc join of a channel with
 * requirements, refused locally), each the word then one feature var per
 * line; a room row's `room_error` / `room_reason` the same, or a service
 * that only says "needs a client with MLS".
 */
export function featuresOfRefusal(text: string | undefined): string[] | null {
    const lines = (text ?? '').split('\n').map((x) => x.trim());
    const word = lines[0]?.split(/[\s:]/)[0] ?? '';
    if (word === 'missing_features' || word === 'no_muc_face') return lines.slice(1).filter(Boolean);
    return /needs a client with MLS/i.test(text ?? '') ? [MLS1_NS] : null;
}

export function refusalRequires(c: Pick<ChatEntry, 'room_error' | 'room_reason'>): string[] | null {
    return featuresOfRefusal(c.room_error) ?? (c.room_error === 'not-acceptable' || /^(missing_features|no_muc_face)/.test(c.room_reason ?? '') ? featuresOfRefusal(c.room_reason) : null);
}

/** A join error whose first word says the epoch moved: tried again without a word. */
export function isConflict(why: string): boolean {
    return /^conflict\b/.test(why.trim());
}

/**
 * The epoch authenticator as the sheet shows it: its first 16 hex digits in
 * four groups of four ("a1b2 c3d4 e5f6 0718"), '' for none.
 */
export function safetyCode(authenticator: string | undefined): string {
    const hex = (authenticator ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase().slice(0, 16);
    return (hex.match(/.{1,4}/g) ?? []).join(' ');
}
