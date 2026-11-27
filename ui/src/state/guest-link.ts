import { DEFAULT_SERVER } from '../build-config.js';
import { certificatesByBrowser } from './certificates.js';

/*
 * A conference link opened in the browser by someone with no account
 * (the guests design, mux docs/guests.md G5): the room, its invite token,
 * and the web app's own server, where the page signs in anonymously: a
 * guest is bound to the room's own server (the user's ruling of 2026-11-23,
 * lane GLX), so a link for a room of another server is said to be another
 * server's web app's (guestServer, `foreign`).
 *
 * MUX hands out the first shape alone (the user's ruling of 2026-11-23; a
 * browser tab is its handler, state/xmpp-handler.ts, through `/i/#`); the
 * app also makes the short form from the same token where guests can use
 * it (guestWebLink, lane GL2), and reads the landing page too, so links
 * made before keep working. It comes in three shapes, all of them
 * the room and a XEP-0488 token:
 *
 * - `xmpp:ROOM?join;password=TOKEN`, in the page's fragment (the deep link
 *   the app already understands, `state/deep-link.ts`);
 * - the component's landing page, `https://<web>/i/#xmpp:…` or the same
 *   under `/m/`: the web servers send `/i/` and `/m/` to the app's root
 *   with the fragment kept (docker/web-image.nginx.conf, tools/serve.py,
 *   the dev server), the token never in a request;
 * - `https://<web>/m/ROOM/TOKEN`, the short form, sent to the root as
 *   `#xmpp:ROOM?join;password=TOKEN` the same way; read here too in case
 *   a server hands the page out at that path itself.
 */

/** The link a guest follows: the room (lower case) and its token; with `voice`, the voice channel it lands in. */
export interface GuestLink {
    room: string;
    token: string;
    /** A voice channel of the room (lower case) the link takes them straight into ("Invite to voice"). */
    voice?: string;
}

/**
 * The `xmpp:` join link of a room and token, the token percent-encoded,
 * and the voice channel it lands in as `;voice=` (an app that knows no
 * such key joins the room, XEP-0147's unknown keys being ignored).
 */
export function guestUri(link: GuestLink): string {
    return withVoice(`xmpp:${link.room}?join;password=${encodeURIComponent(link.token)}`, link.voice ?? '');
}

/** A join link with the voice channel it lands in added (`;voice=CHANNEL`); the link itself without one. */
export function withVoice(uri: string, voice: string): string {
    if (!uri || !voice) return uri;
    return `${uri}${uri.includes('?') ? ';' : '?join;'}voice=${encodeURIComponent(voice.toLowerCase())}`;
}

/** A link's voice channel when it is one of its room's service (`a.b@mux.example` for `a@mux.example`), else ''. */
export function voiceOfRoom(room: string, voice: string | undefined): string {
    const v = (voice ?? '').trim().toLowerCase();
    if (!/^[^@/\s]+@[^@/\s]+$/.test(v)) return '';
    return v.split('@')[1] === room.toLowerCase().split('@')[1] ? v : '';
}

/**
 * The short form's room and token from a location's path (`/m/ROOM/TOKEN`,
 * under any prefix the app is served at), or null.
 */
export function guestLinkOfPath(pathname: string): GuestLink | null {
    const m = /(?:^|\/)m\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
    if (!m) return null;
    try {
        const room = decodeURIComponent(m[1]!).trim().toLowerCase();
        const token = decodeURIComponent(m[2]!).trim();
        if (!/^[^@/\s]+@[^@/\s]+$/.test(room) || !token) return null;
        return { room, token };
    } catch {
        return null;
    }
}

/** The path the app is served at, the short form's `/m/ROOM/TOKEN` taken off. */
export function pathWithoutGuestLink(pathname: string): string {
    return pathname.replace(/(?:^|\/)m\/[^/]+\/[^/]+\/?$/, '/');
}

/**
 * A service's server: its domain without its first label
 * (`mux.another.im` → `another.im`), the domain itself when it has two
 * labels or fewer.
 */
export function roomServer(room: string): string {
    const domain = (room.split('@')[1] ?? room).split('/')[0]!.toLowerCase();
    const labels = domain.split('.');
    return labels.length > 2 ? labels.slice(1).join('.') : domain;
}

