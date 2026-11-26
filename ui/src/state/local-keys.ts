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
    try {
        if (acc === undefined) {
            for (const k of [FRONT_KEY, ENDS_KEY, PLAIN_CLOSED_KEY, ROOM_SERVICES_KEY, QUICK_PRESSED_KEY]) localStorage.removeItem(k);
            return;
        }
        if (localStorage.getItem(FRONT_KEY) === acc) localStorage.removeItem(FRONT_KEY);
        const ends = JSON.parse(localStorage.getItem(ENDS_KEY) ?? '{}') as Record<string, unknown>;
        if (ends && typeof ends === 'object' && !Array.isArray(ends)) {
            const kept = Object.entries(ends).filter(([k]) => !k.startsWith(`${acc}\u001f`));
            if (kept.length) localStorage.setItem(ENDS_KEY, JSON.stringify(Object.fromEntries(kept)));
            else localStorage.removeItem(ENDS_KEY);
        }
        const services = JSON.parse(localStorage.getItem(ROOM_SERVICES_KEY) ?? '{}') as Record<string, unknown>;
        if (services && typeof services === 'object' && !Array.isArray(services) && acc in services) {
            delete services[acc];
            if (Object.keys(services).length) localStorage.setItem(ROOM_SERVICES_KEY, JSON.stringify(services));
            else localStorage.removeItem(ROOM_SERVICES_KEY);
        }
        const closed = JSON.parse(localStorage.getItem(PLAIN_CLOSED_KEY) ?? '[]') as unknown;
        if (Array.isArray(closed)) {
            const kept = closed.filter((x) => typeof x === 'string' && !x.startsWith(`${acc} `));
            if (kept.length) localStorage.setItem(PLAIN_CLOSED_KEY, JSON.stringify(kept));
            else localStorage.removeItem(PLAIN_CLOSED_KEY);
        }
        const pressed = JSON.parse(localStorage.getItem(QUICK_PRESSED_KEY) ?? '[]') as unknown;
        if (Array.isArray(pressed)) {
            const kept = pressed.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && !x[0].startsWith(`${acc}\u001f`));
            if (kept.length) localStorage.setItem(QUICK_PRESSED_KEY, JSON.stringify(kept));
            else localStorage.removeItem(QUICK_PRESSED_KEY);
        }
    } catch {
        // No storage, or an entry that is not ours to read: nothing to drop.
    }
}
