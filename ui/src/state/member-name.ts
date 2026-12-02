import type { Occupant } from '../protocol/model.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';

/*
 * What to call a room's member who is not in it (a MUC/Sub room's Offline
 * section): the user's own name for them in the roster first,
 * else the nick the room knows them by, else the name libtacky found
 * (`MucPerson.name`: their XEP-0172 nick, published or carried, or
 * their vCard's), else a one-to-one chat's name for them; '' when nothing
 * names them, for the row to show the address. The address, when it is not
 * the name, goes on the line under it.
 */

/**
 * The roster's name for `jid` on `acc`: the contact's 1:1 row first, which
 * libtacky says again on every roster change, then the active account's
 * roster (`state.roster`, read again on every roster <Changed>); '' when
 * the roster names them not. A row that says where its name comes from
 * (`name_source`) settles it: a contact the roster leaves unnamed is not
 * named by a roster read from before. A contact's row that does not say
 * (an older backend) is named by the roster, then by itself.
 */
export function rosterName(store: Store | null | undefined, acc: string, jid: string): string {
    const real = bareJid(jid).toLowerCase();
    if (!store || !real) return '';
    const s = store.state;
    const row = s.chats.find((c) => (!c.acc || c.acc === acc) && !c.groupchat && !c.pm && c.kind !== 'secret' && c.kind !== 'mtproto' && c.jid.toLowerCase() === real);
    if (row && row.name_source === 'roster') return row.name?.trim() ?? '';
    if (row && row.source === 'roster' && row.name_source !== undefined) return '';
    const named = acc === s.activeAccount ? s.roster.find((r) => r.jid.toLowerCase() === real)?.name?.trim() : '';
    if (named) return named;
    // A row from a backend that says not where its name comes from: a contact's is the roster's, as libtacky names it first.
    return row && row.source === 'roster' && row.name_source === undefined ? (row.name?.trim() ?? '') : '';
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
