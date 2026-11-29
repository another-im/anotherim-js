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

/** A room or channel, to be joined: a MUC room, a MUX room or channel; never a MIX channel, which this app cannot join. */
export function isRoom(id: AddressIdentity): boolean {
    return id.kind === 'room' && id.protocol !== 'mix';
}

/**
 * Why `id` cannot be a contact, in one short line; '' when it can. A room
 * has its own answer (Join room), so it is not asked here.
 */
export function notAContact(id: AddressIdentity): string {
    const domain = id.jid.slice(id.jid.indexOf('@') + 1);
    if (id.kind === 'room' && id.protocol === 'mix') return t('This app cannot join MIX channels.');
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
 * A server that gave no answer in time (remote-server-timeout, ours or the
 * server's): it may be slow, not missing, so the user may go on anyway.
 * One DNS does not know (remote-server-not-found) and an invalid address
 * stay refused.
 */
export function unanswered(id: AddressIdentity): boolean {
    return id.kind === 'unreachable' && id.reason === 'remote-server-timeout';
}

/**
 * Whether to go on with an address that is not a room: one that cannot be a
 * contact says why in a toast (false), except a server that does not
 * answer, which asks first with `anyway` ("Add anyway", "Open anyway").
 */
export async function goOnWith(store: Store, id: AddressIdentity, anyway = t('Add anyway')): Promise<boolean> {
    const why = notAContact(id);
    if (!why) return true;
    if (unanswered(id)) return store.ui.confirm({ title: why, confirm: anyway });
    store.ui.toast(why, 5000);
    return false;
}

/**
 * `identifyAddress` for an action the user took where no button can show the
 * wait (a link, a menu item): "Checking…" in the toast while it is out.
 */
export function identifyShown(store: Store, acc: string, address: string): Promise<AddressIdentity> {
    return store.ui.toastWhile(t('Checking…'), identifyAddress(store, acc, address));
}

/** The adds being checked, per store: a second tap on the same address waits for nothing. */
const checking = new WeakMap<Store, Set<string>>();

/**
 * `run` once per `acc` and `jid` at a time: false at once for a tap while
 * the first is still being checked.
 */
export async function once(store: Store, acc: string, jid: string, run: () => Promise<boolean>): Promise<boolean> {
    let out = checking.get(store);
    if (!out) checking.set(store, (out = new Set()));
    const key = `${acc}|${jid.trim().toLowerCase()}`;
    if (out.has(key)) return false;
    out.add(key);
    try {
        return await run();
    } finally {
        out.delete(key);
    }
}

/**
 * Whether `id` may go into the roster: a room is offered to join instead
 * (asked first: joining shows the user's address to the room), an address
 * that cannot be a contact says why in a toast; false for both. A server
 * that does not answer asks whether to add anyway (`goOnWith`).
 */
export async function vetContact(store: Store, acc: string, id: AddressIdentity, anyway?: string): Promise<boolean> {
    if (isRoom(id)) {
        const join = await store.ui.confirm({
            title: t('{jid} is a room', { jid: id.jid }),
            text: t('Rooms are joined, not added as contacts.'),
            confirm: t('Join room'),
        });
        if (join) await openRoom(store, acc, id.jid);
        return false;
    }
    return goOnWith(store, id, anyway);
}

/**
 * Add `jid` as a contact once it is known to be one (`vetContact`), from a
 * menu item: the wait shown in the toast, a second tap meanwhile ignored;
 * whether the roster was asked to.
 */
export function addContactChecked(store: Store, acc: string, jid: string, name = ''): Promise<boolean> {
    return once(store, acc, jid, async () => {
        const id = await identifyShown(store, acc, jid);
        if (!(await vetContact(store, acc, id))) return false;
        chatActions(store).addContact(acc, id.jid || jid, name);
        return true;
    });
}
