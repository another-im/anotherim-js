import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { peerPresence } from '../src/state/peer-presence.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const JID = 'pavel@another.im';

/*
 * The chat header's status line for a contact: their mood's text (XEP-0107
 * over PEP, one per account) before the status of the device they used
 * last. The user, 2026-10-13: "if contact uses 4 clients then statuses
 * randomly disappear as clients override each other".
 */
describe("a contact's status line (state/peer-presence.ts)", () => {
    async function tracking(jid = 'Pavel@another.im') {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const peer = peerPresence(store);
        peer.track(ACC, jid);
        return { transport, peer };
    }

    it("reads their mood's text over the device's status, and the device's again once the mood is taken back", async () => {
        const { transport, peer } = await tracking();
        expect(transport.calls('mood', 'get')[0]![0]).toEqual({ acc: ACC, jid: JID });
        transport.answer('presence', 'get', { show: 'away', status: 'On the bus', priority: 0, idle_since: 0 });
        await flush();
        expect(peer.state.status).toBe('On the bus');
        transport.answer('mood', 'get', { jid: JID, mood: 'undefined', text: 'Writing a book', received: 1 });
        await flush();
        expect(peer.state).toMatchObject({ show: 'away', status: 'Writing a book', moodText: 'Writing a book', deviceStatus: 'On the bus' });

        // Another of their devices speaks up with a status of its own: the
        // mood still leads, and the devices' popover keeps each one's.
        transport.event('presence', 'Changed', { acc: ACC, jid: JID, show: 'available', status: 'At the desk' });
        expect(peer.state).toMatchObject({ show: 'available', status: 'Writing a book', deviceStatus: 'At the desk' });
        transport.answer('presence', 'resources', {
            phone: { show: 'away', status: 'On the bus', priority: 0, idle_since: 0, client_form: 'phone', client: {} },
            desk: { show: 'available', status: 'At the desk', priority: 5, idle_since: 0, client_form: 'pc', client: {} },
        });
        await flush();
        expect(peer.state.status).toBe('Writing a book');
        expect(peer.state.resources.map((r) => r.status)).toEqual(['At the desk', 'On the bus']);

        // They changed their mood: one event for the account, whichever device set it.
        transport.event('mood', 'Changed', { acc: ACC, jid: JID, mood: 'happy', text: 'Done with the book', received: 2 });
        expect(peer.state.status).toBe('Done with the book');
        // Someone else's is not theirs, nor is another account's.
        transport.event('mood', 'Changed', { acc: ACC, jid: 'mira@another.im', mood: 'sad', text: 'Rain', received: 3 });
        transport.event('mood', 'Changed', { acc: 'other@another.im', jid: JID, mood: 'sad', text: 'Rain', received: 3 });
        expect(peer.state.status).toBe('Done with the book');
        // A mood with a value and no text says nothing for the line: the device does.
        transport.event('mood', 'Changed', { acc: ACC, jid: JID, mood: 'happy', text: '', received: 4 });
        expect(peer.state.status).toBe('At the desk');
        transport.event('mood', 'Changed', { acc: ACC, jid: JID, mood: '', text: '', received: 0 });
        expect(peer.state).toMatchObject({ status: 'At the desk', moodText: '' });
    });

    it("keeps their mood over a cleared session, drops one answered for the peer tracked before, and does without the module", async () => {
        const { transport, peer } = await tracking();
        transport.answer('presence', 'get', { show: 'available', status: 'Here', priority: 0, idle_since: 0 });
        transport.answer('mood', 'get', { jid: JID, mood: 'undefined', text: 'Writing a book', received: 1 });
        await flush();
        expect(peer.state.status).toBe('Writing a book');
        // The session's presence is cleared (a reconnect): offline, their
        // mood still what they published, kept in tacky's store.
        transport.event('presence', 'Changed', { acc: ACC, action: 'clear' });
        expect(peer.state).toMatchObject({ show: 'offline', status: 'Writing a book', deviceStatus: '', resources: [] });

        // Another chat opened: the first peer's late mood answer is not the second's.
        const first = transport.calls('mood', 'get')[0]![1]!;
        peer.track(ACC, 'mira@another.im');
        expect(peer.state).toMatchObject({ jid: 'mira@another.im', status: '', moodText: '' });
        expect(transport.calls('mood', 'get')).toHaveLength(2);
        transport.deliver(['result', first, { jid: JID, mood: 'happy', text: 'Still writing', received: 5 }]);
        await flush();
        expect(peer.state.status).toBe('');

        // A backend without the mood module: the device's status stands.
        transport.fail('mood', 'get', 'unimplemented method mood.get');
        transport.answer('presence', 'get', { show: 'dnd', status: 'Recording', priority: 0, idle_since: 0 });
        await flush();
        expect(peer.state).toMatchObject({ show: 'dnd', status: 'Recording', moodText: '' });
    });
});
