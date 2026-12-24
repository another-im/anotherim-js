import { chatAcc, roomOf } from '../protocol/model.js';
import { isEncryptedChannel } from '../protocol/mux.js';
import { isGuestAccount } from './guest-link.js';
import { mux } from './mux.js';
import type { Store } from './store.js';

/**
 * The channels an account chose `mentions` for before "Mentions" meant
 * `all` at the service in an encrypted one (state/mux.ts `healMentions`):
 * looked at once a session for each room that has any, after a connect or
 * as one of its channels is joined. The main window's (boot.ts).
 */
export function watchMuxMentions(store: Store): void {
    const seen = new Set<string>();
    const look = (acc: string, jid = '') => {
        if (!acc || isGuestAccount(acc)) return;
        const rooms = new Set<string>();
        for (const c of store.state.chats) {
            if (!c.mux_room || chatAcc(c, store.state.activeAccount) !== acc || !isEncryptedChannel(c)) continue;
            if (!jid || roomOf(c.jid).toLowerCase() === roomOf(jid).toLowerCase()) rooms.add(roomOf(c.mux_room).toLowerCase());
        }
        for (const room of rooms) {
            const k = `${acc} ${room}`;
            if (seen.has(k)) continue;
            seen.add(k);
            // Not a member, a service with no levels, no answer: asked again at the next connect or join.
            mux(store)
                .healMentions(acc, room)
                .catch(() => void seen.delete(k));
        }
    };
    store.onConnected((acc) => look(acc));
    store.backend.on('muc', 'Joined', (a) => look(String(a.acc ?? ''), String(a.jid ?? '')));
}
