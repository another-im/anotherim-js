import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { ownPresence } from '../src/state/own-presence.js';
import { fakeBackend, flush } from './fake-transport.js';
import { seededStore } from './seeded-store.js';

const ACC = 'ann@another.im';

/*
 * Who we are, for the chat list's header (ChatListHeader.qml's AccountWatch):
 * the name's lifetime and the presence's honesty, after review 2026-09-28
 * (M3) found the name learnt once and a refused presence left on show.
 */
describe('our own name and presence', () => {
    async function me() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const own = ownPresence(store);
        let changes = 0;
        own.subscribe(() => changes++);
        return { transport, own, changes: () => changes };
    }

    it('follows the vCard: a name republished during the session replaces the one first read', async () => {
        const { transport, own } = await me();
        expect(own.name(ACC)).toBe('');
        expect(transport.calls('nick', 'get')).toHaveLength(1);
        transport.answer('nick', 'get', '');
        await flush();
        // No nick: the vCard's name is asked for, and stands.
        expect(transport.calls('vcard', 'fetch')[0]![0]).toEqual({ acc: ACC, jid: ACC });
        transport.answer('vcard', 'fetch', { fn: 'Ann', nickname: '' });
        await flush();
        expect(own.name(ACC)).toBe('Ann');

        // The profile screen saved a new name: tacky says the vCard moved.
        transport.event('vcard', 'Update', { acc: ACC });
        await flush();
        expect(transport.calls('vcard', 'fetch')).toHaveLength(2);
        transport.answer('vcard', 'fetch', { fn: 'Anne', nickname: '' });
        await flush();
        expect(own.name(ACC)).toBe('Anne');

        // The name cleared: the JID stands again (the caller shows it for '').
        transport.event('vcard', 'Update', { acc: ACC });
        await flush();
        transport.answer('vcard', 'fetch', { fn: '', nickname: '' });
        await flush();
        expect(own.name(ACC)).toBe('');

        // An event emitted bare, as some of tacky's vcard paths do, still reaches the account asked.
        transport.event('vcard', 'Update', {});
        await flush();
        expect(transport.calls('vcard', 'fetch')).toHaveLength(4);
        transport.answer('vcard', 'fetch', { fn: 'Ann again', nickname: '' });
        await flush();
        expect(own.name(ACC)).toBe('Ann again');
    });

    it('lets the nick stand over the vCard, and does not ask the vCard again while a nick is set', async () => {
        const { transport, own } = await me();
        own.of(ACC);
        transport.answer('nick', 'get', 'annie');
        await flush();
        expect(own.name(ACC)).toBe('annie');
        expect(transport.calls('vcard', 'fetch')).toHaveLength(0);
        transport.event('vcard', 'Update', { acc: ACC });
        await flush();
        expect(transport.calls('vcard', 'fetch')).toHaveLength(0);
        // The nick removed later: read again, and now the vCard is asked.
        transport.event('nick', 'Changed', { acc: ACC, jid: ACC });
        await flush();
        transport.answer('nick', 'get', '');
        await flush();
        expect(transport.calls('vcard', 'fetch')).toHaveLength(1);
    });

    it('asks our presence again when the session comes up, so a first read that failed does not leave the header online over an away', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const own = ownPresence(store);
        own.of(ACC);
        transport.fail('presence', 'own', 'no such account');
        await flush();
        expect(own.of(ACC).show).toBe('available');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(transport.calls('presence', 'own')).toHaveLength(2);
        transport.answer('presence', 'own', { show: 'away', status: '', priority: 0 });
        await flush();
        expect(own.of(ACC).show).toBe('away');
        expect(own.line(ACC)).toBe('Away');
        // An account never asked about is not read for the header.
        transport.event('conn', 'State', { acc: 'bob@another.im', state: 'connected' });
        await flush();
        expect(transport.calls('presence', 'own').filter((c) => c[0].acc === 'bob@another.im')).toHaveLength(0);
    });

    it('shows a presence being set at once, publishes the status as our one status (status set) and the show after it, and puts the old one back when the backend refuses', async () => {
        const { transport, own } = await me();
        own.of(ACC);
        transport.answer('presence', 'own', { show: 'away', status: 'brb', priority: 0 });
        await flush();
        expect(own.line(ACC)).toBe('brb');

        const setting = own.set(ACC, 'dnd', ' In a meeting ', ' 💼 ');
        expect(own.of(ACC)).toMatchObject({ show: 'dnd', status: '💼 In a meeting' });
        // The text and the emoji are the account's one status (libtacky's
        // status set: our mood, mirrored into every device's <status/>),
        // one for every device of ours (the user, 2026-10-13: four clients
        // overriding each other's statuses), not this device's own.
        expect(transport.calls('status', 'set')[0]![0]).toEqual({ acc: ACC, emoji: '💼', text: 'In a meeting' });
        transport.answer('status', 'set', '');
        await flush();
        // Then the show, with the status following the mood.
        expect(transport.calls('presence', 'set')[0]![0]).toEqual({ acc: ACC, show: 'dnd', follow_mood: true });
        transport.fail('presence', 'set', 'not connected');
        await expect(setting).rejects.toBeTruthy();
        // The header does not claim what the sheet's error says was not set.
        expect(own.of(ACC)).toMatchObject({ show: 'away', status: 'brb' });
        expect(own.line(ACC)).toBe('brb');

        // No status typed while one stands: it is taken back, and the
        // status follows it (empty) on every device of ours.
        const ok = own.set(ACC, 'chat', '');
        await flush();
        expect(transport.calls('status', 'clear')[0]![0]).toEqual({ acc: ACC });
        transport.answer('status', 'clear', '');
        await flush();
        expect(transport.calls('presence', 'set').at(-1)![0]).toEqual({ acc: ACC, show: 'chat', follow_mood: true });
        transport.answer('presence', 'set', null);
        await ok;
        expect(own.line(ACC)).toBe('Free to chat');
        transport.event('presence', 'Own', { acc: ACC, show: 'chat', status: 'here', priority: 0 });
        expect(own.line(ACC)).toBe('here');
    });

    it("sends an emoji alone, takes nothing back when none stands, and falls back to this device's status where the server takes no mood", async () => {
        const { transport, own } = await me();
        own.of(ACC);
        transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();

        // Nothing stands and nothing is typed: no empty <mood/> goes out.
        let setting = own.set(ACC, 'away', '');
        await flush();
        expect(transport.calls('status', 'clear')).toHaveLength(0);
        expect(transport.calls('presence', 'set').at(-1)![0]).toEqual({ acc: ACC, show: 'away', follow_mood: true });
        transport.answer('presence', 'set', null);
        await setting;

        // An emoji with no text is a status of its own.
        setting = own.set(ACC, 'available', '', '🌴');
        await flush();
        expect(transport.calls('status', 'set').at(-1)![0]).toEqual({ acc: ACC, emoji: '🌴' });
        transport.answer('status', 'set', '');
        await flush();
        transport.answer('presence', 'set', null);
        await setting;
        expect(own.line(ACC)).toBe('🌴');

        // A server without PEP refuses the publish: the line goes as this
        // device's own status, as it did before 0.5.2, and the set succeeds.
        setting = own.set(ACC, 'dnd', 'Heads down', '🎧');
        await flush();
        transport.fail('status', 'set', 'Could not publish the mood: feature-not-implemented');
        await flush();
        expect(transport.calls('presence', 'set').at(-1)![0]).toEqual({ acc: ACC, show: 'dnd', status: '🎧 Heads down' });
        transport.answer('presence', 'set', null);
        await setting;
        expect(own.line(ACC)).toBe('🎧 Heads down');

        // Taking it back where the clear is refused: the status follows
        // whatever mood there is.
        setting = own.set(ACC, 'xa', '');
        await flush();
        transport.fail('status', 'clear', 'no such module');
        await flush();
        expect(transport.calls('presence', 'set').at(-1)![0]).toEqual({ acc: ACC, show: 'xa', follow_mood: true });
        transport.answer('presence', 'set', null);
        await setting;
    });

    it('does not roll back over an <Own> that moved the presence while the set was in flight', async () => {
        const { transport, own } = await me();
        own.of(ACC);
        transport.answer('presence', 'own', { show: 'available', status: '', priority: 0 });
        await flush();
        const setting = own.set(ACC, 'dnd', 'busy');
        // Another device of ours set something meanwhile: the backend's word stands over the rollback.
        transport.event('presence', 'Own', { acc: ACC, show: 'xa', status: 'gone', priority: 0 });
        await flush();
        transport.fail('status', 'set', 'not connected');
        await flush();
        transport.fail('presence', 'set', 'not connected');
        await expect(setting).rejects.toBeTruthy();
        expect(own.of(ACC)).toMatchObject({ show: 'xa', status: 'gone' });
    });
});
