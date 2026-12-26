/*
 * `xmpp:` URIs (RFC 5122, XEP-0147): the shape of an invitation link and of
 * a sign-in code, read on this side before anything is sent to the backend.
 *
 * tacky's jid.tcl stays the authority on JIDs; what is done here is only
 * enough to tell a link apart from junk, to find the action and its
 * key=value pairs, and to hand the parts on in a form the UI can act on.
 */

import { normJid } from './jid.js';

export interface XmppUri {
    /** The JID the URI addresses, its localpart and domain lower-cased (`normJid`). */
    jid: string;
    /** The query type: the first word of the query, '' when there is none. */
    action: string;
    /** The `key=value` pairs after the action, percent-decoded; a bare key is ''. */
    params: Record<string, string>;
}

/** A XEP-0379 invitation: `xmpp:inviter@host?roster;preauth=TOKEN`. */
export interface InvitationUri {
    jid: string;
    token: string;
}

/**
 * The device-link shape: `xmpp:me@host?login;token=…;ua=…;mech=…[;ws=…]`.
 *
 * Not a registered XEP-0147 query type. It is this application's own: a
 * signed-in device shows it as a QR code, and the one scanning signs in with
 * the FAST token (XEP-0484) it carries, under the same user agent id and
 * mechanism, without a password ever crossing. `ws` is the WebSocket URL a
 * browser needs to reach the server, since it has no socket of its own.
 */
export interface DeviceLoginUri {
    jid: string;
    token: string;
    ua: string;
    mech: string;
    ws?: string;
    /**
     * How the showing device reaches the server: tor, i2p, proxy, or a later
     * version's word (libtacky 1.5). Absent for directly, and from an older
     * app, which does not say.
     */
    way?: string;
}

/**
 * Split an `xmpp:` URI into JID, action and parameters, or `null` when the
 * text is not one.
 *
 * Accepted: `xmpp:jid`, `xmpp:jid?action`, `xmpp:jid?action;k=v;k2=v2`, and
 * the authority form `xmpp://me@host/jid?…`, whose authority names the
 * account to act from and is dropped here -- a first run has none to match
 * it against. Percent-encoding is undone in the JID and in every value; a
 * malformed escape makes the whole thing junk rather than a JID with a
 * stray `%` in it. The fragment, if any, is ignored as XEP-0147 says.
 */
export function parseXmppUri(text: string): XmppUri | null {
    const trimmed = text.trim();
    if (!/^xmpp:/i.test(trimmed)) return null;
    let rest = trimmed.slice('xmpp:'.length);
    const hash = rest.indexOf('#');
    if (hash >= 0) rest = rest.slice(0, hash);
    if (rest.startsWith('//')) {
        // xmpp://authority/path -- the path is the target.
        const slash = rest.indexOf('/', 2);
        if (slash < 0) return null;
        rest = rest.slice(slash + 1);
    }
    const q = rest.indexOf('?');
    const rawJid = q < 0 ? rest : rest.slice(0, q);
    const query = q < 0 ? '' : rest.slice(q + 1);
    const jid = normaliseJid(decode(rawJid));
    if (jid === null) return null;

    const params: Record<string, string> = {};
    let action = '';
    if (query) {
        let [head, ...pairs] = query.split(';');
        // A query with no type, only pairs: the shape Conversations and Dino
        // give a key's QR code (`xmpp:jid?omemo-sid-123=<fingerprint>`).
        if (head?.includes('=')) {
            pairs = [head, ...pairs];
            head = '';
        }
        const decoded = decode(head ?? '');
        // A query type is a plain word (XEP-0147 §3); anything else is not a URI we know.
        if (decoded === null || !/^[a-z0-9_-]*$/i.test(decoded)) return null;
        action = decoded;
        for (const pair of pairs) {
            if (!pair) continue;
            const eq = pair.indexOf('=');
            const key = decode(eq < 0 ? pair : pair.slice(0, eq));
            const value = decode(eq < 0 ? '' : pair.slice(eq + 1));
            if (key === null || value === null || !key) return null;
            params[key] = value;
        }
    }
    return { jid, action, params };
}

/** The invitation an `xmpp:` URI carries, or `null` when it is not one. */
export function invitationFromUri(text: string): InvitationUri | null {
    const uri = parseXmppUri(text);
    if (!uri || uri.action !== 'roster') return null;
    const token = uri.params.preauth ?? '';
    // An invitation names a person, not a server, and always brings a token.
    if (!token || !uri.jid.includes('@')) return null;
    return { jid: uri.jid, token };
}

/** An invitation to make an account: XEP-0445's `?register;preauth=`, or a contact's `?roster;preauth=;ibr=y`. */
export interface AccountInvitation {
    /** The server the token opens. */
    host: string;
    token: string;
    /** The name the invitation is for (XEP-0401), when it is for one. */
    user?: string;
    /** Who invites, a contact after the sign-up (`ibr=y`). */
    inviter?: string;
}

