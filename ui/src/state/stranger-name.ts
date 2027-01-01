import { mailAddress, mailChats } from './chatmail.js';
import { roomOf, sameChat, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';
import { gatewayChats, gatewayName, type GatewayChat } from './gateway-chat.js';
import { networkKnown, networkName, networkOfKind, type Network } from './network-badge.js';
import { isSelfChat, selfTitle } from './self-chat.js';
import { shownJid } from '../protocol/jid.js';
import { inRosterOf, ownName, personName } from './person-name.js';
import { shortJid } from '../views/format.js';
import { fitted, noticeWho, plainWords } from '../push/who.js';

/*
 * A stranger's self-chosen name, with their address beside it. A
 * person's chat row says where its `name` comes from
 * (`name_source`): `roster`, the user's own name for them; `pep`, the nick
 * they publish (XEP-0172 over PEP); `carried`, the nick their own message or
 * subscribe carried (XEP-0172 §4.2/§4.3). Anyone can pick any name, so a
 * name nobody vouched for never stands alone where it stands for the
 * person: whoever writes as "Mom" from mallory@evil.example is shown as
 * "Mom" with mallory@evil.example beside it, and cannot pass for the Mom in
 * the roster, whose name stands alone.
 *
 * Which names are vouched for:
 *   - `roster`: the user's own words. Shown alone.
 *   - `carried`: whatever the sender typed. With the address, but for a
 *     contact whose nick is their address's short form again ("bob" of
 *     bob@example.org): that is what a contact without a name is called
 *     anyway, so it claims nothing. Shown alone.
 *   - `pep` on a roster contact (one without a roster name): the user put
 *     that address in the roster themselves, so the person is the one they
 *     added, whatever they call themselves; the address alone again on
 *     every unnamed contact would be noise. Shown alone.
 *   - `pep` on anyone else (no roster item): as unvouched as a carried
 *     nick -- a stranger publishes whatever nick they like. With the address.
 * Rooms, room private messages and our own row carry no name_source and are
 * left alone (a room author's name carries no source yet in libtacky's
 * author <Changed>; rooms are not touched here).
 *
 * Behind a gateway the server lists (XEP-0100) the transport owns the
 * identity: a gateway contact with a roster item at all is vouched for,
 * whatever its name's source -- the roster item is the transport's, and a
 * Telegram contact's name comes with them, so no hint is drawn. Only a
 * gateway stranger, with no roster item,
 * keeps a hint, not in words: the network's small mark before
 * the name (views/address-tag.ts, `strangerGlyph`), its title naming the
 * network -- still never alone, so a Telegram stranger calling themselves
 * "Mari Kask" cannot pass for the roster's Mari Kask. A Matrix stranger
 * keeps the Matrix ID beside the name instead, which people read
 * (`user%server@gw` -> `@user:server`). Anyone else keeps the bare JID.
 * In plain text (a notification's title) the mark is the network's name:
 * "Mari Kask (Telegram)". A domain that only calls itself a gateway
 * is none (state/gateway-chat.ts): the address is what tells its people
 * from the network's.
 */

type Named = Pick<ChatEntry, 'jid' | 'name' | 'name_source' | 'source' | 'groupchat' | 'pm' | 'peer'>;

/** Whether the row's name is one its person chose and nobody vouched for: carried, or published by someone not in the roster. */
export function unvouchedName(c: Named | null | undefined): boolean {
    if (!c || !c.name || c.groupchat || c.pm) return false;
    if (c.name_source === 'carried') return true;
    return c.name_source === 'pep' && c.source !== 'roster';
}

/** A Matrix user's JID at mod_matrix_gw (`user%server@gateway`) as the Matrix ID (`@user:server`); '' when it is not one. */
export function matrixUserId(jid: string): string {
    const at = jid.lastIndexOf('@');
    const local = at > 0 ? jid.slice(0, at) : '';
    const pct = local.lastIndexOf('%');
    if (pct <= 0 || pct === local.length - 1) return '';
    return `@${local.slice(0, pct)}:${local.slice(pct + 1)}`;
}

/**
 * What stands with an unvouched name: `address`, the text beside it (the
 * bare JID, a Matrix ID), or `network`, the gateway network whose mark
 * stands before it instead, `label` naming that network (the mark's title,
 * and the hint in plain text). All empty when the name stands alone.
 */
export interface StrangerHint {
    address: string;
    network: Network | null;
    label: string;
}

export const NO_HINT: StrangerHint = Object.freeze({ address: '', network: null, label: '' }) as StrangerHint;

/** Whether the hint draws anything. */
export function hinted(h: StrangerHint): boolean {
    return !!(h.address || h.network);
}

/** The hint for someone at `jid`: the bare JID, the Matrix ID behind a Matrix gateway, the network's mark behind any other. */
export function addressHint(jid: string, gateway: GatewayChat | null): StrangerHint {
    const bare = bareJid(jid);
    if (!gateway) return { address: shownJid(bare), network: null, label: '' };
    // A gateway of no type yet (network-badge.ts `networkKnown`): no mark until it says.
    if (!networkKnown(gateway)) return { address: '', network: null, label: gatewayName(gateway) };
    const network = networkOfKind(gateway.kind);
    if (network === 'matrix') {
        const id = matrixUserId(bare);
        if (id) return { address: id, network: null, label: '' };
    }
    return { address: '', network, label: networkName(gateway) || gatewayName(gateway) };
}

/** The hint as plain text: the address, else the network's name ("Telegram"). */
export function addressText(jid: string, gateway: GatewayChat | null): string {
    const h = addressHint(jid, gateway);
    return h.address || h.label;
}

/** Whether the account's roster has `jid`: the row's own source, else a roster row for that bare JID (a secret chat's peer). */
function inRoster(store: Store | null | undefined, acc: string, c: Named, jid: string): boolean {
    if (c.source === 'roster') return true;
    const chats = store?.state?.chats ?? [];
    return chats.some((r) => r.source === 'roster' && !r.groupchat && sameChat(r, acc, jid));
}

/** Whether a name is only the address's short form, which a contact without a name is called by. PushConnect.kt `aloneName` is the same. */
function saysShortForm(name: string | undefined, jid: string): boolean {
    return (name ?? '').trim().toLowerCase() === shortJid(jid).toLowerCase();
}

/**
 * What stands with the row's person's name, when it needs anything
 * (`unvouchedName`); `NO_HINT` when the name stands alone. The person is
 * a secret chat's peer, else the row's own. The gateway is asked of once
 * per domain (`GatewayChats.want`), the plain address until then; once it
 * is known, a contact behind it with a roster item is vouched for by the
 * transport.
 */
export function strangerHint(store: Store | null | undefined, acc: string, c: Named | null | undefined): StrangerHint {
    if (!c || !unvouchedName(c)) return NO_HINT;
    const jid = bareJid(c.peer || c.jid);
    let g: GatewayChat | null = null;
    if (store) {
        try {
            // A Delta Chat contact by their mail address, not by the gateway's spelling of it.
            if (mailChats(store).carries(acc, jid)) return { address: mailAddress(jid), network: null, label: '' };
            g = gatewayChats(store).want(acc, jid);
        } catch {
            g = null;
        }
    }
    if ((g || saysShortForm(c.name, jid)) && inRoster(store, acc, c, jid)) return NO_HINT;
    const h = addressHint(jid, g);
    // A name that is the address already says it.
    if (h.address && h.address === (c.name ?? '').trim().toLowerCase()) return NO_HINT;
    return h;
}

/** `strangerHint` as plain text: the address, or the network's name; '' when the name stands alone. */
export function strangerAddress(store: Store | null | undefined, acc: string, c: Named | null | undefined): string {
    const h = strangerHint(store, acc, c);
    return h.address || h.label;
}

/** The name with the address after it, for plain text (a notification's title): "Alice (alice@evil.example)". */
export function withAddress(name: string, address: string): string {
    // A name that is the address itself (no name known: libtacky's and the
    // rows' fallback) stands alone, never "jid (jid)".
    return address && address.toLowerCase() !== name.trim().toLowerCase() ? `${plainWords(name)} (${address})` : name;
}

/** Whether the row is a person of the account's roster. */
function isContact(store: Store | null | undefined, acc: string, c: Named): boolean {
    return !c.groupchat && !c.pm && (c.source === 'roster' || inRosterOf(store, acc, c.jid));
}

/**
 * A row's name for plain text: the user's own name for its person
 * (state/person-name.ts), else the name, with the address beside it when
 * nobody vouched for it.
 */
export function plainName(store: Store | null | undefined, acc: string, c: Named, join = withAddress): string {
    const own = ownName(store, acc, c);
    if (own) return own;
    // One of the roster without a name as the list calls them; a stranger by the whole address.
    const nameless = !c.name || c.name.toLowerCase() === bareJid(c.jid).toLowerCase();
    const name = nameless && isContact(store, acc, c) ? personName(store, acc, { ...c, name: '' }) || shortJid(c.jid) : c.name || shownJid(c.jid);
    return join(name, strangerAddress(store, acc, c));
}

/** `withAddress` for a notice's title: both fitted into the line, the domain's end kept (push/who.ts). */
export function titleWithAddress(name: string, address: string): string {
    return withAddress(name, address) === name ? name : noticeWho(name, address);
}

/**
 * A chat's name where the system shows it, one name for each place: a
 * notice's title and the Android shortcut the shade titles the chat's
 * conversation by (state/shell-shortcuts.ts). `plainName`, a nameless row
 * by its address, a room's without its `?join`. The two differing would
 * draw the chat three times in a 1:1's notice: the shade's title from the
 * shortcut, the sender's line from the notice.
 */
export function chatTitle(store: Store | null | undefined, acc: string, c: Named & Partial<Pick<ChatEntry, 'self'>>): string {
    // The chat with ourselves as the list names it: our name, or "Saved messages".
    if (isSelfChat(c, acc)) return selfTitle(store, acc);
    return c.name || ownName(store, acc, c) || isContact(store, acc, c) ? plainName(store, acc, c, titleWithAddress) : fitted(shownJid(roomOf(c.jid)));
}
