import type { ChatEntry } from './model.js';
import type { MatrixDevice, MatrixMember } from './generated/api.js';
import { unescapeNode } from './jid.js';

/*
 * megolm/0 (https://ns.another.im/megolm/0, libtacky's
 * docs/protocol/megolm-0.md): one Megolm protocol for 1:1 chats, XEP-0045
 * rooms, MUX channels and, through a Matrix gateway, Matrix chats. libtacky's
 * module keeps the name `matrix`. This file is the one place that names
 * what the app expects of libtacky's side beyond the pinned schema -- the
 * fields read behind a presence check, so the app works before they land
 * and picks them up once they do:
 *
 *  - `MatrixDevice.omemo_device` and `MatrixDevice.bound`: the OMEMO device
 *    a Megolm device says it is (§8.3), and whether libtacky checked both
 *    signatures; only then are the two one row;
 *  - `OmemoTrust.megolm_device`: the same binding seen from the OMEMO side;
 *  - `MatrixMember.jid`: a member's bare JID (an XMPP account's);
 *  - `MatrixChatEntry.gateway`: the chat is at a Matrix gateway (§10)
 *    rather than between XMPP accounts.
 */

export const MEGOLM_NS = 'https://ns.another.im/megolm/0';

/** A Megolm device's OMEMO binding: the OMEMO device id when libtacky reports the two bound, else 0. */
export function boundOmemo(d: MatrixDevice): number {
    const r = d as MatrixDevice & { bound?: unknown; omemo_device?: unknown };
    if (r.bound !== true && r.bound !== 1 && r.bound !== '1') return 0;
    const n = Number(r.omemo_device);
    return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * A member's bare JID: libtacky's `jid` when it gives one; else, for an
 * XMPP account's user id `@l:d` with nothing escaped in it, `l@d` -- for
 * finding their name and OMEMO keys to show, never to decide anything by.
 * '' for a Matrix user at a gateway or an id that does not read back.
 */
export function memberJid(m: Pick<MatrixMember, 'mxid'> & { jid?: unknown }): string {
    if (typeof m.jid === 'string' && m.jid) return m.jid;
    const hit = /^@([a-z0-9._\-/+]+):([a-z0-9.-]+)$/.exec(m.mxid);
    return hit ? `${hit[1]}@${hit[2]}` : '';
}

/**
 * Whether a chat row is at a Matrix gateway (a Matrix user or room),
 * rather than a Megolm chat between XMPP accounts: libtacky's
 * `matrix.gateway` when it says, else the JID's shape -- `u%srv@G`, a room
 * `!id%srv@G` or `#alias%srv@G`.
 * Before megolm/0 every row with `matrix` was one.
 */
export function rowAtGateway(chat: Pick<ChatEntry, 'jid' | 'matrix'>): boolean {
    const m = chat.matrix as ({ gateway?: unknown } & object) | undefined;
    if (!m) return false;
    if (typeof m.gateway === 'boolean') return m.gateway;
    return gatewayShaped(chat.jid);
}

/** Whether a JID has a Matrix gateway's shape: a node `u%srv`, `!id%srv` or `#alias%srv`. */
export function gatewayShaped(jid: string): boolean {
    const bare = jid.replace(/\?join$/, '').split('/')[0] ?? '';
    const at = bare.indexOf('@');
    if (at <= 0) return false;
    const node = unescapeNode(bare.slice(0, at));
    return node.lastIndexOf('%') > 0;
}

/**
 * Whether a row is a Megolm chat as the row alone says: encrypted with
 * Megolm (any chat), or a Matrix chat at a gateway, encrypted or not.
 */
export function rowIsMegolm(chat: Pick<ChatEntry, 'jid' | 'matrix'>): boolean {
    return !!chat.matrix && (chat.matrix.encrypted === true || rowAtGateway(chat));
}

/** Whether a MUX channel (listed, or a row's ghost) is in Megolm mode: it requires megolm/0 (megolm-0 §5.2), fixed at creation. */
export function megolmMode(c: { requires?: readonly string[] | null } | undefined | null): boolean {
    return !!c && Array.isArray(c.requires) && c.requires.includes(MEGOLM_NS);
}
