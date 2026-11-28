import { t } from '../i18n/index.js';
import type { AddressIdentity } from '../protocol/generated/api.js';
import type { Store } from './store.js';
import { chatActions } from './chat-actions.js';
import { openRoom } from './bookmarks.js';

/*
 * What an address is before it goes into the roster or a link to it is
 * followed: libtacky's `roster identify` (the domain's and the bare JID's
 * disco#info, asked through the account's server). A room or channel is
 * joined, never added as a person; an address that is no address, or whose
 * server cannot be reached, is not added at all. A person on a server that
 * answers, a gateway's user and a server or component are added as before;
 * so is anything asked while offline (`unknown`): nothing is known against
 * it.
 */

export type { AddressIdentity };

/** What a failed ask answers: nothing known. */
function unknownIdentity(jid: string): AddressIdentity {
    return { kind: 'unknown', jid, protocol: '', category: '', type: '', name: '', gateway: '', exists: false, mux_room: '', reason: '', text: '' };
}

/** `roster identify` for `address` on `acc`; `unknown` when it cannot be asked. */
export async function identifyAddress(store: Store, acc: string, address: string): Promise<AddressIdentity> {
    try {
        const r = await store.api.wire.roster.identify({ acc, address });
        return { ...unknownIdentity(''), ...(r ?? {}) } as AddressIdentity;
    } catch {
        return unknownIdentity(address.trim());
    }
}

/** A room or channel, to be joined: a MUC room, a MUX room or channel, a MIX channel. */
export function isRoom(id: AddressIdentity): boolean {
    return id.kind === 'room';
}

/**
 * Why `id` cannot be a contact, in one short line; '' when it can. A room
 * has its own answer (Join room), so it is not asked here.
 */
export function notAContact(id: AddressIdentity): string {
    const domain = id.jid.slice(id.jid.indexOf('@') + 1);
    switch (id.kind) {
        case 'invalid':
            return t('Not a valid address.');
        case 'unreachable':
            return id.reason === 'remote-server-timeout' ? t('{server} does not answer.', { server: domain }) : t('{server} was not found.', { server: domain });
        case 'service':
            return id.protocol ? t('This is a room service, not a person.') : '';
        default:
            return '';
    }
}

/**
 * Whether `id` may go into the roster: a room is offered to join instead
 * (asked first: joining shows the user's address to the room), an address
 * that cannot be a contact says why in a toast; false for both.
 */
export async function vetContact(store: Store, acc: string, id: AddressIdentity): Promise<boolean> {
    if (isRoom(id)) {
        const join = await store.ui.confirm({
            title: t('{jid} is a room', { jid: id.jid }),
            text: t('Rooms are joined, not added as contacts.'),
            confirm: t('Join room'),
        });
        if (join) await openRoom(store, acc, id.jid);
        return false;
    }
    const why = notAContact(id);
    if (why) {
        store.ui.toast(why, 5000);
        return false;
    }
    return true;
}

/** Add `jid` as a contact once it is known to be one (`vetContact`); whether the roster was asked to. */
export async function addContactChecked(store: Store, acc: string, jid: string, name = ''): Promise<boolean> {
    const id = await identifyAddress(store, acc, jid);
    if (!(await vetContact(store, acc, id))) return false;
    chatActions(store).addContact(acc, id.jid || jid, name);
    return true;
}
