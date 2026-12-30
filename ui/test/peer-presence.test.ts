import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { deviceTag, peerPresence } from '../src/state/peer-presence.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const JID = 'pavel@another.im';

/*
 * The chat header's status line for a contact: their one status
 * (libtacky's status module: their mood's text, one per account, else the
 * presence status of the device they used last that has one) before the
 * status of the device leading the list. The user, 2026-10-13: "if
 * contact uses 4 clients then statuses randomly disappear as clients
 * override each other"; 2026-10-27: "there is only one status".
 */
describe("a contact's status line (state/peer-presence.ts)", () => {
    async function tracking(jid = 'Pavel@another.im') {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const peer = peerPresence(store);
        peer.track(ACC, jid);
        return { transport, peer };
    }

    it("reads their one status over the device's status, with its emoji, and the device's again once it is taken back", async () => {
        const { transport, peer } = await tracking();
        expect(transport.calls('status', 'get')[0]![0]).toEqual({ acc: ACC, jid: JID });
        transport.answer('presence', 'get', { show: 'away', status: 'On the bus', priority: 0, idle_since: 0 });
        await flush();
        expect(peer.state.status).toBe('On the bus');
        transport.answer('status', 'get', { jid: JID, emoji: '📖', text: 'Writing a book', source: 'pep', expires: 0 });
        await flush();
        expect(peer.state).toMatchObject({ show: 'away', status: '📖 Writing a book', oneStatus: '📖 Writing a book', deviceStatus: 'On the bus' });

        // Another of their devices speaks up with a status of its own: the
        // one status still leads, and the devices' popover keeps each one's.
        transport.event('presence', 'Changed', { acc: ACC, jid: JID, show: 'available', status: 'At the desk' });
        expect(peer.state).toMatchObject({ show: 'available', status: '📖 Writing a book', deviceStatus: 'At the desk' });
        transport.answer('presence', 'resources', {
            phone: { show: 'away', status: 'On the bus', priority: 0, idle_since: 0, client_form: 'phone', client: {} },
            desk: { show: 'available', status: 'At the desk', priority: 5, idle_since: 0, client_form: 'pc', client: {} },
        });
        await flush();
        expect(peer.state.status).toBe('📖 Writing a book');
        expect(peer.state.resources.map((r) => r.status)).toEqual(['At the desk', 'On the bus']);

        // They changed it: one event for the account, whichever device set it.
        transport.event('status', 'Changed', { acc: ACC, jid: JID, emoji: '', text: 'Done with the book', source: 'pep' });
        expect(peer.state.status).toBe('Done with the book');
        // Someone else's is not theirs, nor is another account's.
        transport.event('status', 'Changed', { acc: ACC, jid: 'mira@another.im', emoji: '🌧️', text: 'Rain', source: 'pep' });
        transport.event('status', 'Changed', { acc: 'other@another.im', jid: JID, emoji: '🌧️', text: 'Rain', source: 'pep' });
        expect(peer.state.status).toBe('Done with the book');
        // Taken back: the device speaks again.
        transport.event('status', 'Changed', { acc: ACC, jid: JID, emoji: '', text: '', source: '' });
        expect(peer.state).toMatchObject({ status: 'At the desk', oneStatus: '' });
    });

    it('keeps their status over a cleared session, drops one answered for the peer tracked before, and does without the module', async () => {
        const { transport, peer } = await tracking();
        transport.answer('presence', 'get', { show: 'available', status: 'Here', priority: 0, idle_since: 0 });
        transport.answer('status', 'get', { jid: JID, emoji: '', text: 'Writing a book', source: 'pep', expires: 0 });
        await flush();
        expect(peer.state.status).toBe('Writing a book');
        // The session's presence is cleared (a reconnect): offline, their
        // mood still what they published, kept in tacky's store.
        transport.event('presence', 'Changed', { acc: ACC, action: 'clear' });
        expect(peer.state).toMatchObject({ show: 'offline', status: 'Writing a book', deviceStatus: '', resources: [] });

        // Another chat opened: the first peer's late answer is not the second's.
        const first = transport.calls('status', 'get')[0]![1]!;
        peer.track(ACC, 'mira@another.im');
        expect(peer.state).toMatchObject({ jid: 'mira@another.im', status: '', oneStatus: '' });
        expect(transport.calls('status', 'get')).toHaveLength(2);
        transport.deliver(['result', first, { jid: JID, emoji: '', text: 'Still writing', source: 'pep', expires: 0 }]);
        await flush();
        expect(peer.state.status).toBe('');

        // A backend without the status module: the device's status stands.
        transport.fail('status', 'get', 'unimplemented method status.get');
        transport.answer('presence', 'get', { show: 'dnd', status: 'Recording', priority: 0, idle_since: 0 });
        await flush();
        expect(peer.state).toMatchObject({ show: 'dnd', status: 'Recording', oneStatus: '' });
    });
});

/*
 * Five devices of one client: the same caps name, told apart by the
 * resource past it (the user, 2026-10-19: "i 5 devices they are with same
 * name"). ejabberd's Bind 2 resource is the client's tag, a dot and ten
 * characters of its own for the device.
 */
describe('deviceTag', () => {
    it("is the resource's own part after the client's name", () => {
        expect(deviceTag('another.im (Js)', 'another.im (Js).vIRzbUtBlU')).toBe('vIRzbUtBlU');
        expect(deviceTag('another.im (Js)', 'another.im (Js)~u8h/HVl5L/Rm')).toBe('u8h/HVl5L/Rm');
        expect(deviceTag('another.im (iOS)', 'another.im (iOS).Q2x-9fLmNa')).toBe('Q2x-9fLmNa');
        expect(deviceTag('another.im (Js)', 'another.im (Js) 482137')).toBe('482137');
        expect(deviceTag('another.im (Js)', 'another.im (Js) 482137.vIRzbUtBlU')).toBe('482137.vIRzbUtBlU');
        expect(deviceTag('another.im (Js)', 'another.im (Js) 2')).toBe('2');
    });

    it('is the whole resource where it does not start with the name, and nothing without a name or when they are one', () => {
        expect(deviceTag('Gajim', 'laptop')).toBe('laptop');
        expect(deviceTag('another.im (Js)', 'another.im (Js) at home')).toBe('another.im (Js) at home');
        expect(deviceTag('another.im (Js)', 'another.im (Js)x')).toBe('another.im (Js)x');
        expect(deviceTag('', 'another.im (Js).vIRzbUtBlU')).toBe('');
        expect(deviceTag('Conversations', 'Conversations')).toBe('');
    });
});
