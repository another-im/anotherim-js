import type { ChatEntry } from './model.js';
import { roomOf } from './model.js';
import type { MuxChannel } from './generated/api.js';

/*
 * Megolm channels of MUX rooms (https://ns.another.im/mux-megolm/0; the MG
 * design: round-notes/nb/MG-DESIGN.md §3.3-§3.4, the component's
 * mux-megolm-0.md): a channel requiring it is a Matrix room on the
 * account's own gateway, made and owned by the MUX service. Its chat is
 * that room's (`matrix_jid`, libtacky's matrix module: Megolm, devices,
 * emoji verification), its row under the MUX room (`mux_megolm`,
 * `mux_channel`). This file is the ONE place that names libtacky's side --
 * the fields of the channel and the row, the verbs and their answers -- so
 * the app follows libtacky 1.3.0-rc7's schema here alone (typed locally
 * until the pin moves past it; the mock answers the same).
 */

export const MM_NS = 'https://ns.another.im/mux-megolm/0';

/** libtacky's names (module mux). */
export const MM_API = {
    module: 'mux',
    /** `-channel C -user MXID` -> "": a Matrix guest of that channel (MUX permission invite). */
    invite: 'megolm_invite',
    /** `-channel C -user MXID ?-reason R?` -> "": a Matrix guest out (MUX permission kick). */
    remove: 'megolm_remove',
    /** `-channel C` -> {@link MegolmMember}[]: the room's MUX members and Matrix guests. */
    members: 'megolm_members',
} as const;

/** What libtacky 1.3.0-rc7 adds to MuxChannel and MuxChannelInfo. */
export interface MegolmFields {
    /** The channel's requirements name {@link MM_NS}. */
    megolm?: boolean;
    /** The Matrix room's JID at the gateway (`#alias%server@gateway`), whose chat is the channel's. */
    matrix_jid?: string;
    /** `!id:server`. */
    matrix_room?: string;
    /** `#alias:server`. */
    matrix_alias?: string;
}

export type MegolmChannel = MuxChannel & MegolmFields;

/** One member of the channel's Matrix room (`MuxMegolmMember`). */
export interface MegolmMember {
    /** `@user:server`. */
    user: string;
    membership: 'join' | 'invite' | (string & {});
    /** A MUX member kept there by the room's mirror; false for a Matrix guest. */
    local?: boolean;
}

/** Whether a listed channel (or a ghost of one) is a Megolm channel. */
export function requiresMegolm(c: { requires?: readonly string[] | null; megolm?: boolean } | undefined | null): boolean {
    return !!c && (c.megolm === true || (Array.isArray(c.requires) && c.requires.includes(MM_NS)));
}

/** Whether a chat row is a Megolm channel's (its Matrix room's chat). */
export function chatIsMegolm(c: Pick<ChatEntry, 'mux_megolm' | 'mux_channel'> | undefined | null): boolean {
    return !!c?.mux_megolm;
}

/**
 * The channel a row stands for, lower case: a Megolm row's `mux_channel`,
 * else its own room JID (every other channel's chat is at its JID).
 */
export function channelOfRow(c: Pick<ChatEntry, 'jid' | 'mux_channel'>): string {
    return roomOf(c.mux_channel || c.jid).toLowerCase();
}

/** A Matrix user id as the spec has it: `@localpart:server`, no blanks, at most 255 characters. */
export function validMxid(s: string): boolean {
    const v = s.trim();
    return v.length <= 255 && /^@[a-z0-9._=\-/+]+:[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i.test(v);
}

/** What the user typed as an MXID, tidied: a leading `@` added to `user:server`. */
export function mxidInput(s: string): string {
    const v = s.trim();
    return v && !v.startsWith('@') && v.includes(':') ? `@${v}` : v;
}

/** The Matrix server a gateway room JID names (`#x%server@gw` or `!x%server@gw`), lower case; '' for another shape. */
export function matrixServerOf(m: string | undefined): string {
    const node = (m ?? '').split('/')[0]!.split('@')[0] ?? '';
    const hit = /^[#!][^%]+%([^%]+)$/.exec(node);
    return hit ? hit[1]!.toLowerCase() : '';
}

/** The pseudo-feature {@link missingMegolm} names for a room on another Matrix server than ours. */
export const MM_ELSEWHERE = `${MM_NS}#elsewhere`;

/**
 * Why this device cannot use a Megolm channel: [] when it can, else
 * [{@link MM_NS}] (no Matrix device here: the build, the setting, or not
 * registered yet) or [{@link MM_ELSEWHERE}] (its room is not of our Matrix
 * server, or the channel names none). `device` undefined (not read yet)
 * counts as had, so nothing blinks. libtacky's own check (mux Missing) also
 * wants the room at our own gateway; a row libtacky made for the room
 * (`have`) settles it.
 */
export function missingMegolm(c: MegolmFields, o: { device: boolean | undefined; server: string; have: boolean }): string[] {
    if (o.have) return [];
    if (o.device === false) return [MM_NS];
    const at = matrixServerOf(c.matrix_jid);
    if (!at || (o.server && at !== o.server.toLowerCase())) return [MM_ELSEWHERE];
    return [];
}
