// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { HistorySync, historyDeviceName, shortFingerprint } from '../src/state/history-sync.js';
import { forgetLocal } from '../src/state/local-keys.js';
import { historyRows } from '../src/views/account-fields.js';
import type { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * Encrypted history between the account's own devices (libtacky's
 * `history`): the switch, the account page's one line, and no question on
 * the device that is asked (libtacky 1.3.11 answers a verified device by
 * itself).
 */

const FP = 'ab12cd34'.repeat(8);
const status = (over: Record<string, unknown> = {}) => ({ mode: 'auto', unreadable: 0, verified: 1, online: 1, pulling: false, ...over });

async function world() {
    const { transport, backend } = await fakeBackend();
    let made: HistorySync | undefined;
    const store = {
        backend,
        feature: (_key: string, make: (s: Store) => HistorySync) => (made ??= make(store as unknown as Store)),
    } as unknown as Store;
    const sync = store.feature('history-sync', (s) => new HistorySync(s));
    let told = 0;
    sync.subscribe(() => told++);
    return { transport, store, sync, told: () => told };
}

/** Answer the status read out now. */
async function answer(transport: FakeTransport, st: Record<string, unknown>) {
    transport.answer('history', 'status', st as never);
    await flush();
}

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

describe('HistorySync, the switch', () => {
    it('reads history_sync, falls back to history_relay while it is unset, and is off at "0"', async () => {
        const { transport, sync } = await world();
        expect(sync.on(ACCOUNT)).toBeNull();
        expect(sync.on(ACCOUNT)).toBeNull();
        expect(transport.calls('setting', 'get').map((c) => c[0])).toEqual([{ acc: ACCOUNT, key: 'history_sync' }]);
        transport.answer('setting', 'get', '');
        await flush();
        expect(transport.calls('setting', 'get').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_relay' });
        transport.answer('setting', 'get', '0');
        await flush();
        expect(sync.on(ACCOUNT)).toBe(false);

        const other = 'second@example.org';
        sync.on(other);
        transport.answer('setting', 'get', '1');
        await flush();
        expect(sync.on(other)).toBe(true);
        // history_sync said it: the old key is not read.
        expect(transport.calls('setting', 'get').filter((c) => c[0].acc === other)).toHaveLength(1);
    });

    it('is on when neither is set, and asks again after a failed read', async () => {
        const { transport, sync } = await world();
        sync.on(ACCOUNT);
        transport.fail('setting', 'get', 'offline');
        await flush();
        expect(sync.on(ACCOUNT)).toBeNull();
        transport.answer('setting', 'get', '');
        await flush();
        transport.answer('setting', 'get', '');
        await flush();
        expect(sync.on(ACCOUNT)).toBe(true);
    });

    it('writes history_sync, never history_relay, and asks at once when turned on', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, false);
        expect(sync.on(ACCOUNT)).toBe(false);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_sync', value: '0' });
        expect(transport.calls('history', 'ask')).toHaveLength(0);
        sync.set(ACCOUNT, true);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ acc: ACCOUNT, key: 'history_sync', value: '1' });
        expect(transport.calls('history', 'ask')[0]![0]).toEqual({ acc: ACCOUNT });
        expect(transport.calls('setting', 'set').some((c) => c[0].key === 'history_relay')).toBe(false);
        expect(transport.calls('setting', 'get')).toHaveLength(0);
    });
});

describe('HistorySync, the line', () => {
    it('says nothing while off or unread', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, false);
        expect(sync.line(ACCOUNT)).toBeNull();
        expect(transport.calls('history', 'status')).toHaveLength(0);
        sync.set(ACCOUNT, true);
        expect(sync.line(ACCOUNT)).toBeNull();
        await answer(transport, status({ mode: 'off' }));
        expect(sync.line(ACCOUNT)).toBeNull();
    });

    it('asks for a verification while no other device is verified, and only when there is one to verify', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, true);
        sync.line(ACCOUNT);
        await answer(transport, status({ verified: 0, online: 0, unreadable: 0 }));
        expect(sync.line(ACCOUNT)).toBeNull();
        sync.refresh(ACCOUNT);
        await answer(transport, status({ verified: 0, online: 1 }));
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'verify' });
        sync.refresh(ACCOUNT);
        await answer(transport, status({ verified: 0, online: 0, unreadable: 12 }));
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'verify' });
    });

    it('counts the chats of a pull, and is up to date after', async () => {
        const { transport, sync } = await world();
        sync.set(ACCOUNT, true);
        sync.line(ACCOUNT);
        await answer(transport, status());
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'current' });

        transport.event('history', 'Received', { acc: ACCOUNT, count: 3, chats: [], device: 4242 });
        await answer(transport, status({ pulling: true }));
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'fetching', done: 0, total: 0 });
        transport.event('history', 'Progress', { acc: ACCOUNT, device: 4242, done: 2, total: 5, kept: 80 });
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'fetching', done: 2, total: 5 });
        // A Progress reads nothing again: one comes per chat.
        expect(transport.calls('history', 'status')).toHaveLength(2);

        transport.event('history', 'Pulled', { acc: ACCOUNT, device: 4242, kept: 200 });
        await answer(transport, status());
        expect(sync.line(ACCOUNT)).toEqual({ kind: 'current' });
    });

    it('reads again when a device of ours is verified, not for a contact’s', async () => {
        const { transport, sync } = await world();
        sync.status(ACCOUNT);
        await answer(transport, status({ verified: 0 }));
        transport.event('omemo', 'TrustChanged', { acc: ACCOUNT, jid: 'pavel@another.im', device: 7, state: 'verified' });
        expect(transport.calls('history', 'status')).toHaveLength(1);
        transport.event('omemo', 'TrustChanged', { acc: ACCOUNT, jid: ACCOUNT, device: 4242, state: 'verified' });
        expect(transport.calls('history', 'status')).toHaveLength(2);
        transport.event('omemo', 'LinkVerified', { acc: ACCOUNT, device: 4242, role: 'shown' });
        expect(transport.calls('history', 'status')).toHaveLength(3);
    });

    it('words a device and its key short', () => {
        expect(historyDeviceName('Laptop', 4242)).toBe('Laptop');
        expect(historyDeviceName('', 4242)).toBe('Device 4242');
        expect(shortFingerprint('ab12 cd34 ef56')).toBe('ab12cd34');
    });
});

