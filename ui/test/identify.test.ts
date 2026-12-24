// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Args } from '../src/protocol/frames.js';
import type { AddressIdentity } from '../src/protocol/generated/api.js';
import { Store } from '../src/state/store.js';
import { addContactChecked, identifyAddress, isRoom, notAContact } from '../src/state/identify.js';
import { addContactNamed } from '../src/state/contact-name.js';
import '../src/views/add-contact-sheet.js';
import { seededStore } from './seeded-store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * What an address is before it goes into the roster (state/identify.ts,
 * libtacky's roster identify): a room is offered to join, never added as a
 * person; an address that is no address, or whose server cannot be reached,
 * is not added and says why in one line; a person on a server that answers,
 * a gateway's user, a server or component, and anything asked offline are
 * added as before. The kapital@conference.another.im case of 2026-11-28: a
 * room pasted without ?join went into the roster.
 */

const ACC = 'ann@another.im';

function identity(kind: string, jid: string, more: Partial<AddressIdentity> = {}): AddressIdentity {
    return { kind, jid, protocol: '', category: '', type: '', name: '', gateway: '', exists: false, mux_room: '', reason: '', text: '', ...more };
}

const ROOM = 'kapital@conference.another.im';
const CLASSES: Record<string, AddressIdentity> = {
    [ROOM]: identity('room', ROOM, { protocol: 'muc', category: 'conference', type: 'text', name: 'Kapital', exists: true }),
    'lobby@mux.another.im': identity('room', 'lobby@mux.another.im', { protocol: 'mux', mux_room: 'lobby@mux.another.im', exists: true }),
    'friend@nowhere.invalid': identity('unreachable', 'friend@nowhere.invalid', { reason: 'remote-server-not-found' }),
    'friend@slow.example': identity('unreachable', 'friend@slow.example', { reason: 'remote-server-timeout' }),
    'conference.another.im': identity('service', 'conference.another.im', { protocol: 'muc', category: 'conference', type: 'text' }),
    'another.im': identity('service', 'another.im', { category: 'server', type: 'im' }),
    '100200300@telegram.example.org': identity('gateway', '100200300@telegram.example.org', { gateway: 'telegram.example.org', category: 'gateway', type: 'telegram' }),
    'riho@another.im': identity('user', 'riho@another.im'),
};

/** The transport's roster identify answered by CLASSES (invalid for anything else with a space, user otherwise). */
function classify(transport: FakeTransport) {
    transport.auto.set('roster.identify', (a: Args) => {
        const address = String(a.address ?? '').trim().replace(/^xmpp:/i, '');
        if (/\s/.test(address)) return identity('invalid', '', { reason: 'syntax', text: 'an address holds no space' }) as never;
        return (CLASSES[address.toLowerCase()] ?? identity('user', address.toLowerCase())) as never;
    });
}

const adds = (transport: FakeTransport) => transport.calls('roster', 'add').map(([a]) => a);
const joins = (transport: FakeTransport) => transport.calls('bookmarks', 'item').map(([a]) => a);

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('identifyAddress', () => {
    it('asks libtacky once, and answers unknown when it cannot be asked', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        transport.auto.delete('roster.identify');
        const asked = identifyAddress(store, ACC, ' riho@another.im ');
        expect(transport.calls('roster', 'identify').map(([a]) => a)).toEqual([{ acc: ACC, address: ' riho@another.im ' }]);
        transport.fail('roster', 'identify', 'backend stopped');
        expect((await asked).kind).toBe('unknown');
    });
});

describe('notAContact', () => {
    it('says in one line why an address is none, and nothing for one that may be added', () => {
        expect(notAContact(identity('invalid', ''))).toBe('Not a valid address.');
        expect(notAContact(CLASSES['friend@nowhere.invalid']!)).toBe('nowhere.invalid was not found.');
        expect(notAContact(CLASSES['friend@slow.example']!)).toBe('slow.example does not answer.');
        expect(notAContact(CLASSES['conference.another.im']!)).toBe('This is a room service, not a person.');
        for (const ok of ['riho@another.im', '100200300@telegram.example.org', 'another.im']) expect(notAContact(CLASSES[ok]!)).toBe('');
        expect(notAContact(identity('unknown', 'x@y.z', { reason: 'offline' }))).toBe('');
    });
});