/**
 * The web app of a deployment the app knows by itself, by its XMPP server:
 * a fallback where a room's MUX service names none in its policy (`web`,
 * mux -web, which a service before it does not send), and, read
 * backwards, the server of a page at one of these origins (guestServer).
 * The service's own word comes first (Mux.guestLink); the app never
 * probes a server for a web client.
 */
export const WEB_APPS: Readonly<Record<string, string>> = { 'another.im': 'https://web.another.im/' };

/**
 * This page as a web app over https (the user is on it; any prefix it is
 * served at kept), else the built-in WEB_APPS entry for `server`, else ''.
 * Kept for the hosts that ask where the app itself is served.
 */
export function webAppBase(server: string, g: { location?: { protocol?: string; origin?: string; pathname?: string } } & object = globalThis): string {
    const loc = g.location;
    if (guestsHere(g) && loc?.protocol === 'https:' && loc.origin) {
        const path = pathWithoutGuestLink(loc.pathname ?? '/').replace(/(?:^|\/)i\/?$/, '/');
        return `${loc.origin}${path.slice(0, path.lastIndexOf('/') + 1) || '/'}`;
    }
    return WEB_APPS[server.toLowerCase()] ?? '';
}

/**
 * A web app's address a service names (its policy's `web`) when it may be
 * one: https, or http on this machine (a developer's server); else ''.
 * The link carries the room's token, shown, copied and shared.
 */
export function webAppOf(web: string | undefined): string {
    const text = (web ?? '').trim();
    if (!text) return '';
    try {
        const u = new URL(text);
        if (u.protocol === 'https:' && u.hostname) return text;
        if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return text;
    } catch {
        // Not an address.
    }
    return '';
}

/**
 * The browser link of a room's token: the guest page's short form,
 * `<web app>/m/ROOM/TOKEN`, which the web servers send to the app with the
 * `xmpp:` join link in the fragment (the same token works in both).
 */
export function guestWebLink(base: string, link: GuestLink): string {
    const root = base.endsWith('/') ? base : `${base}/`;
    // Into a voice channel: the landing page with the whole `xmpp:` link in
    // its fragment (`/i/#xmpp:…;voice=…`), which every web server of the app
    // already sends to the app as it is; the short form has no place for it.
    if (link.voice) return `${root}i/#${guestUri(link)}`;
    // The `@` kept as it is (a path may carry one): the link reads as the room's address.
    return `${root}m/${encodeURIComponent(link.room.toLowerCase()).replace(/%40/g, '@')}/${encodeURIComponent(link.token)}`;
}

let guestServerOverride = '';

/**
 * The mock's `?guestserver=` (boot.ts, with the mock backend alone): the
 * server guestServer names, for the guest page's screens of a server
 * without ANONYMOUS or a proof of work that fails. '' gives it back.
 */
export function overrideGuestServer(server: string): void {
    guestServerOverride = server.trim().toLowerCase();
}

/**
 * The server the guest page signs in on, anonymously: this web app's own.
 * A guest is bound to the room's own server (the user's ruling of
 * 2026-11-23), so the page takes links for rooms of this server alone and
 * says another's is for that server's web app (`foreign`). The build's
 * `VITE_GUEST_SERVER` when named; else the deployment WEB_APPS has at this
 * page's origin (web.another.im → another.im); else the server a sign-in
 * names by default (DEFAULT_SERVER). Never the link's: a link names any
 * server, and a guest's session is the web app's to give.
 */
export function guestServer(g: { location?: { origin?: string } } & object = globalThis): string {
    if (guestServerOverride) return guestServerOverride;
    const named = String(import.meta.env.VITE_GUEST_SERVER ?? '')
        .trim()
        .toLowerCase();
    if (named) return named;
    const origin = g.location?.origin;
    if (origin) for (const [server, base] of Object.entries(WEB_APPS)) if (new URL(base).origin === origin) return server;
    return DEFAULT_SERVER;
}

/** Whether this page offers guests a way in: a browser tab, never the desktop or Android app. */
export function guestsHere(g: object = globalThis): boolean {
    return certificatesByBrowser(g);
}

/**
 * Where a link for a room of another server is to be opened instead: that
 * server's web app's guest page where the app knows it (WEB_APPS), else the
 * room's `xmpp:` link, for an XMPP app.
 */
