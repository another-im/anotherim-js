import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';
import { gatewayChats, gatewayName, type GatewayChat } from './gateway-chat.js';

/*
 * A stranger's self-chosen name, with their address beside it (the user,
 * 2026-10-26: "yes, show the address beside a stranger's name"). Since
 * libtacky 1.1.3 a person's chat row says where its `name` comes from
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
 *   - `carried`: whatever the sender typed. Always with the address.
 *   - `pep` on a roster contact (one without a roster name): the user put
 *     that address in the roster themselves, so the person is the one they
 *     added, whatever they call themselves; the address alone again on
 *     every unnamed contact would be noise. Shown alone.
 *   - `pep` on anyone else (no roster item): as unvouched as a carried
 *     nick -- a stranger publishes whatever nick they like. With the address.
 * Rooms, room private messages and our own row carry no name_source and are
 * left alone (a room author's name carries no source yet in libtacky's
 * author <Changed>, audit #20; rooms are not touched here).
 *
 * The address shown is the bare JID, except behind a gateway the server
 * lists (XEP-0100), whose own users are vouched by the transport in the
 * roster: a Telegram user's JID is a number nobody reads (100200300@
 * telegram.example), so a carried name from there says "via Telegram"
 * instead -- still never alone, so a Telegram stranger calling themselves
 * "Mari Kask" cannot pass for the roster's Mari Kask, whose name stands
 * alone; a Matrix user's JID is turned back into the Matrix ID people know
 * (`user%server@gw` -> `@user:server`); any other gateway's user keeps the
 * bare JID.
 */

/** What a row's name comes from (libtacky 1.1.3 ChatEntry.name_source); '' for a room's, a PM's or none. */
export type NameSource = 'roster' | 'pep' | 'carried' | '';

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

/** The address that stands beside an unvouched name: the bare JID, "via Telegram" behind a Telegram gateway, the Matrix ID behind a Matrix one. */
export function addressText(jid: string, gateway: GatewayChat | null): string {
    const bare = bareJid(jid);
    if (!gateway) return bare;
    switch (gateway.kind.toLowerCase()) {
        case 'telegram':
            return t('via {network}', { network: gatewayName(gateway) });
        case 'matrix':
            return matrixUserId(bare) || bare;
        default:
            return bare;
    }
}

/**
 * The row's person's address, when their name needs it beside them
 * (`unvouchedName`); '' when the name stands alone. The bare JID of the
 * person: a secret chat's peer, else the row's own. The gateway is asked
 * of once per domain (`GatewayChats.want`), the plain address until then.
 */
export function strangerAddress(store: Store | null | undefined, acc: string, c: Named | null | undefined): string {
    if (!c || !unvouchedName(c)) return '';
    const jid = bareJid(c.peer || c.jid);
    let g: GatewayChat | null = null;
    if (store) {
        try {
            g = gatewayChats(store).want(acc, jid);
        } catch {
            g = null;
        }
    }
    const text = addressText(jid, g);
    // A name that is the address already says it.
    return text && text !== (c.name ?? '').trim().toLowerCase() ? text : '';
}

/** The name with the address after it, for plain text (a notification's title): "Alice (alice@evil.example)". */
export function withAddress(name: string, address: string): string {
    return address ? `${name} (${address})` : name;
}

/** A row's name for plain text: the name, with the address beside it when nobody vouched for it. */
export function plainName(store: Store | null | undefined, acc: string, c: Named): string {
    const name = c.name || c.jid;
    return withAddress(name, strangerAddress(store, acc, c));
}
