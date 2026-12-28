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

/** The resource of a full JID, '' for a bare one. */
export function resourceOf(jid: string): string {
    const slash = jid.indexOf('/');
    return slash < 0 ? '' : jid.slice(slash + 1);
}

/** An account's server: the part after the first `@`, the whole for a bare domain. */
export function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

/** Whether `jid` is the account's own server itself: its bare domain, no address on it, no resource, no subdomain. */
export function isOwnServer(acc: string, jid: string): boolean {
    return acc.includes('@') && normJid(jid) === normJid(domainOf(acc.split('/')[0]!));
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

/** XEP-0106's ten escapes, `\40` for `@` and the rest, by their hex. */
const ESCAPES: Record<string, string> = {
    '20': ' ',
    '22': '"',
    '26': '&',
    '27': "'",
    '2f': '/',
    '3a': ':',
    '3c': '<',
    '3e': '>',
    '40': '@',
    '5c': '\\',
};

/** A localpart with XEP-0106's escapes undone (`bob\40example.org` is `bob@example.org`); any other backslash stays. */
export function unescapeNode(node: string): string {
    return node.replace(/\\([0-9a-fA-F]{2})/g, (all, hex: string) => ESCAPES[hex.toLowerCase()] ?? all);
}

/** A localpart with XEP-0106's escapes made; a backslash only where it would read as one of them (its section 4.2). */
export function escapeNode(node: string): string {
    return node.replace(/\\(?=20|22|26|27|2f|3a|3c|3e|40|5c)/gi, '\\5c').replace(/[ "&'/:<>@]/g, (c) => `\\${c.charCodeAt(0).toString(16)}`);
}

/**
 * A JID as a person reads it: the localpart unescaped (XEP-0106), the domain,
 * resource and a room's `?join` as they are. A gateway's contact
 * `bob\40example.org@delta.example` reads `bob@example.org@delta.example`.
 * For showing only: every protocol use, key and copy keeps the JID itself.
 */
export function shownJid(jid: string): string {
    const slash = jid.indexOf('/');
    const bare = slash < 0 ? jid : jid.slice(0, slash);
    const at = bare.lastIndexOf('@');
    if (at <= 0 || !bare.includes('\\')) return jid;
    return unescapeNode(bare.slice(0, at)) + jid.slice(at);
}

/**
 * A JID's domain as DNS spells it (`xn--…`) where it is not plain ASCII, ''
 * where it is: beside the address wherever the person decides about it,
 * since letters of another alphabet can look like the ones they know.
 */
export function asciiDomain(jid: string): string {
    const slash = jid.indexOf('/');
    const bare = slash < 0 ? jid : jid.slice(0, slash);
    const domain = bare.slice(bare.lastIndexOf('@') + 1);
    if (!/[^\x20-\x7e]/.test(domain)) return '';
    try {
        return new URL(`https://${domain}`).hostname;
    } catch {
        return '';
    }
}

/** `shownJid` for a question about the address: "ann@пример.рф (xn--e1afmkfd.xn--p1ai)". */
export function spelledJid(jid: string): string {
    const ascii = asciiDomain(jid);
    return ascii ? `${shownJid(jid)} (${ascii})` : shownJid(jid);
}