/** The invitation to make an account an `xmpp:` URI carries, or `null` when it is not one. */
export function accountInvitationFromUri(text: string): AccountInvitation | null {
    const uri = parseXmppUri(text);
    const token = uri?.params.preauth ?? '';
    // What libtacky takes for a token (account.tcl).
    if (!uri || !token || token.length > 1024 || /[\s\p{Cc}]/u.test(token)) return null;
    const bare = uri.jid.split('/')[0]!;
    const at = bare.indexOf('@');
    const host = bare.slice(at + 1);
    if (uri.action === 'register') return at < 0 ? { host, token } : { host, token, user: bare.slice(0, at) };
    if (uri.action === 'roster' && at > 0 && /^y$/i.test(uri.params.ibr ?? '')) return { host, token, inviter: bare };
    return null;
}

/** The device sign-in an `xmpp:` URI carries, or `null` when it is not one. */
export function deviceLoginFromUri(text: string): DeviceLoginUri | null {
    const uri = parseXmppUri(text);
    if (!uri || uri.action !== 'login') return null;
    const { token = '', ua = '', mech = '', ws, way } = uri.params;
    if (!token || !ua || !mech || !uri.jid.includes('@')) return null;
    const out: DeviceLoginUri = { jid: uri.jid, token, ua, mech };
    if (ws) out.ws = ws;
    if (way) out.way = way;
    return out;
}

/**
 * The host a device link's `ws` endpoint names when it is neither the
 * JID's own domain nor a subdomain of it; '' when it is, or when the link
 * names no endpoint. libtacky connects a linked account to that endpoint,
 * so a question about a link from elsewhere must name it. An endpoint
 * that is no URL is named as written.
 */
export function foreignLoginHost(login: Pick<DeviceLoginUri, 'jid' | 'ws'>): string {
    if (!login.ws) return '';
    const domain = jidDomain(login.jid);
    let host: string;
    try {
        host = new URL(login.ws).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
        return login.ws;
    }
    if (!host) return login.ws;
    if (domain && (host === domain || host.endsWith(`.${domain}`))) return '';
    return host;
}

/** The domain of a JID, lower case, without a resource or a trailing dot. */
export function jidDomain(jid: string): string {
    const bare = jid.split('/')[0]!;
    const at = bare.lastIndexOf('@');
    return (at < 0 ? bare : bare.slice(at + 1)).toLowerCase().replace(/\.$/, '');
}

/**
 * The device-link URI for a sign-in, the shape `deviceLoginFromUri` reads
 * and the backend's `LoginUri build` writes: every value percent-encoded,
 * since a token is base64 and carries `+`, `/` and `=`; `ws` left out when
 * empty. The mock backend mints its codes with this, and the shell rebuilds
 * one from a scanned code's parts when it was not handed the text itself.
 */
export function deviceLoginUri(login: DeviceLoginUri): string {
    let uri = `xmpp:${encodeURIComponent(login.jid)}?login`;
    const pairs: Array<[string, string | undefined]> = [
        ['token', login.token],
        ['ua', login.ua],
        ['mech', login.mech],
        ['ws', login.ws],
        ['way', login.way],
    ];
    for (const [key, value] of pairs) {
        if (value) uri += `;${key}=${encodeURIComponent(value)}`;
    }
    return uri;
}

/**
 * `decodeURIComponent` that answers `null` to a broken escape instead of
 * throwing. It is tacky's `::tacky::UriDecode` (roster.tcl) on this side:
 * each %XX is its byte and the bytes are UTF-8, a `+` stays a `+` (a base64
 * token carries them unescaped; this is not form decoding), a backslash is
 * a backslash, and a `%` without two hex digits or bytes that are not UTF-8
 * make the text junk rather than a guess.
 */
function decode(s: string): string | null {
    try {
        return decodeURIComponent(s);
    } catch {
        return null;
    }
}

/**
 * The localpart and the domain lower-cased, the resource left alone: both
 * are case-insensitive (RFC 7622, `normJid`), so a link to `Bob@Example.org`
 * opens the chat with `bob@example.org` rather than a second one beside it.
 */
function normaliseJid(jid: string | null): string | null {
    if (jid === null) return null;
    if (!jid || /[\s]/.test(jid)) return null;
    // The resource is everything after the first slash and may hold an @
    // of its own (RFC 7622 §3.1); the localpart ends at the bare part's @.
    const slash = jid.indexOf('/');
    const at = jid.slice(0, slash < 0 ? undefined : slash).indexOf('@');
    const localpart = at < 0 ? '' : jid.slice(0, at + 1);
    const domain = jid.slice(at + 1, slash < 0 ? undefined : slash);
    const resource = slash < 0 ? '' : jid.slice(slash);
    // An @ with nothing before or after it, or a domain that is only a dot
    // or a port, is not an address anyone could be reached at.
    if (!domain || at === 0 || !/^[^@/]+$/.test(domain)) return null;
    return normJid(localpart + domain) + resource;
}