describe('a MIX channel', () => {
    it('is no room this app can join: refused with why', () => {
        const mix = identity('room', 'chan@mix.example.org', { protocol: 'mix', exists: true });
        expect(isRoom(mix)).toBe(false);
        expect(notAContact(mix)).toBe('This app cannot join MIX channels.');
        expect(isRoom(CLASSES['lobby@mux.another.im']!)).toBe(true);
    });
});

describe('addContactChecked', () => {
    it('adds a person, a gateway user and a server as before', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        for (const jid of ['riho@another.im', '100200300@telegram.example.org', 'another.im']) {
            expect(await addContactChecked(store, ACC, jid)).toBe(true);
        }
        expect(adds(transport).map((a) => a.jid)).toEqual(['riho@another.im', '100200300@telegram.example.org', 'another.im']);
    });

    it('adds anything libtacky could not say (offline): nothing is known against it', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        transport.auto.set('roster.identify', () => identity('unknown', 'x@y.example', { reason: 'offline' }) as never);
        expect(await addContactChecked(store, ACC, 'x@y.example')).toBe(true);
        expect(adds(transport).map((a) => a.jid)).toEqual(['x@y.example']);
    });

    it('never adds a room: it asks to join it instead, and joins on yes', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        const done = addContactChecked(store, ACC, ROOM);
        await flush();
        const d = store.ui.state.dialog!;
        expect([d.type, d.title, d.type === 'confirm' && d.confirm]).toEqual(['confirm', `${ROOM} is a room`, 'Join room']);
        if (d.type === 'confirm') d.resolve(true);
        expect(await done).toBe(false);
        expect(adds(transport)).toEqual([]);
        expect(joins(transport)).toEqual([{ acc: ACC, jid: ROOM, autojoin: 1 }]);
    });

    it('joins nothing when the room question is declined, and adds nothing either', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        const done = addContactChecked(store, ACC, 'lobby@mux.another.im');
        await flush();
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(false);
        expect(await done).toBe(false);
        expect(adds(transport)).toEqual([]);
        expect(joins(transport)).toEqual([]);
    });

    it('refuses an unreachable server, a room service and an invalid address, saying why', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        const said: string[] = [];
        for (const jid of ['friend@nowhere.invalid', 'conference.another.im', 'user name@another.im']) {
            expect(await addContactChecked(store, ACC, jid)).toBe(false);
            said.push(store.ui.state.toast ?? '');
        }
        expect(said).toEqual(['nowhere.invalid was not found.', 'This is a room service, not a person.', 'Not a valid address.']);
        expect(adds(transport)).toEqual([]);
    });

    it('in the name dialog path too: a room carrying a name is offered to join, the name never asked', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        const done = addContactNamed(store, { acc: ACC, jid: ROOM, name: 'Kapital' });
        await flush();
        expect(store.ui.state.dialog?.type).toBe('confirm');
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(false);
        expect(await done).toBe(false);
        expect(adds(transport)).toEqual([]);
    });
});

