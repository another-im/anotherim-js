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
    /** `muc2 create_channel`'s flag for a new MLS channel. */
    createFlag: 'mls',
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

/** Whether the chat row is an MLS channel's (libtacky's flag on the row). */
export function chatIsMls(c: Pick<ChatEntry, 'muc2_mls'> | undefined | null): boolean {
    return !!c?.muc2_mls;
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

/** A service refusal of a XEP-0045 join to an MLS channel (§9). */
export function isMlsRefusal(condition: string | undefined, text: string | undefined): boolean {
    return condition === 'not-acceptable' && /needs a client with MLS/i.test(text ?? '');
}

/** A join error whose first word says the epoch moved: tried again without a word. */
export function isConflict(why: string): boolean {
    return /^conflict\b/.test(why.trim());
}
