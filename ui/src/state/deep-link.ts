import { normJid } from '../protocol/jid.js';
import { deviceLoginFromUri, invitationFromUri, parseXmppUri, type DeviceLoginUri } from '../protocol/xmpp-uri.js';
import { linkTaken } from './boot-failure.js';
import { parseMailInvite } from './chatmail.js';
import { guestLinkOfPath, guestUri, pathWithoutGuestLink, voiceOfRoom } from './guest-link.js';
import { isTg, parseTelegramLink } from './telegram-link.js';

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
 * so a reload does not do it twice. A start that fails puts it back
 * (state/boot-failure.ts), so the reload after it does.
 */

/**
 * What the link asks for, by XEP-0147 query type:
 *
 * - `login`: this app's device sign-in code;
 * - `invite`: a XEP-0379 invitation (`?roster;preauth=`), accepted as one;
 * - `join`: `?join`, a room, with its `password` when the link has one;
 * - `chat`: no query or `?message`, a chat to open, its `body` put in the
 *   field when the field is empty;
 * - `contact`: `?roster` or `?subscribe` without a token, a contact to add,
 *   with the `name` the link suggests;
 * - `room-invite`: `?invite;jid=`, someone to invite into the room;
 * - `register`: `?register`, an account to create on the link's server, with
 *   the invitation's token where the link has one (state/account-invite.ts
 *   keeps it);
 * - `verify`: OMEMO keys as Conversations and Dino put them in a code
 *   (`?omemo-sid-<device>=<fingerprint>`), to verify against the contact's;
 * - `mail-invite`: no `xmpp:` URI but a Delta Chat invite (`OPENPGP4FPR:…` or
 *   its https link), clicked in a message (state/links.ts `takes`);
 * - `telegram`: a t.me address or a `tg:` URI, clicked in a message or
 *   handed over by the system; telegram-open.ts follows it.
 */
export type DeepLink =
    | { kind: 'login'; uri: string; login: DeviceLoginUri }
    | { kind: 'invite'; uri: string }
    | { kind: 'join'; uri: string; jid: string; password?: string; voice?: string }
    | { kind: 'chat'; uri: string; jid: string; body?: string }
    | { kind: 'contact'; uri: string; jid: string; name?: string }
    | { kind: 'room-invite'; uri: string; jid: string; to: string }
    | { kind: 'register'; uri: string; host: string; user?: string }
    | { kind: 'verify'; uri: string; jid: string; keys: number }
    | { kind: 'mail-invite'; uri: string }
    | { kind: 'telegram'; uri: string }
    | { kind: 'unknown'; uri: string }
    | { kind: 'no-room'; uri: string };

/**
 * The `xmpp:` URI a location's hash carries, or null when it carries none.
 * A browser keeps the fragment as typed. A fragment that is a URI already
 * (`#xmpp:room?join;password=s%3Bcret`) is taken as it is: its escapes are
 * the URI's own, undone per part only once the query is split on `;`
 * (RFC 5122, `parseXmppUri`), so an escaped `;`, `=`, `&` or `%` in a
 * password stays in it. A fragment that is the whole URI encoded as one
 * (`#xmpp%3Aroom%3Fjoin...`) is decoded once, which gives that URI back.
 */
export function uriFromHash(hash: string): string | null {
    let text = (hash.startsWith('#') ? hash.slice(1) : hash).trim();
    if (!/^xmpp:/i.test(text)) {
        try {
            text = decodeURIComponent(text).trim();
        } catch {
            return null;
        }
    }
    return /^xmpp:/i.test(text) ? text : null;
}

/**
 * The link in a pasted or scanned text: an `xmpp:` URI as it is, or the one
 * in the fragment of a web address (`https://web.example/i/#xmpp%3A…`).
 */
export function uriInText(text: string): string {
    const typed = text.trim();
    const hash = /^https?:/i.test(typed) ? typed.indexOf('#') : -1;
    return (hash < 0 ? null : uriFromHash(typed.slice(hash))) ?? typed;
}

/** What to do with the URI, by XEP-0147 query type. */
export function classify(uri: string): DeepLink {
    if (parseMailInvite(uri)) return { kind: 'mail-invite', uri };
    if (isTg(uri) || parseTelegramLink(uri)) return { kind: 'telegram', uri };
    const login = deviceLoginFromUri(uri);
    if (login) return { kind: 'login', uri, login };
    if (invitationFromUri(uri)) return { kind: 'invite', uri };
    const parsed = parseXmppUri(uri);
    if (!parsed) return { kind: 'unknown', uri };
    const p = parsed.params;
    const bare = parsed.jid.split('/')[0]!;
    const keys = Object.keys(p).filter((k) => /^omemo-sid-\d+$/i.test(k) && /^[0-9a-f\s]+$/i.test(p[k]!)).length;
    if (keys && parsed.jid.includes('@')) return { kind: 'verify', uri, jid: bare, keys };
    switch (parsed.action) {
        case 'join':
            return { kind: 'join', uri, jid: bare, ...(p.password ? { password: p.password } : {}), ...(voiceOfRoom(bare, p.voice) ? { voice: voiceOfRoom(bare, p.voice) } : {}) };
        case '':
        case 'message':
            return { kind: 'chat', uri, jid: bare, ...(p.body ? { body: p.body } : {}) };
        case 'roster':
        case 'subscribe':
            if (!parsed.jid.includes('@')) return { kind: 'unknown', uri };
            return { kind: 'contact', uri, jid: bare, ...(p.name ? { name: p.name } : {}) };
        case 'invite': {
            const to = (p.jid ?? '').trim();
            if (!/^[^@/\s]+@[^@/\s]+$/.test(to)) return { kind: 'unknown', uri };
            return { kind: 'room-invite', uri, jid: bare, to: normJid(to) };
        }
        case 'register': {
            const at = bare.indexOf('@');
            return at < 0 ? { kind: 'register', uri, host: bare } : { kind: 'register', uri, host: bare.slice(at + 1), user: bare.slice(0, at) };
        }
        default:
            return { kind: 'unknown', uri };
    }
}

/**
 * The `xmpp:` join link a location's path carries in the guests' short form
 * (`/m/ROOM/TOKEN`, state/guest-link.ts), or null. The web servers send that
 * path to the app's root with the link in the fragment; a server that hands
 * the page out at the path itself is read here.
 */
export function uriFromPath(pathname: string): string | null {
    const link = guestLinkOfPath(pathname);
    return link ? guestUri(link) : null;
}

/** Take the deep link out of the location: what it was, and the hash (or the short form's path) gone. */
export function takeDeepLink(loc: Location = location, hist: History = history): DeepLink | null {
    // A conference link's short form with the room left out (`/m/TOKEN`,
    // which the web servers send here as `#m/TOKEN`): nothing to join, and said so.
    if (/^#m\/[^/]*$/.test(loc.hash)) {
        linkTaken(loc);
        hist.replaceState(null, '', loc.pathname + loc.search);
        return { kind: 'no-room', uri: loc.hash.slice(1) };
    }
    const uri = uriFromHash(loc.hash) ?? uriFromPath(loc.pathname);
    if (!uri) return null;
    linkTaken(loc);
    hist.replaceState(null, '', pathWithoutGuestLink(loc.pathname) + loc.search);
    return classify(uri);
}
