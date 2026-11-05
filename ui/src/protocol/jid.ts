/**
 * One address, one spelling (RFC 7622): the localpart (PRECIS
 * UsernameCaseMapped) and the domain are case-insensitive, only the
 * resource is case-sensitive. `Ann@Example.org` and `ann@example.org` are
 * one account and one chat, so whatever the app takes from a person or a
 * link -- the sign-in field, Add contact, an `xmpp:` URI, a chat opened by
 * its address -- goes through `normJid` before it reaches libtacky or a
 * key, and nothing in the app depends on the case it was typed in.
 *
 * tacky's jid.tcl stays the authority (`jid norm`, which libtacky applies
 * on entry from 1.2.0); this is its case rule only, with no stringprep.
 */

/**
 * The JID with its localpart and domain lower-cased and a resource (a room
 * PM's nick, a device) kept as given. A room's `?join` mark is lower case
 * already and stays.
 */
export function normJid(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? jid.toLowerCase() : jid.slice(0, slash).toLowerCase() + jid.slice(slash);
}

/** Whether two JIDs are one address once normalised (`normJid`). */
export function sameJid(a: string, b: string): boolean {
    return a === b || normJid(a) === normJid(b);
}

/**
 * The spelling `known` has for `jid` -- the account list's, a chat row's --
 * else `jid` normalised: what a caller passes on so that an address typed
 * with capitals lands on the account or chat already there.
 */
export function knownSpelling(known: Iterable<string>, jid: string): string {
    for (const k of known) if (sameJid(k, jid)) return k;
    return normJid(jid);
}
