import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { gatewayFor } from './gateway-chat.js';
import { addressText } from './stranger-name.js';
import { chatActions } from './chat-actions.js';
import { identifyAddress, vetContact } from './identify.js';

/*
 * Adding someone with a name they chose: a carried
 * nick, a published one, a directory listing's or an xmpp: link's name is
 * never copied into the roster unasked -- once there it is the user's own
 * name for them and stands alone, address gone (state/stranger-name.ts).
 * A small dialog asks first: the name in a field, prefilled and editable,
 * cleared to add them unnamed, their address read-only under it; the
 * roster gets what the user confirmed. With no name to copy there is
 * nothing to ask.
 */

/**
 * The name to add `jid` under: '' at once when there is none to copy, else
 * what the user confirmed in the dialog ('' when they cleared it), or null
 * when they cancelled -- nothing is added then.
 */
export function askContactName(store: Store, o: { acc: string; jid: string; name: string; text?: string }): Promise<string | null> {
    const name = o.name.trim();
    if (!name) return Promise.resolve('');
    let gateway = null;
    try {
        gateway = gatewayFor(store, o.acc, o.jid);
    } catch {
        gateway = null;
    }
    return store.ui
        .prompt({
            title: t('Add contact'),
            text: o.text ?? t('The name they gave themselves. Change it to what you call them, or clear it.'),
            label: t('Name'),
            value: name,
            confirm: t('Add contact'),
            address: addressText(o.jid, gateway),
        })
        .then((v) => (v === null ? null : v.trim()));
}

/**
 * `roster add` for `jid` under the name the user confirmed (`askContactName`),
 * once the address is known to be a contact's (state/identify.ts: a room is
 * offered to join instead, an unreachable or invalid one refused); false
 * when they cancelled or it is none.
 */
export async function addContactNamed(store: Store, o: { acc: string; jid: string; name: string; text?: string }): Promise<boolean> {
    const id = await identifyAddress(store, o.acc, o.jid);
    if (!(await vetContact(store, o.acc, id))) return false;
    const jid = id.jid || o.jid;
    // Nothing to ask: added at once, as before.
    if (!o.name.trim()) {
        chatActions(store).addContact(o.acc, jid);
        return true;
    }
    const name = await askContactName(store, { ...o, jid });
    if (name === null) return false;
    chatActions(store).addContact(o.acc, jid, name);
    return true;
}
