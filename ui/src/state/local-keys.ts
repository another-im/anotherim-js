import { localGet, localJson, localSet, localSetJson } from './local.js';
/**
 * The page's own localStorage entries that name accounts or chats (the
 * audit of 2026-10-26, Low 19): the account in front at the last start
 * (store.ts), a room's timed notification level waiting for its end
 * (room-mirror.ts) and the chats whose "not encrypted" card was closed
 * (chat-view.ts), the room services of other servers Join room found
 * rooms on (room-discovery.ts), and the XEP-0439 buttons we pressed
 * (quick-responses.ts). They are kept outside the store because the first is
 * read before the store opens; what is left of them goes with the account
 * removed, and all of them with Start over (the audit of 2026-10-27, U13).
 */
export const FRONT_KEY = 'anotherim.front';
export const ENDS_KEY = 'anotherim.room-level-ends';
export const PLAIN_CLOSED_KEY = 'anotherim.plainNotice.closed';
export const ROOM_SERVICES_KEY = 'anotherim.roomServices';
export const QUICK_PRESSED_KEY = 'anotherim.quickPressed';

/** Drop what the entries hold of `acc`, or every entry when `acc` is not given. */
export function forgetLocal(acc?: string): void {
    if (acc === undefined) {
        for (const k of [FRONT_KEY, ENDS_KEY, PLAIN_CLOSED_KEY, ROOM_SERVICES_KEY, QUICK_PRESSED_KEY]) localSet(k, null);
        return;
    }
    if (localGet(FRONT_KEY) === acc) localSet(FRONT_KEY, null);
    const ends = localJson(ENDS_KEY);
    if (ends && typeof ends === 'object' && !Array.isArray(ends)) {
        localSetJson(ENDS_KEY, Object.fromEntries(Object.entries(ends).filter(([k]) => !k.startsWith(`${acc}\u001f`))));
    }
    const services = localJson(ROOM_SERVICES_KEY) as Record<string, unknown> | null;
    if (services && typeof services === 'object' && !Array.isArray(services) && acc in services) {
        delete services[acc];
        localSetJson(ROOM_SERVICES_KEY, services);
    }
    const closed = localJson(PLAIN_CLOSED_KEY);
    if (Array.isArray(closed)) localSetJson(PLAIN_CLOSED_KEY, closed.filter((x) => typeof x === 'string' && !x.startsWith(`${acc} `)));
    const pressed = localJson(QUICK_PRESSED_KEY);
    if (Array.isArray(pressed)) {
        localSetJson(QUICK_PRESSED_KEY, pressed.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && !x[0].startsWith(`${acc}\u001f`)));
    }
}
