import { normJid } from '../protocol/jid.js';
import { sameChat, type ChatEntry } from '../protocol/model.js';

/*
 * What a text field needs to know about a JID before there is anything to
 * send: `Jid.qml`. tacky's jid.tcl stays the authority on JIDs, but asking it
 * would be a round trip per keystroke, so the sheets with a JID box answer
 * this much themselves.
 */

/**
 * Lower case and without resource or query: the form tacky stores and the
 * list keys by, so a typed resource does not open a second chat beside the
 * one already there.
 */
export function bareJid(text: string): string {
    const raw = text.trim();
    const cut = raw.search(/[/?]/);
    return normJid(cut < 0 ? raw : raw.slice(0, cut));
}

/** Enough to enable an OK button on: a localpart, an @ and a domain. A room's address, which always has a localpart. */
export function plausibleJid(jid: string): boolean {
    return /^[^@\s]+@[^@\s]+$/.test(jid);
}

/** One DNS label: letters (any script), digits and inner hyphens. */
const LABEL = /^(?!-)[\p{L}\p{N}-]{1,63}(?<!-)$/u;

/**
 * A domain-only JID (RFC 7622 allows the domainpart alone): a component,
 * a bot or a gateway such as `bot.example.org`. A name with at least one
 * dot whose last label is not all digits, `localhost`, or an IP literal;
 * a word without a dot is a name to search for, not an address.
 */
export function plausibleDomain(jid: string): boolean {
    if (jid === 'localhost') return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(jid)) return jid.split('.').every((n) => Number(n) <= 255);
    if (/^\[[0-9a-f:.]+\]$/i.test(jid)) return jid.includes(':');
    if (jid.length > 253 || !jid.includes('.')) return false;
    const labels = jid.split('.');
    return labels.every((l) => LABEL.test(l)) && !/^\d+$/.test(labels[labels.length - 1]!);
}

/** A person, bot or service to chat with: `name@domain` or a bare domain (plausibleDomain). */
export function plausiblePeer(jid: string): boolean {
    return plausibleJid(jid) || plausibleDomain(jid);
}

/**
 * The list row a history chat is on `acc`: the same JID, or the room's
 * `?join` form of it (a message's chat is the bare room, the list's row the
 * bookmark's).
 */
export function listRow(chats: readonly ChatEntry[], acc: string, jid: string): ChatEntry | undefined {
    return chats.find((c) => sameChat(c, acc, jid)) ?? chats.find((c) => sameChat(c, acc, `${jid}?join`));
}
