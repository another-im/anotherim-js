import type { Occupant } from '../protocol/model.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';

/*
 * What to call a room's member who is not in it (the user, 2026-11-24, of a
 * MUC/Sub room's Offline section listing bare addresses: "I surely know who
 * bmt@another.im is"): the user's own name for them in the roster first,
 * else the nick the room knows them by, else the name libtacky found
 * (1.3.0 `MucPerson.name`: their XEP-0172 nick, published or carried, or
 * their vCard's), else a one-to-one chat's name for them; '' when nothing
 * names them, for the row to show the address. The address, when it is not
 * the name, goes on the line under it.
 */

/** The roster's name for `jid` on `acc`: the active account's roster, else a 1:1 chat row the roster names. */
export function rosterName(store: Store | null | undefined, acc: string, jid: string): string {
    const real = bareJid(jid).toLowerCase();
    if (!store || !real) return '';
    const s = store.state;
    if (acc === s.activeAccount) {
        const named = s.roster.find((r) => r.jid.toLowerCase() === real)?.name?.trim();
        if (named) return named;
    }
    const row = s.chats.find((c) => (!c.acc || c.acc === acc) && !c.groupchat && !c.pm && c.jid.toLowerCase() === real && c.name_source === 'roster');
    return row?.name?.trim() ?? '';
}

/** A 1:1 chat row's name for `jid` on `acc` that is more than the address; ''. */
function chatName(store: Store | null | undefined, acc: string, jid: string): string {
    const real = bareJid(jid).toLowerCase();
    if (!store || !real) return '';
    const row = store.state.chats.find((c) => (!c.acc || c.acc === acc) && !c.groupchat && !c.pm && c.jid.toLowerCase() === real);
    const name = row?.name?.trim() ?? '';
    return name.toLowerCase() === real ? '' : name;
}

/** An absent member's name (see above); '' when only the address is known. */
export function memberName(store: Store | null | undefined, acc: string, o: Pick<Occupant, 'nick' | 'jid' | 'name'>): string {
    const real = o.jid ? bareJid(o.jid) : '';
    return (real && rosterName(store, acc, real)) || o.nick || o.name?.trim() || (real && chatName(store, acc, real)) || '';
}
