import type { ChatEntry } from './model.js';
import type { MatrixDevice, MatrixMember, MatrixOwnKeys } from './generated/api.js';

/*
 * megolm/0 (https://ns.another.im/megolm/0, libtacky's
 * docs/protocol/megolm-0.md): one Megolm protocol for 1:1 chats, XEP-0045
 * rooms, MUX channels and, through a Matrix gateway, Matrix chats.
 * libtacky's module keeps the name `matrix`; these are the few readings
 * of its fields the views share.
 */

export const MEGOLM_NS = 'https://ns.another.im/megolm/0';

/** A Megolm device's OMEMO binding (§8.3): the OMEMO device id when libtacky reports the two bound, else 0. */
export function boundOmemo(d: Pick<MatrixDevice, 'bound' | 'omemo_device'>): number {
    return d.bound === true && Number.isInteger(d.omemo_device) && (d.omemo_device ?? 0) > 0 ? d.omemo_device! : 0;
}

/**
 * A member's devices that are still theirs: one gone from their node
 * (`gone`, megolm-0 §2.3) is kept and shown, but gets no key and can be
 * verified with nobody.
 */
export function liveDevices<D extends Pick<MatrixDevice, 'gone'>>(m: { devices: readonly D[] }): D[] {
    return m.devices.filter((d) => !d.gone);
}

/** A member's bare JID as libtacky names it (`MatrixMember.jid`); '' for a Matrix user at a gateway, or one this device never met. */
export function memberJid(m: Pick<MatrixMember, 'jid'>): string {
    return m.jid ?? '';
}

/** Whether a chat row is at a Matrix gateway (a Matrix user or room, `ChatEntry.matrix.gateway`), rather than a Megolm chat between XMPP accounts. */
export function rowAtGateway(chat: Pick<ChatEntry, 'matrix'>): boolean {
    return chat.matrix?.gateway === true;
}

/** Whether a row is a Megolm chat as the row alone says: encrypted with Megolm (any chat), or a Matrix chat at a gateway, encrypted or not. */
export function rowIsMegolm(chat: Pick<ChatEntry, 'matrix'>): boolean {
    return !!chat.matrix && (chat.matrix.encrypted === true || rowAtGateway(chat));
}

/** Whether a MUX channel (listed, or a row's ghost) is in Megolm mode: it requires megolm/0 (megolm-0 §5.2), fixed at creation. */
export function megolmMode(c: { requires?: readonly string[] | null } | undefined | null): boolean {
    return !!c && Array.isArray(c.requires) && c.requires.includes(MEGOLM_NS);
}

/**
 * Why libtacky would not turn a chat Megolm (`matrix state`'s `reason`,
 * `set_encrypted`'s refusal), as one of its words: no_devices,
 * anonymous_room, open_room, unknown_room, no_members, no_user; '' for
 * none. Read off the word itself or the end of libtacky's sentence ("…
 * cannot be a Megolm chat: no_devices", "Encryption could not be turned
 * on: no_devices").
 */
export function megolmReason(v: string): string {
    const m = /(?:^|:\s*)(no_devices|anonymous_room|open_room|unknown_room|no_members|no_user)\s*$/.exec(v);
    return m ? m[1]! : '';
}

/**
 * This device's cross-signing as libtacky says it (`MatrixOwnKeys.cross_signing`,
 * `matrix <CrossSigning> -state`): `ready` (the account's keys are here),
 * `waiting` (asked of the account's other devices), `unavailable` (the
 * account has cross-signing keys and no device of it gave them here in
 * time: they may still come; a reset, on the user's press only, makes new
 * ones); '' while not said.
 */
export type CrossSigning = 'ready' | 'waiting' | 'unavailable' | '';

/** A cross-signing word off the wire; '' for anything else. */
export function crossSigningWord(v: unknown): CrossSigning {
    return v === 'ready' || v === 'waiting' || v === 'unavailable' ? v : '';
}

/** `cross_signing` of an own_keys answer; '' for none. */
export function ownCrossSigning(k: Pick<MatrixOwnKeys, 'cross_signing'> | null | undefined): CrossSigning {
    return crossSigningWord(k?.cross_signing);
}

/**
 * A member with what libtacky says of the user themself (MatrixMember's
 * `identity` and `master_key`, after 1.5-rc9); both absent from one that
 * does not say it. `changed`: their master key is another than the one
 * verified, and none of their devices gets a room key until the user
 * verifies them again or takes the new one (`accept_identity`).
 */
export interface MatrixPerson extends MatrixMember {
    identity?: 'verified' | 'changed' | 'unverified';
    master_key?: string;
}

/** Whether the member's identity changed since it was verified, and waits for the user. */
export function identityChanged(m: MatrixPerson): boolean {
    return m.identity === 'changed';
}

/** A Matrix key as Element shows it for comparison: base64 in groups of four. */
export function matrixKeyGroups(b64: string): string {
    return (b64.match(/.{1,4}/g) ?? []).join(' ');
}
