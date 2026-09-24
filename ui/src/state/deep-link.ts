import { deviceLoginFromUri, invitationFromUri, parseXmppUri, type DeviceLoginUri } from '../protocol/xmpp-uri.js';

/**
 * The page's deep link: `https://<domain>/app#xmpp:<jid>?<query>`.
 *
 * The website beside the app (another-website, served by the rig at the
 * domain's root with the app under `/app`) links into the app this way, and
 * so can anything else that has an `xmpp:` URI and a browser: a room to
 * join, a contact to write to, an invitation (XEP-0379) or a device-link
 * code (§10.59) to sign in with. The fragment never reaches the server,
 * which is the point of carrying it there rather than in the query.
 *
 * `uriFromHash` reads it; `classify` says what the app should do with it,
 * in the shell's terms; the shell drops the fragment once it has taken it,
 * so a reload does not do it twice.
 */

/** What the fragment asks for. */
export type DeepLink =
    | { kind: 'login'; uri: string; login: DeviceLoginUri }
    | { kind: 'invite'; uri: string }
    | { kind: 'join'; uri: string; jid: string }
    | { kind: 'chat'; uri: string; jid: string }
    | { kind: 'unknown'; uri: string };

/** The `xmpp:` URI a location's hash carries, decoded, or null when it carries none. */
export function uriFromHash(hash: string): string | null {
    let text = hash.startsWith('#') ? hash.slice(1) : hash;
    // A browser keeps the fragment as typed; a link may have encoded the
    // colon and the query, so decode once (never more: a percent sign in a
    // password stays a percent sign).
    try {
        text = decodeURIComponent(text);
    } catch {
        return null;
    }
    text = text.trim();
    return /^xmpp:/i.test(text) ? text : null;
}

/** What to do with the URI, by XEP-0147 query type. */
export function classify(uri: string): DeepLink {
    const login = deviceLoginFromUri(uri);
    if (login) return { kind: 'login', uri, login };
    if (invitationFromUri(uri)) return { kind: 'invite', uri };
    const parsed = parseXmppUri(uri);
    if (!parsed) return { kind: 'unknown', uri };
    switch (parsed.action) {
        case 'join':
            return { kind: 'join', uri, jid: parsed.jid };
        case '':
        case 'message':
            return { kind: 'chat', uri, jid: parsed.jid };
        default:
            return { kind: 'unknown', uri };
    }
}

/** Take the deep link out of the location: what it was, and the hash gone. */
export function takeDeepLink(loc: Location = location, hist: History = history): DeepLink | null {
    const uri = uriFromHash(loc.hash);
    if (!uri) return null;
    hist.replaceState(null, '', loc.pathname + loc.search);
    return classify(uri);
}
