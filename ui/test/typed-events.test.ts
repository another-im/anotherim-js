// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { connectivity } from '../src/state/connectivity.js';
import { roomInvites } from '../src/state/room-invites.js';
import { storageControl } from '../src/state/storage.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * libtacky 1.1.3 (#25) sends nine events typed where they crossed the wire
 * as strings: a "0" was truthy. What the app reads of them, as they come now
 * -- and as they came before, which a backend not yet updated still sends.
 */

const ACC = 'ann@another.im';

describe('events libtacky 1.1.3 sends typed', () => {
    it('conn <AuthError> relink: false is no relink, true is one, whatever came before', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const conn = connectivity(store);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized', relink: true });
        expect(conn.needsRelink(ACC)).toBe(true);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized', relink: false });
        expect(conn.needsRelink(ACC)).toBe(false);
        transport.event('conn', 'AuthError', { acc: ACC, relink: '1' });
        expect(conn.needsRelink(ACC)).toBe(true);
        transport.event('conn', 'AuthError', { acc: ACC, relink: '0' });
        expect(conn.needsRelink(ACC)).toBe(false);
    });

    it('muc <Invite> request: false is an invitation, true a request', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const invites = roomInvites(store);
        transport.event('muc', 'Invite', { acc: ACC, jid: 'a@rooms.x', from: 'p@x', request: false });
        transport.event('muc', 'Invite', { acc: ACC, jid: 'b@rooms.x', from: 'p@x', request: true });
        transport.event('muc', 'Invite', { acc: ACC, jid: 'c@rooms.x', from: 'p@x', request: '0' });
        expect(invites.rows(ACC).map((r) => [r.room, r.request])).toEqual([
            ['a@rooms.x', false],
            ['b@rooms.x', true],
            ['c@rooms.x', false],
        ]);
    });

    it('storage <MigrateProgress> done and total as numbers', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const control = storageControl(store);
        transport.event('storage', 'MigrateProgress', { done: 3, total: 8 });
        expect([control.progressDone, control.progressTotal]).toEqual([3, 8]);
    });

    it('calls <Outgoing> video: a call placed with video is one from its first event', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: 'p@x', video: true });
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's2', to: 'q@x', video: false });
        transport.event('calls', 'Active', { acc: ACC, sid: 's2', since: 1_761_400_000_000_000 });
        await flush();
        const calls = Object.values(store.state.calls);
        expect(calls.find((c) => c.sid === 's1')?.video).toBe(true);
        expect(calls.find((c) => c.sid === 's2')).toMatchObject({ video: false, state: 'active' });
    });
});