export function elsewhereLink(link: GuestLink): { web: boolean; href: string } {
    const base = WEB_APPS[roomServer(link.room)];
    return base ? { web: true, href: guestWebLink(base, link) } : { web: false, href: guestUri(link) };
}

/** What went wrong on the way in, said in one line each on the page. */
export type GuestProblem = '' | 'no-anonymous' | 'pow' | 'unreachable' | 'bad-token' | 'full' | 'closed' | 'failed' | 'foreign';

/**
 * A refused join in the room's words (`mux <JoinRefused>`'s condition and
 * application condition, else the error text): a full room is
 * `service-unavailable` (XEP-0045's occupant limit), a room closed to
 * guests `forbidden` (the room config's `guests` 0), a spent, revoked or
 * unknown token `not-authorized` (`<expired-token/>`) or `item-not-found`.
 */
export function joinProblem(condition: string, app: string, text = ''): GuestProblem {
    const c = condition.toLowerCase();
    const words = `${c} ${app} ${text}`.toLowerCase();
    if (c === 'service-unavailable' || /\bfull\b|max.?occupants/.test(words)) return 'full';
    if (c === 'forbidden' || /guests?.(closed|not allowed)/.test(words)) return 'closed';
    if (c === 'not-authorized' || c === 'item-not-found' || /expired-token|not-authorized|item-not-found|invitation/.test(words)) return 'bad-token';
    return 'failed';
}

/**
 * Whether an anonymous account's sign-in refusal (`conn <AuthError>`) is
 * the server offering no SASL ANONYMOUS: libtacky's `code` NO_ANONYMOUS
 * (since 1.3.0-rc1). Any other refusal is said as a failure to join,
 * and may be tried again.
 */
export function noAnonymous(ev: { code?: unknown }): boolean {
    return String(ev.code ?? '') === 'NO_ANONYMOUS';
}

/**
 * Whether the refusal is the guest's proof of work (the user's ruling of
 * 2026-11-23: a guest solves one before the anonymous session is
 * accepted): libtacky's `code` POW_REQUIRED or POW_REJECTED. Said as
 * "Could not verify your browser", and may be tried again.
 */
export function powRefused(ev: { code?: unknown }): boolean {
    return /^POW_(REQUIRED|REJECTED)$/.test(String(ev.code ?? ''));
}

/** The nick an anonymous account is added with before a name is typed: libtacky requires one, and the join names the guest's own. */
export const GUEST_PLACEHOLDER_NICK = 'guest';

/**
 * Where the name a guest typed is kept while its session lasts; forgotten
 * with the session (Leave, the link handed back, the tab gone, else the
 * next start), never shown again (the user, 2026-11-23: the guest's name
 * is forgotten on Leave, and the join page does not prefill it).
 */
export const GUEST_NAME_KEY = 'anotherim.guest.name';
/** The URLs a guest's session put in the attachment caches, so they go with it (at Leave, else at the next start). */
export const GUEST_CACHED_KEY = 'anotherim.guest.cached';
/** Where the guest account of a session is kept, so a tab closed mid-call has it removed at the next start. */
export const GUEST_ACCOUNT_KEY = 'anotherim.guest.account';

/** Keep the name for the session (best effort). */
export function rememberName(name: string, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
    try {
        storage?.setItem(GUEST_NAME_KEY, name);
    } catch {
        /* a private window: not kept */
    }
}

/** The session's name goes with it (best effort). */
export function forgetName(storage: Pick<Storage, 'removeItem'> | null = safeStorage()): void {
    try {
        storage?.removeItem(GUEST_NAME_KEY);
    } catch {
        /* a private window: nothing kept */
    }
}

/** The longest guest name taken: a room's nick limit is the server's, this keeps the field sane. */
export const GUEST_NAME_MAX = 48;

function safeStorage(): Storage | null {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

/**
 * The accounts that are a guest's anonymous session, this page's: no
 * first-run question, no account of the app's own (`state/guest.ts` adds
 * and drops them).
 */
const guestAccounts = new Set<string>();

export function isGuestAccount(acc: string): boolean {
    return guestAccounts.has(acc.toLowerCase());
}

export function markGuestAccount(acc: string, on: boolean): void {
    if (on) guestAccounts.add(acc.toLowerCase());
    else guestAccounts.delete(acc.toLowerCase());
}
