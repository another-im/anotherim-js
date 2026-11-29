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
