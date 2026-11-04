import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';

/*
 * Secret chats (libtacky 1.1.0, module `otr`): OTR v3 conversations with one
 * device of a contact's, kept on this device only. Each is a chat-list row
 * of its own (`kind` `secret`) beside the contact's ordinary chat, which it
 * never touches, as Telegram lists a secret chat beside the cloud one: a
 * padlock before the name, its own unread count and place in the order.
 *
 * Its `jid` is the peer's full JID, so the shape tests that read a resource
 * as a room's private message (`isPm`) leave it alone, and everything about
 * the person -- the name, the picture, the presence -- goes by `peer`, the
 * contact's bare JID. These are the plain helpers; `state/otr.ts` is the
 * session state and the verbs.
 */

/** Whether a row is a secret chat. */
export function isSecret(chat: Pick<ChatEntry, 'kind'> | null | undefined): boolean {
    return chat?.kind === 'secret';
}

/** The bare JID of a full one. */
export function bareJid(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? jid : jid.slice(0, slash);
}

/** The resource of a full JID, '' for a bare one. */
export function resourceOf(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? '' : jid.slice(slash + 1);
}

/** A secret chat's contact: the row's `peer`, else the bare part of its JID. */
export function secretPeer(chat: Pick<ChatEntry, 'jid' | 'peer'>): string {
    return chat.peer || bareJid(chat.jid);
}

/** A secret chat's device: the row's `resource`, else its JID's. */
export function secretDevice(chat: Pick<ChatEntry, 'jid' | 'resource'>): string {
    return chat.resource || resourceOf(chat.jid);
}

/**
 * The contact a row is about, for its picture and its page: a secret chat's
 * peer, any other row's own JID.
 */
export function personOf(chat: Pick<ChatEntry, 'jid' | 'peer' | 'kind'>): string {
    return isSecret(chat) ? secretPeer(chat) : chat.jid;
}

/**
 * The name a secret chat goes by: tacky's for the row, else the contact's
 * ordinary chat's, else the local part of the peer.
 */
export function secretName(chat: ChatEntry, chats: readonly ChatEntry[] = []): string {
    if (chat.name) return chat.name;
    const peer = secretPeer(chat);
    const row = chats.find((c) => c.jid === peer && (!c.acc || !chat.acc || c.acc === chat.acc));
    if (row?.name) return row.name;
    const at = peer.indexOf('@');
    return at > 0 ? peer.slice(0, at) : peer;
}

/** The row of the secret chat (`acc`, `jid`), if `jid` is one in the list. */
export function secretRow(chats: readonly ChatEntry[], acc: string, jid: string): ChatEntry | undefined {
    return chats.find((c) => c.kind === 'secret' && c.jid === jid && (!c.acc || c.acc === acc));
}

/**
 * An OTR fingerprint as OTR clients show it: 40 upper-case hex digits in five
 * groups of eight. Spaces and case in the input are forgiven; anything that
 * is not 40 hex digits comes back grouped as it is.
 */
export function otrGroups(fingerprint: string): string[] {
    const clean = (fingerprint || '').replace(/\s+/g, '').toUpperCase();
    const out: string[] = [];
    for (let i = 0; i < clean.length; i += 8) out.push(clean.slice(i, i + 8));
    return out;
}

/** A secret chat's trust in the peer's key: libtacky's three levels. */
export type OtrTrustLevel = 'untrusted' | 'smp' | 'manual';

/** Whether a trust is a verification, by SMP or by hand. */
export function isVerified(trust: string | undefined): boolean {
    return trust === 'smp' || trust === 'manual';
}

/** The lock's tone: `unverified` (yellow), `smp` (blue) or `manual` (green). */
export function lockTone(trust: string | undefined): 'unverified' | 'smp' | 'manual' {
    return trust === 'smp' ? 'smp' : trust === 'manual' ? 'manual' : 'unverified';
}

/**
 * The protocol a secret chat speaks, which colours its lock (the user,
 * 2026-11-04: "for OTR the green lock ..., for Telegram a blue lock (same
 * color as the default accent), and for Matrix the Element color"): an OTR
 * row (`kind` `secret`), a Telegram one (`mtproto`, a Telegram-style chat
 * with an XMPP contact's device among them), or Matrix's. No row is a
 * Matrix secret chat yet; when `ChatEntry.kind` learns one, its line here is
 * `matrix: 'matrix',`.
 */
export type SecretKind = 'otr' | 'telegram' | 'matrix';

const SECRET_KINDS: Readonly<Record<string, SecretKind>> = {
    secret: 'otr',
    mtproto: 'telegram',
};

/** The protocol of a secret chat's row, or null for a row that is not one. */
export function secretKind(chat: Pick<ChatEntry, 'kind'> | null | undefined): SecretKind | null {
    return (chat?.kind && SECRET_KINDS[chat.kind]) || null;
}

/** What the lock says, for its tooltip and a screen reader. */
export function lockLabel(trust: string | undefined): string {
    switch (lockTone(trust)) {
        case 'smp':
            return t('Secret chat, verified by question (SMP)');
        case 'manual':
            return t('Secret chat, verified by fingerprint');
        default:
            return t('Secret chat, not verified');
    }
}
