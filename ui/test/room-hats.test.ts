// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { hatHue, hatPills } from '../src/views/hats.js';
import { newHatUri, roomHats } from '../src/state/room-hats.js';
import '../src/views/sheets/room-hats.js';
import type { AimRoomHats } from '../src/views/sheets/room-hats.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { html, render } from 'lit';

/*
 * XEP-0317 hats as Fluux draws and manages them (the user, 2026-11-20: "if
 * fluux already supports hats - backport it too"): pills after a sender's
 * name and a member's, and the room's hats for its owners and admins.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/mira`,
        nick: 'mira',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        mentions_me: false,
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('a hat pill', () => {
    it("takes the hue the room gives, else its URI's colour once known, and nothing for no hats", () => {
        expect(hatHue({ uri: 'urn:h', title: 'Host', hue: 120 })).not.toBe('');
        expect(hatHue({ uri: 'urn:h', title: 'Host', hue: 0 })).not.toBe(hatHue({ uri: 'urn:h', title: 'Host', hue: 240 }));
        const box = document.createElement('div');
        render(html`${hatPills([])}`, box);
        expect(box.querySelector('.hat')).toBeNull();
        render(html`${hatPills([{ uri: 'a', title: 'A' }, { uri: 'b', title: 'B' }], 1)}`, box);
        expect([...box.querySelectorAll('.hat')].map((h) => h.textContent)).toEqual(['A', '+1']);
    });

    it('is a URI of its own for every new hat', () => {
        const a = newHatUri();
        expect(a).toMatch(/^urn:uuid:/);
        expect(newHatUri()).not.toBe(a);
    });
});

describe("a room message's author line", () => {
    it('carries the hats after the name; none, the plain line', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        Object.assign(el, { showNick: true, author: 'mira', hats: [{ uri: 'urn:h', title: 'Host', hue: 120 }] });
        el.message = msg();
        document.body.appendChild(el);
        await el.updateComplete;
        const line = el.shadowRoot!.querySelector('.nick')!;
        expect(line.classList.contains('nick--hats')).toBe(true);
        expect(line.querySelector('.who')!.textContent).toBe('mira');
        expect([...line.querySelectorAll('.hat')].map((h) => h.textContent)).toEqual(['Host']);
        el.hats = [];
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.nick')!.classList.contains('nick--hats')).toBe(false);
        expect(el.shadowRoot!.querySelector('.hat')).toBeNull();
    });
});

describe("the room's hats", () => {
    async function setup() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.sent = [];
        return { transport, store };
    }

    it('lists the hats with their wearers; puts one on and takes it off by real JID, then reads them again', async () => {
        const { transport, store } = await setup();
        const hats = roomHats(store);
        expect(hats.defined(ACC, ROOM)).toBeNull();
        transport.answer('muc', 'hats', [{ uri: 'urn:h', title: 'Host' }]);
        transport.answer('muc', 'assigned_hats', [{ uri: 'urn:h', title: 'Host', jid: 'mira@x' }]);
        await flush();
        expect(hats.defined(ACC, ROOM)!.map((h) => h.title)).toEqual(['Host']);
        expect(hats.wornBy(ACC, ROOM, 'MIRA@x/phone').map((h) => h.uri)).toEqual(['urn:h']);
        transport.sent = [];
        const done = hats.toggle(ACC, ROOM, 'reed@x/pc', 'urn:h', true);
        expect(transport.calls('muc', 'assign_hat')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user: 'reed@x', uri: 'urn:h' });
        transport.answer('muc', 'assign_hat', '');
        await flush();
        transport.answer('muc', 'hats', [{ uri: 'urn:h', title: 'Host' }]);
        transport.answer('muc', 'assigned_hats', []);
        expect(await done).toBe('');
        void hats.toggle(ACC, ROOM, 'reed@x', 'urn:h', false);
        expect(transport.calls('muc', 'unassign_hat')).toHaveLength(1);
    });

    it("says only a room's disco#info naming urn:xmpp:hats:0 has them", async () => {
        const { transport, store } = await setup();
        const hats = roomHats(store);
        expect(hats.supported(ACC, ROOM)).toBe(false);
        transport.answer('muc', 'room_info', { features: ['urn:xmpp:hats:0'] });
        await flush();
        expect(hats.supported(ACC, ROOM)).toBe(true);
        expect(transport.calls('muc', 'room_info')).toHaveLength(1);
    });

    it('asks again after a room_info not yet fetched from the room, or a failed one, rather than saying no for good (RV18 L6)', async () => {
        const { transport, store } = await setup();
        const hats = roomHats(store);
        expect(hats.supported(ACC, ROOM)).toBe(false);
        // In flight: not asked twice.
        expect(hats.supported(ACC, ROOM)).toBe(false);
        expect(transport.calls('muc', 'room_info')).toHaveLength(1);
        transport.answer('muc', 'room_info', { features: [], fetched: 0 });
        await flush();
        expect(hats.supported(ACC, ROOM)).toBe(false);
        expect(transport.calls('muc', 'room_info')).toHaveLength(2);
        transport.answer('muc', 'room_info', { features: ['urn:xmpp:hats:0'], fetched: 1 });
        await flush();
        expect(hats.supported(ACC, ROOM)).toBe(true);
        expect(transport.calls('muc', 'room_info')).toHaveLength(2);
    });

    it('draws each hat with its wearers, makes one from a name and destroys one after asking', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-room-hats') as AimRoomHats;
        Object.assign(el, { store, acc: ACC, jid: ROOM });
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('muc', 'hats', [
            { uri: 'urn:h', title: 'Host', hue: 120 },
            { uri: 'urn:d', title: 'Docs' },
        ]);
        transport.answer('muc', 'assigned_hats', [{ uri: 'urn:h', title: 'Host', jid: 'mira@x' }]);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect([...root.querySelectorAll('.hats-list > li .hat')].map((h) => h.textContent)).toEqual(['Host', 'Docs']);
        expect([...root.querySelectorAll('[data-uri="urn:h"] .wearers li')].map((li) => li.getAttribute('data-jid'))).toEqual(['mira@x']);
        root.querySelector<HTMLButtonElement>('.new-hat')!.click();
        await flush();
        const dialog = store.ui.state.dialog!;
        expect(dialog.type).toBe('prompt');
        if (dialog.type === 'prompt') dialog.resolve('Ops');
        await flush();
        const made = transport.calls('muc', 'create_hat')[0]![0] as Record<string, unknown>;
        expect(made).toMatchObject({ acc: ACC, jid: ROOM, title: 'Ops' });
        expect(String(made.uri)).toMatch(/^urn:uuid:/);
        // Each row's buttons name their hat, and the wearer (RV18 L9).
        expect(root.querySelector('[data-uri="urn:d"] .destroy')!.getAttribute('aria-label')).toBe('Destroy hat: Docs');
        expect(root.querySelector('[data-uri="urn:h"] .unassign')!.getAttribute('aria-label')).toBe('Take off: Host, mira@x');
        root.querySelector<HTMLButtonElement>('[data-uri="urn:d"] .destroy')!.click();
        await flush();
        const ask = store.ui.state.dialog!;
        expect(ask.type).toBe('confirm');
        if (ask.type === 'confirm') ask.resolve(true);
        await flush();
        expect(transport.calls('muc', 'destroy_hat')[0]![0]).toEqual({ acc: ACC, jid: ROOM, uri: 'urn:d' });
    });
    it('puts a hat on someone by address from its row ("Put on…"), checking the address first, absent people too', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-room-hats') as AimRoomHats;
        Object.assign(el, { store, acc: ACC, jid: ROOM });
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('muc', 'hats', [{ uri: 'urn:h', title: 'Host' }]);
        transport.answer('muc', 'assigned_hats', []);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const put = root.querySelector<HTMLButtonElement>('[data-uri="urn:h"] .put-on')!;
        expect(put.getAttribute('aria-label')).toBe('Put on…: Host');
        put.click();
        await flush();
        let ask = store.ui.state.dialog!;
        expect(ask.type).toBe('prompt');
        if (ask.type === 'prompt') {
            expect(ask.title).toBe('Put on Host');
            ask.resolve('not an address');
        }
        await flush();
        expect(transport.calls('muc', 'assign_hat')).toHaveLength(0);
        expect(store.ui.state.toast).toBe('That is not an address.');
        put.click();
        await flush();
        ask = store.ui.state.dialog!;
        if (ask.type === 'prompt') ask.resolve(' Ilmar@Another.im/phone ');
        await flush();
        expect(transport.calls('muc', 'assign_hat')[0]![0]).toEqual({ acc: ACC, jid: ROOM, user: 'ilmar@another.im', uri: 'urn:h' });
        transport.fail('muc', 'assign_hat', 'This room has no hats');
        await flush();
        expect(store.ui.state.toast).toBe('This room has no hats');
    });
});