describe('HistorySync, a device that asks', () => {
    it('puts no question up and allows or denies nothing: libtacky answers a verified device by itself', async () => {
        const { transport, sync, told } = await world();
        const before = told();
        transport.event('history', 'Asked', { acc: ACCOUNT, device: 4242, label: 'Laptop', fingerprint: FP });
        await flush();
        expect(told()).toBe(before);
        expect('pending' in sync).toBe(false);
        expect(transport.calls('history', 'allow')).toHaveLength(0);
        expect(transport.calls('history', 'deny')).toHaveLength(0);
    });
});

describe('HistorySync, a chat with unreadable messages', () => {
    it('asks for the chat once a minute at most, and not while off', async () => {
        const { transport, sync } = await world();
        sync.askChat(ACCOUNT, 'pavel@another.im', 1000);
        sync.askChat(ACCOUNT, 'pavel@another.im', 2000);
        expect(transport.calls('history', 'ask').map((c) => c[0])).toEqual([{ acc: ACCOUNT, jid: 'pavel@another.im' }]);
        sync.askChat(ACCOUNT, 'tea@rooms.example.net', 2000);
        sync.askChat(ACCOUNT, 'pavel@another.im', 62_000);
        expect(transport.calls('history', 'ask')).toHaveLength(3);
        sync.set(ACCOUNT, false);
        sync.askChat(ACCOUNT, 'reed@example.net', 70_000);
        expect(transport.calls('history', 'ask')).toHaveLength(3);
    });
});

describe('HistorySync, a device on an old version', () => {
    const outdated = (transport: FakeTransport, device: number, label: string) =>
        transport.event('history', 'DeviceOutdated', { acc: ACCOUNT, device, jid: `${ACCOUNT}/x`, label });

    it('is said once in the app and stands as one line by its name or number while history status lists it, until put away, updated or the account goes', async () => {
        const { transport, store, sync } = await world();
        const toast = vi.fn();
        (store as unknown as { ui: unknown }).ui = { toast };
        sync.set(ACCOUNT, true);
        sync.line(ACCOUNT);
        await answer(transport, status());
        const draw = (s: Store) => {
            const box = document.createElement('div');
            render(historyRows(s, ACCOUNT), box);
            return { lines: [...box.querySelectorAll('.history-outdated .title')].map((x) => x.textContent!.trim()), current: !!box.querySelector('.history-line.current'), box };
        };
        const old = (...devices: Array<[number, string]>) => status({ outdated: devices.map(([device, label]) => ({ device, jid: `${ACCOUNT}/x`, label })) });
        expect(draw(store)).toMatchObject({ lines: [], current: true });
        const said = ['Laptop runs an old version. Update it.', 'Device 77 runs an old version. Update it.'];
        outdated(transport, 4242, 'Laptop');
        await answer(transport, old([4242, 'Laptop']));
        outdated(transport, 77, '');
        await answer(transport, old([4242, 'Laptop'], [77, '']));
        expect(draw(store)).toMatchObject({ lines: said, current: false });
        expect(toast.mock.calls.map(([w]) => w)).toEqual(said);
        // A page that was not there to hear it (a restart).
        const again = await world();
        again.sync.set(ACCOUNT, true);
        again.sync.outdated(ACCOUNT);
        await answer(again.transport, old([4242, 'Laptop'], [77, '']));
        expect(draw(again.store).lines).toEqual(said);
        draw(store).box.querySelector<HTMLButtonElement>('.history-outdated')!.click();
        expect(draw(store).lines).toEqual([said[1]]);
        // Updated: gone by itself.
        sync.refresh(ACCOUNT);
        await answer(transport, old([4242, 'Laptop']));
        expect(draw(store)).toMatchObject({ lines: [], current: true });
        // Told of anew (updated, then put back): the line put away stands again.
        outdated(transport, 4242, 'Laptop');
        await answer(transport, old([4242, 'Laptop']));
        expect(draw(store).lines).toEqual([said[0]]);
        sync.dismissOutdated(ACCOUNT, 4242);
        forgetLocal(ACCOUNT);
        expect(localStorage.getItem('anotherim.outdatedDismissed')).toBeNull();
    });
});