describe('the Add contact sheet', () => {
    async function sheet() {
        const { transport, backend } = await fakeBackend();
        classify(transport);
        const store = new Store(backend);
        const el = document.createElement('aim-add-contact-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', [] as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const type = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#add-text')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
            // The address is asked about once the typing pauses.
            await vi.advanceTimersByTimeAsync(1000);
            await el.updateComplete;
        };
        return { transport, store, el, root, type };
    }

    it('offers Join room for a room typed or pasted without ?join, and joins it, adding nobody', async () => {
        const { transport, store, root, type } = await sheet();
        await type(`xmpp:${ROOM}`);
        const hit = root.querySelector<HTMLElement>('.hit')!;
        expect(hit.querySelector('.add')).toBeNull();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        hit.querySelector<HTMLButtonElement>('.join-room')!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(adds(transport)).toEqual([]);
        expect(joins(transport)).toEqual([{ acc: ACC, jid: ROOM, autojoin: 1 }]);
        expect(open).toHaveBeenCalledWith(`${ROOM}?join`, ACC);
    });

    it('offers Join room for a MUX room too', async () => {
        const { root, type } = await sheet();
        await type('lobby@mux.another.im');
        expect(root.querySelector('.hit .join-room')).not.toBeNull();
        expect(root.querySelector('.hit .add')).toBeNull();
    });

    it('says a server that does not exist was not found, with no Add, and Enter adds nothing', async () => {
        const { transport, root, type } = await sheet();
        await type('friend@nowhere.invalid');
        const failed = root.querySelector('.hit.failed')!;
        expect(failed.querySelector('.l2.error')!.textContent).toBe('nowhere.invalid was not found.');
        expect(failed.querySelector('button')).toBeNull();
        root.querySelector('form.add-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.advanceTimersByTimeAsync(0);
        expect(adds(transport)).toEqual([]);
    });

    it('keeps Add for a person on a server that answers, and adds them', async () => {
        const { transport, store, root, type } = await sheet();
        await type('Riho@another.im');
        const hit = root.querySelector<HTMLElement>('.hit')!;
        expect(hit.classList.contains('failed')).toBe(false);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        hit.querySelector<HTMLButtonElement>('.add')!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(adds(transport).map((a) => a.jid)).toEqual(['riho@another.im']);
    });

    it('keeps Add for a gateway user', async () => {
        const { root, type } = await sheet();
        await type('100200300@telegram.example.org');
        expect(root.querySelector('.hit .add')).not.toBeNull();
    });
});

describe('a server that does not answer in time (remote-server-timeout)', () => {
    it('asks "does not answer." with Add anyway, and adds on yes as before the check', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        const done = addContactChecked(store, ACC, 'friend@slow.example');
        await flush();
        const d = store.ui.state.dialog!;
        expect([d.type, d.title, d.type === 'confirm' && d.confirm]).toEqual(['confirm', 'slow.example does not answer.', 'Add anyway']);
        if (d.type === 'confirm') d.resolve(true);
        expect(await done).toBe(true);
        expect(adds(transport).map((a) => a.jid)).toEqual(['friend@slow.example']);
    });

    it('adds nothing on Cancel', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        const done = addContactChecked(store, ACC, 'friend@slow.example');
        await flush();
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(false);
        expect(await done).toBe(false);
        expect(adds(transport)).toEqual([]);
    });

    it('in the name dialog path too: Add anyway, then the name asked', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        const done = addContactNamed(store, { acc: ACC, jid: 'friend@slow.example', name: 'Friend' });
        await flush();
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.confirm).toBe('Add anyway');
        if (d.type === 'confirm') d.resolve(true);
        await flush();
        const p = store.ui.state.dialog!;
        expect(p.type).toBe('prompt');
        if (p.type === 'prompt') p.resolve('Friend');
        expect(await done).toBe(true);
        expect(adds(transport).map((a) => [a.jid, a.name])).toEqual([['friend@slow.example', 'Friend']]);
    });

    it('a server DNS does not know and an invalid address stay refused, with no choice offered', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        classify(transport);
        for (const jid of ['friend@nowhere.invalid', 'user name@another.im']) {
            expect(await addContactChecked(store, ACC, jid)).toBe(false);
            expect(store.ui.state.dialog).toBeNull();
        }
        expect(adds(transport)).toEqual([]);
    });
});

