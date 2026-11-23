// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import type { AimRoomSheet } from '../src/views/room-sheet.js';
import '../src/views/room-sheet.js';
import '../src/views/chat-picker.js';
import { watchCreatedRooms } from '../src/state/create-room.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * New room on a classic service (room-sheet.ts in Create, the server with
 * no MUX here): who can join -- invited, a private group, or anyone, a
 * public channel -- the address a channel's name suggests, a taken address
 * said in the sheet, and the members picked with the contacts picker
 * (chat-picker.ts's Invite handing them back).
 */

const ACC = 'ann@another.im';
const SERVICE = 'conference.another.im';
const SERVICES: JsonValue = [{ jid: SERVICE, identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] }];

afterEach(() => document.body.replaceChildren());

async function step(transport: FakeTransport, module: string, method: string, value: JsonValue) {
    await flush();
    transport.answer(module, method, value);
    await flush();
}

describe('<aim-room-sheet> Create on a classic service', () => {
    async function mounted(kind: 'private' | 'channel', prefill = '') {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-room-sheet') as AimRoomSheet;
        el.store = store;
        el.acc = ACC;
        el.mode = 'create';
        el.prefill = prefill;
        document.body.appendChild(el);
        await el.updateComplete;
        await step(transport, 'search', 'services', SERVICES);
        await el.updateComplete;
        const root = el.shadowRoot!;
        if (kind === 'channel') {
            root.querySelector<HTMLButtonElement>('.advanced')!.click();
            await el.updateComplete;
            const model = root.querySelector<HTMLSelectElement>('select.join-model')!;
            model.value = 'open';
            model.dispatchEvent(new Event('change'));
            await el.updateComplete;
        }
        return { transport, store, el, root };
    }

    const type = async (el: AimRoomSheet, sel: string, value: string) => {
        const input = el.shadowRoot!.querySelector<HTMLInputElement>(sel)!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        await el.updateComplete;
    };

    it("a channel from Join room's Create row starts from the name typed there", async () => {
        const { root } = await mounted('channel', 'Duck club');
        expect(root.querySelector<HTMLInputElement>('#create-room-name')!.value).toBe('Duck club');
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('duck-club');
        expect(root.querySelector<HTMLButtonElement>('button.create')!.disabled).toBe(false);
    });

    it('a channel: the address follows the name until typed, Create waits for both, the note says no OMEMO', async () => {
        const { el, root } = await mounted('channel');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('New room');
        expect([...root.querySelectorAll('.address-row .affix')].map((a) => a.textContent).join()).toBe(`@${SERVICE}`);
        const create = root.querySelector<HTMLButtonElement>('button.create')!;
        expect(create.disabled).toBe(true);
        await type(el, '#create-room-name', 'Tcl Friends');
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('tcl-friends');
        expect(create.disabled).toBe(false);
        await type(el, 'input.slug', 'tcl friends');
        expect(create.disabled).toBe(true);
        expect(root.querySelector('.field-error')!.textContent).toBe('That address is not valid');
        await type(el, 'input.slug', 'tcl');
        await type(el, '#create-room-name', 'Tcl');
        expect(root.querySelector<HTMLInputElement>('input.slug')!.value).toBe('tcl');
        expect(root.querySelector('.note')!.textContent).toContain('cannot be end-to-end encrypted');
        expect(root.querySelector('input.description')).not.toBeNull();
    });

    it('a channel taken: said in the sheet, which stays', async () => {
        const { el, root, store, transport } = await mounted('channel');
        await type(el, '#create-room-name', 'Pond');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        root.querySelector<HTMLFormElement>('#create-room')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('button.create')!.textContent!.trim()).toBe('Creating…');
        await step(transport, 'disco', 'info', { identities: [{ category: 'conference', type: 'text' }], features: [] });
        await el.updateComplete;
        expect(root.querySelector('[role=alert]')!.textContent).toBe(`pond@${SERVICE} exists already. Pick another address.`);
        expect(closed).toBe(0);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('a private group: members picked with the contacts picker, shown and removable', async () => {
        const { el, root, store } = await mounted('private');
        expect(root.querySelector<HTMLButtonElement>('button.create')!.disabled).toBe(false);
        expect(root.querySelector('input.slug')).toBeNull();
        root.querySelector<HTMLButtonElement>('.add-members')!.click();
        const sheet = store.ui.state.sheets.at(-1)!;
        expect(sheet.kind).toBe('muc-invite');
        expect(sheet.props).toMatchObject({ acc: ACC, preset: [] });
        (sheet.props.onPicked as (j: string[]) => void)(['mira@example.org', 'pavel@another.im']);
        await el.updateComplete;
        expect([...root.querySelectorAll('.member')].map((m) => m.getAttribute('data-jid'))).toEqual(['mira@example.org', 'pavel@another.im']);
        root.querySelector<HTMLButtonElement>('.member button')!.click();
        await el.updateComplete;
        expect([...root.querySelectorAll('.member')].map((m) => m.getAttribute('data-jid'))).toEqual(['pavel@another.im']);
        expect(root.querySelector('.note')!.textContent).toContain('end-to-end encrypted');
    });
});

describe('<aim-chat-picker> picking members for a room still to be made', () => {
    it('lists no room, starts with those already picked, and hands the ticked back', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const got: string[][] = [];
        const el = document.createElement('aim-chat-picker');
        el.mode = 'invite';
        el.store = store;
        el.acc = ACC;
        el.onPicked = (j) => got.push(j);
        el.preset = ['zed@example.org'];
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Members');
        expect(root.querySelector('#invite-why')).toBeNull();
        expect(root.querySelector('.picker-row[data-jid="zed@example.org"]')).not.toBeNull();
        const action = root.querySelector<HTMLButtonElement>('button.picker-action')!;
        expect(action.textContent!.trim()).toBe('Invite zed@example.org');
        action.click();
        expect(got).toEqual([['zed@example.org']]);
    });
});

