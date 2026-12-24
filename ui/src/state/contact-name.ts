import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { gatewayFor } from './gateway-chat.js';
import { addressHint } from './stranger-name.js';
import { chatActions } from './chat-actions.js';
import { identifyShown, once, vetContact } from './identify.js';

/*
 * Adding someone with a name they chose: a carried
 * nick, a published one or an xmpp: link's name is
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
            // The address itself, not a network's name (issue #261); a Matrix one as Matrix writes it.
            address: addressHint(o.jid, gateway).address || o.jid,
        })
        .then((v) => (v === null ? null : v.trim()));
}

/**
 * `roster add` for `jid` under the name the user confirmed (`askContactName`),
 * once the address is known to be a contact's (state/identify.ts: a room is
 * offered to join instead, an unreachable or invalid one refused, one whose
 * server does not answer added only on Add anyway); false when they
 * cancelled or it is none. The wait shows in the toast and a second tap
 * meanwhile is ignored; `vetted` when the caller asked already.
 */
export function addContactNamed(store: Store, o: { acc: string; jid: string; name: string; text?: string; vetted?: boolean }): Promise<boolean> {
    return once(store, o.acc, o.jid, () => addNamed(store, o));
}

async function addNamed(store: Store, o: { acc: string; jid: string; name: string; text?: string; vetted?: boolean }): Promise<boolean> {
    let jid = o.jid;
    if (!o.vetted) {
        const id = await identifyShown(store, o.acc, o.jid);
        if (!(await vetContact(store, o.acc, id))) return false;
        jid = id.jid || o.jid;
    }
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
