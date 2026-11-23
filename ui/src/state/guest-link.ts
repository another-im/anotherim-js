import { certificatesByBrowser } from './certificates.js';

/*
 * A conference link opened in the browser by someone with no account
 * (the guests design, mux docs/guests.md G5): the room, its invite token,
 * and the room's own server, where the page signs in anonymously.
 *
 * The app makes only the first shape (invite links are `xmpp:` URIs, the
 * user's ruling of 2026-11-23; a browser tab is their handler,
 * state/xmpp-handler.ts, through `/i/#`), and still reads the others, so
 * links made before keep working. It comes in three shapes, all of them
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

/** The link a guest follows: the room (lower case) and its token. */
export interface GuestLink {
    room: string;
    token: string;
}

/** The `xmpp:` join link of a room and token, the token percent-encoded. */
export function guestUri(link: GuestLink): string {
    return `xmpp:${link.room}?join;password=${encodeURIComponent(link.token)}`;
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
 * The server the room lives on: the domain of the room JID's service
 * without its first label (`mux.another.im` → `another.im`), the
 * service's own domain when it has two labels or fewer. A guest signs in
 * there and nowhere else (the user, 2026-11-23: "no additional domain").
 */
export function roomServer(room: string): string {
    const domain = (room.split('@')[1] ?? room).split('/')[0]!.toLowerCase();
    const labels = domain.split('.');
    return labels.length > 2 ? labels.slice(1).join('.') : domain;
}

/** Whether this page offers guests a way in: a browser tab, never the desktop or Android app. */
export function guestsHere(g: object = globalThis): boolean {
    return certificatesByBrowser(g);
}

/** What went wrong on the way in, said in one line each on the page. */
export type GuestProblem = '' | 'no-anonymous' | 'pow' | 'unreachable' | 'bad-token' | 'full' | 'closed' | 'failed';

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
 * (since 1.3.0-beta7). Any other refusal is said as a failure to join,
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