describe('closing the sheet while the room is made', () => {
    it('stops the creation: nothing joined, nothing opened', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-room-sheet') as AimRoomSheet;
        el.store = store;
        el.acc = ACC;
        el.mode = 'create';
        document.body.appendChild(el);
        await step(transport, 'search', 'services', SERVICES);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        const model = el.shadowRoot!.querySelector<HTMLSelectElement>('select.join-model')!;
        model.value = 'open';
        model.dispatchEvent(new Event('change'));
        await el.updateComplete;
        const name = el.shadowRoot!.querySelector<HTMLInputElement>('#create-room-name')!;
        name.value = 'Pond two';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLFormElement>('#create-room')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        let closed = 0;
        el.addEventListener('close', () => closed++);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.cancel')!.click();
        expect(closed).toBe(1);
        el.remove();
        transport.fail('disco', 'info', 'item-not-found');
        await flush();
        await flush();
        expect(transport.calls('muc', 'join')).toEqual([]);
        expect(transport.calls('bookmarks', 'default_nick')).toEqual([]);
        expect(store.state.openChat).toBe('');
    });
});

describe('Join room and the C35 watcher', () => {
    it('a typed address joined from Join room is unlocked when the join makes it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        watchCreatedRooms(store);
        const el = document.createElement('aim-room-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const type = async (id: string, value: string) => {
            const input = root.querySelector<HTMLInputElement>(id)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        // The own room service, as the domain walk names it.
        transport.answer('search', 'services', [{ jid: SERVICE, identities: [{ category: 'conference', type: 'text' }], features: ['http://jabber.org/protocol/muc'] }]);
        await flush();
        await type('#join-room-jid', `fresh@${SERVICE}`);
        root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a.jid)).toEqual([`fresh@${SERVICE}`]);
        transport.event('muc', 'RoomCreated', { acc: ACC, jid: `fresh@${SERVICE}` });
        await flush();
        expect(transport.calls('muc', 'create_instant').map(([a]) => a)).toEqual([{ acc: ACC, jid: `fresh@${SERVICE}` }]);
    });
});