describe('while the address is asked about', () => {
    it('says Checking… in the toast after a moment, gone with the answer', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        transport.auto.delete('roster.identify');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const done = addContactChecked(store, ACC, 'riho@another.im');
        await vi.advanceTimersByTimeAsync(100);
        expect(store.ui.state.toast).toBe('');
        await vi.advanceTimersByTimeAsync(300);
        expect(store.ui.state.toast).toBe('Checking…');
        transport.answer('roster', 'identify', identity('user', 'riho@another.im') as never);
        expect(await done).toBe(true);
        expect(store.ui.state.toast).toBe('');
    });

    it('ignores a second tap on the same address: one ask, one add', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        transport.auto.delete('roster.identify');
        const first = addContactChecked(store, ACC, 'riho@another.im');
        expect(await addContactChecked(store, ACC, 'Riho@another.im')).toBe(false);
        expect(await addContactNamed(store, { acc: ACC, jid: 'riho@another.im', name: '' })).toBe(false);
        transport.answer('roster', 'identify', identity('user', 'riho@another.im') as never);
        expect(await first).toBe(true);
        expect(transport.calls('roster', 'identify')).toHaveLength(1);
        expect(adds(transport).map((a) => a.jid)).toEqual(['riho@another.im']);
        // Once answered, a new tap asks again.
        transport.auto.set('roster.identify', () => identity('user', 'riho@another.im') as never);
        expect(await addContactChecked(store, ACC, 'riho@another.im')).toBe(true);
    });
});

describe('the Add contact sheet, its Add pressed', () => {
    async function typed(text: string) {
        const { transport, backend } = await fakeBackend();
        classify(transport);
        const store = new Store(backend);
        const el = document.createElement('aim-add-contact-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('search', 'services', [] as never);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const input = root.querySelector<HTMLInputElement>('#add-text')!;
        input.value = text;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        await vi.advanceTimersByTimeAsync(1000);
        await el.updateComplete;
        const closed = vi.fn();
        el.addEventListener('close', closed);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        return { transport, store, el, root, closed };
    }

    it('shows a spinner and Checking… on the button, disabled, until the answer; the sheet stays open meanwhile', async () => {
        const { transport, el, root, closed } = await typed('riho@another.im');
        transport.auto.delete('roster.identify');
        const add = () => root.querySelector<HTMLButtonElement>('.hit .add')!;
        add().click();
        await el.updateComplete;
        expect(add().disabled).toBe(true);
        expect(add().classList.contains('checking')).toBe(true);
        expect(add().querySelector('.spinner')).not.toBeNull();
        expect(add().textContent!.trim()).toBe('Checking…');
        expect(closed).not.toHaveBeenCalled();
        // A second press (or Enter) meanwhile asks nothing more.
        add().click();
        root.querySelector('form.add-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.advanceTimersByTimeAsync(0);
        const asks = transport.calls('roster', 'identify').length;
        transport.answer('roster', 'identify', identity('user', 'riho@another.im') as never);
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(transport.calls('roster', 'identify')).toHaveLength(asks);
        expect(adds(transport).map((a) => a.jid)).toEqual(['riho@another.im']);
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('keeps Add for a server that does not answer, says so on the row, and adds on Add anyway', async () => {
        const { transport, store, el, root, closed } = await typed('friend@slow.example');
        const hit = root.querySelector<HTMLElement>('.hit')!;
        expect(hit.classList.contains('failed')).toBe(false);
        expect(hit.querySelector('.l2.error')!.textContent).toBe('slow.example does not answer.');
        hit.querySelector<HTMLButtonElement>('.add')!.click();
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        const d = store.ui.state.dialog!;
        expect([d.title, d.type === 'confirm' && d.confirm]).toEqual(['slow.example does not answer.', 'Add anyway']);
        expect(adds(transport)).toEqual([]);
        if (d.type === 'confirm') d.resolve(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(adds(transport).map((a) => a.jid)).toEqual(['friend@slow.example']);
        expect(closed).toHaveBeenCalledTimes(1);
    });

    it('stays open and adds nothing when Add anyway is cancelled', async () => {
        const { transport, store, el, root, closed } = await typed('friend@slow.example');
        root.querySelector<HTMLButtonElement>('.hit .add')!.click();
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(false);
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(adds(transport)).toEqual([]);
        expect(closed).not.toHaveBeenCalled();
        expect(root.querySelector<HTMLButtonElement>('.hit .add')!.disabled).toBe(false);
    });
});
