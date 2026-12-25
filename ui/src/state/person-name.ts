import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { shownJid } from '../protocol/jid.js';
import type { Store } from './store.js';
import type { VcardProfiles } from './vcard-profiles.js';
import { shortJid } from '../views/format.js';
import { bareJid } from '../views/jid.js';
import { rosterName } from './member-name.js';

/*
 * What to call a person, one rule everywhere a person is named -- a chat's
 * header, its row in the list, a notice's title, the contact's page, a
 * room's member who is a contact:
 *
 *   1. the user's own name for them, the roster's;
 *   2. else the name they gave themselves: the nick they publish or
 *      carried (XEP-0172, the row's `name` libtacky found), else their
 *      vCard's full name or nickname, as far as it is read already;
 *   3. else nothing: the caller shows the address, in the form its place
 *      wants (`shortJid`, `shownJid`).
 *
 * Where there is only an address, `chatNameOf` answers with what the chat
 * list calls the chat: a forward's header, a notice, a question, a menu
 * (the owner, 2026-12-25: one name for one JID, wherever it stands).
 *
 * The roster's name is read live: the person's own row, which libtacky
 * says again on every roster change, else `state.roster`, which the store
 * reads again on every roster <Changed> (state/store.ts `#readRoster`).
 * A secret chat's row (OTR, a Telegram secret chat) carries the name its
 * contact had when the row was built, so it is named by its contact.
 */

/** The fields a person's naming reads off a row. */
export type PersonRow = Pick<ChatEntry, 'jid' | 'name'> & Partial<Pick<ChatEntry, 'name_source' | 'source' | 'groupchat' | 'pm' | 'peer' | 'kind' | 'acc' | 'room_name' | 'nick'>>;

/** Whether the row is a secret chat with a contact (OTR's `secret`, a Telegram secret chat's `mtproto`). */
function secretKind(c: PersonRow): boolean {
    return c.kind === 'secret' || c.kind === 'mtproto';
}

/** The bare JID of the person a row is with: a secret chat's contact, any other row's own. */
export function personJid(c: PersonRow): string {
    return bareJid(secretKind(c) ? c.peer || c.jid : c.jid);
}

/** Whether the row is about one person (not a room, a room's private message or nothing). */
function isPerson(c: PersonRow): boolean {
    return !c.groupchat && !c.pm;
}

/**
 * The user's own name for the row's person, the roster's; '' when the
 * roster names them not (or the row is a room's).
 */
export function ownName(store: Store | null | undefined, acc: string, c: PersonRow | null | undefined): string {
    if (!c || !isPerson(c)) return '';
    // As libtacky gave it: a name is never trimmed of what it carries.
    if (!secretKind(c) && c.name_source === 'roster' && c.name?.trim()) return c.name;
    return rosterName(store, acc, personJid(c));
}

/** Their vCard's name, from what is read already (state/vcard-profiles.ts); '' when nothing is. */
function cardName(store: Store | null | undefined, acc: string, jid: string): string {
    if (!store || !store.hasFeature('vcard-profiles')) return '';
    const cards = store.feature('vcard-profiles', () => null as unknown as VcardProfiles);
    const v = cards?.get(acc, jid);
    return (v?.fn || v?.nickname || '').trim();
}

/** `name` unless it is only `jid` again (its bare or full form, any case); ''. */
function notAddress(name: string | undefined, jid: string): string {
    const n = (name ?? '').toLowerCase();
    return n === jid.toLowerCase() || n === bareJid(jid).toLowerCase() ? '' : (name ?? '');
}

/**
 * A room's row, or a room's private message: its own name, never its
 * address (libtacky's stand-in when it has none) -- else the room's
 * bookmark name a room's row carries, a private message's nick, or ''.
 */
function roomRowName(c: PersonRow): string {
    return notAddress(c.name, c.jid) || notAddress(c.groupchat ? c.room_name : c.nick, c.jid);
}

/**
 * What to call the row's person (see above): the roster's name, else the
 * name they gave themselves, else '' for the caller to show the address.
 * A room's row, or a room's private message, keeps its own name.
 */
export function personName(store: Store | null | undefined, acc: string, c: PersonRow | null | undefined): string {
    if (!c) return '';
    if (!isPerson(c)) return roomRowName(c);
    const own = ownName(store, acc, c);
    if (own) return own;
    const jid = personJid(c);
    if (secretKind(c) && store) {
        // The contact's own row names them as it is now; the secret row's name is from when it was made.
        const real = jid.toLowerCase();
        const row = store.state.chats.find((r) => (!r.acc || r.acc === acc) && !r.groupchat && !r.pm && !secretKind(r) && r.jid.toLowerCase() === real);
        if (row?.name?.trim()) return row.name;
    }
    return c.name?.trim() ? c.name : cardName(store, acc, jid);
}

/** `personName` for `jid` on `acc` by the person's row in the list, or by the roster and their card when there is none. */
export function personNameOf(store: Store | null | undefined, acc: string, jid: string): string {
    const real = bareJid(jid).toLowerCase();
    const row = store?.state.chats.find((c) => (!c.acc || c.acc === acc) && !c.groupchat && !c.pm && !secretKind(c) && c.jid.toLowerCase() === real);
    return personName(store, acc, row ?? { jid: bareJid(jid), name: '' });
}

/** The row of a 1:1 chat with `bare` (lower case) on `acc`, or on any account without one. */
function rowWith(store: Store | null | undefined, bare: string, acc = ''): ChatEntry | undefined {
    const s = store?.state;
    return s?.chats.find((c) => !c.groupchat && !c.pm && !secretKind(c) && c.jid.toLowerCase() === bare && (!acc || chatAcc(c, s.activeAccount) === acc));
}

/** Whether `jid` is in the roster of `acc`, named or not. */
export function inRosterOf(store: Store | null | undefined, acc: string, jid: string): boolean {
    const bare = bareJid(jid).toLowerCase();
    const s = store?.state;
    return rowWith(store, bare, acc)?.source === 'roster' || (!!s && acc === s.activeAccount && (s.roster ?? []).some((r) => r.jid.toLowerCase() === bare));
}

/**
 * What the chat with `jid` is called, as the chat list calls it: a room's
 * name; a person's (`personNameOf`), here or on another account of ours;
 * else the short form of the address of somebody we have a chat with or in
 * the roster. A stranger by the whole address, which is what tells who
 * they are. Never empty.
 */
export function chatNameOf(store: Store | null | undefined, acc: string, jid: string): string {
    const bare = bareJid(roomOf(jid));
    const real = bare.toLowerCase();
    const s = store?.state;
    const room = s?.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === real && chatAcc(c, s.activeAccount) === acc);
    // A room's private chat is called by the nick it is with.
    const slash = jid.indexOf('/');
    if (room && slash >= 0) return jid.slice(slash + 1) || shownJid(bare);
    if (room || jid.endsWith('?join')) return (room && roomRowName(room)) || shownJid(bare);
    const named = notAddress(personNameOf(store, acc, bare), bare);
    if (named) return named;
    const row = rowWith(store, real, acc) ?? rowWith(store, real);
    const other = row ? notAddress(personName(store, chatAcc(row, s?.activeAccount ?? ''), row), bare) : '';
    return other || (row || inRosterOf(store, acc, bare) ? shortJid(bare) : shownJid(bare));
}
