import { fakeIdb } from './views1-cov-idb.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { StorageControl, mockDeviceUnlockShell, storageControl, type DeviceUnlockShell } from '../src/state/storage.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { autoAnswer, begunStore, fakeShell, until } from './state-cov-helpers.js';
import { WAIT } from './timing.js';

/*
 * The mock build's stand-in for the Android shell's key store
 * (`?keyring=android` and its kinds) driven through the storage control as
 * the gate and Preferences drive it, over the mock backend; and the
 * storage control's ways a shell or the backend fails.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(ok: () => boolean, what: string, ms = WAIT.timeout) {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`never: ${what}`);
        await wait(5);
    }
}

async function stop(backend: Backend) {
    await wait(80);
    await backend.stop();
}

type MockOptions = ConstructorParameters<typeof MockTransport>[0];

/** A store over the mock backend with the mock phone shell of `kind`, begun. */
async function phoneStore(kind: string, options: MockOptions = {}) {
    const transport = new MockTransport({ autoScript: false, accounts: [], ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    const shell = mockDeviceUnlockShell(store, kind);
    const c = store.feature('storage', (s) => new StorageControl(s, shell));
    const sent: Array<[string, Record<string, unknown>]> = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
        if (module === 'storage') sent.push([method, args ?? {}]);
        return request(module, method, args as never);
    }) as typeof backend.request;
    void store.begin();
    await waitFor(() => store.state.storageStatus !== undefined && (store.state.storageStatus as string) !== '', 'the status');
    return { backend, store, shell, c, sent };
}

afterEach(() => {
    delete androidCallbacks().__anotherDeviceUnlock;
    vi.restoreAllMocks();
});

describe('the mock phone’s key store', () => {
    it('encrypts a plaintext store with its key alone and splits it; asked again, it finds the store already its own', async () => {
        const { backend, store, shell, c, sent } = await phoneStore('android');
        await waitFor(() => !store.state.storageBlocked, 'the plaintext store open');
        expect(shell.deviceUnlockSaved()).toBe(false);
        expect(await c.encryptWithDevice()).toBe(true);
        expect(c.error).toBe('');
        expect(shell.deviceUnlockSaved()).toBe(true);
        expect([c.slots, c.split, c.mainSlots]).toEqual([['device'], true, ['device']]);
        expect(c.tier).toBe('main');
        expect([c.deviceHardware, c.deviceStrongBox]).toEqual([true, true]);
        expect(sent.filter(([m]) => m === 'encrypt')).toHaveLength(1);
        expect(store.state.storageStatus).toBe('unlocked');

        // Encrypted already, with this phone's key in its slot: nothing to do, and no error.
        expect(await c.encryptWithDevice()).toBe(true);
        expect(sent.filter(([m]) => m === 'encrypt')).toHaveLength(1);
        await stop(backend);
    });

    it('refuses to encrypt a store it holds no key of', async () => {
        const { backend, store, c } = await phoneStore('android-keystore', { storageStatus: 'locked' });
        await waitFor(() => store.state.storageStatus === 'locked', 'locked');
        expect(await c.encryptWithDevice()).toBe(false);
        expect(c.error).toBe('storage is not plaintext');
        // The Keystore without StrongBox: hardware, not StrongBox.
        expect([c.deviceHardware, c.deviceStrongBox]).toEqual([true, false]);
        await stop(backend);
    });

    it('a phone with no secure screen lock says its key is not held by hardware', async () => {
        const { backend, c } = await phoneStore('android-nolock');
        expect([c.deviceHardware, c.deviceStrongBox, c.overLockScreen]).toEqual([false, false, false]);
        await stop(backend);
    });

    it('adds its key beside the passphrase, splits with the passphrase, opens the messages with both keys, and forgets them', async () => {
        const { backend, store, shell, c, sent } = await phoneStore('android', { storageStatus: 'locked' });
        await waitFor(() => store.state.storageStatus === 'locked', 'locked');
        // No key kept: the start's attempt does not run, and the messages cannot be opened by it.
        expect(await c.unlockWithDevice()).toBe(false);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(await c.unlockMainWithDevice()).toBe(false);
        // The shell keeps no key: gone, not a refusal (state/storage.ts presenceFailure).
        expect(c.mainFailure).toBe('gone');

        await c.unlock('hunter2');
        await waitFor(() => store.state.storageStatus === 'unlocked', 'unlocked by the passphrase');
        await c.setDeviceUnlock(true);
        expect(c.deviceOn).toBe(true);
        expect(sent.find(([m]) => m === 'set_device_key')![1]).toEqual({ key: expect.any(String) });

        // Off: the phone forgets both keys; the store keeps its passphrase.
        await c.setDeviceUnlock(false);
        expect(shell.deviceUnlockSaved()).toBe(false);
        expect(c.deviceOn).toBe(false);

        await c.setDeviceUnlock(true);
        expect(await c.splitWithDevice('hunter2')).toBe(true);
        expect(sent.find(([m]) => m === 'split')![1]).toEqual({ passphrase: 'hunter2', mainKey: expect.any(String) });
        expect(c.split).toBe(true);
        await stop(backend);
    });

    it('splits a store opened with its key alone by `split`, no passphrase', async () => {
        const { backend, store, c, sent } = await phoneStore('android', { storageStatus: 'unlocked', deviceKey: btoa('x'.repeat(32)), keyOnly: true });
        await waitFor(() => store.state.storageStatus === 'unlocked', 'unlocked');
        await c.setDeviceUnlock(true);
        expect(await c.splitWithDevice()).toBe(true);
        expect(sent.find(([m]) => m === 'split')![1]).toEqual({ mainKey: expect.any(String) });
        expect(c.split).toBe(true);
        await stop(backend);
    });

    it('the keys it kept open the store at the next start, the messages with both in one request', async () => {
        // The phone outlives the page: one shell over two starts' stores.
        const holder: { api: Store['api'] } = { api: null as never };
        const shell = mockDeviceUnlockShell(holder as unknown as Store, 'android');
        const first = await phoneStore('android');
        holder.api = first.store.api;
        const c1 = new StorageControl(first.store, shell);
        await waitFor(() => !first.store.state.storageBlocked, 'open');
        expect(await c1.encryptWithDevice()).toBe(true);
        const key = first.sent.find(([m]) => m === 'encrypt')![1].key as string;
        await stop(first.backend);

        const next = await phoneStore('android', { storageStatus: 'locked', deviceKey: key, keyOnly: true });
        holder.api = next.store.api;
        const c2 = new StorageControl(next.store, shell);
        await waitFor(() => next.store.state.storageStatus === 'locked', 'locked');
        expect(await c2.unlockMainWithDevice()).toBe(true);
        const unlock = next.sent.find(([m]) => m === 'unlock')![1];
        expect(unlock).toEqual({ key, mainKey: expect.any(String) });
        expect(next.store.state.storageStatus).toBe('unlocked');
        await stop(next.backend);

        const third = await phoneStore('android', { storageStatus: 'locked', deviceKey: key, keyOnly: true });
        holder.api = third.store.api;
        const c3 = new StorageControl(third.store, shell);
        await waitFor(() => third.store.state.storageStatus === 'locked', 'locked');
        expect(await c3.unlockWithDevice()).toBe(true);
        expect(third.sent.find(([m]) => m === 'unlock')![1]).toEqual({ key });
        await stop(third.backend);
    });
});

describe('a phone shell that throws', () => {
    function throwing(over: Partial<DeviceUnlockShell> = {}): DeviceUnlockShell {
        return {
            deviceUnlockSaved: () => true,
            deviceUnlock: () => undefined,
            deviceUnlockHardware: () => {
                throw new Error('binder died');
            },
            deviceUnlockStrongBox: () => {
                throw new Error('binder died');
            },
            deviceLocked: () => {
                throw new Error('binder died');
            },
            ...over,
        };
    }

    it('reads a shell that cannot say as one that does not know, and not over the lock screen', async () => {
        const { store } = await begunStore('unlocked');
        const c = new StorageControl(store, throwing());
        expect(c.deviceHardware).toBeNull();
        expect(c.deviceStrongBox).toBeNull();
        expect(c.overLockScreen).toBe(false);
        expect(c.overLockScreenLive).toBe(true);
        // Before `storage info` answered, no tier is known.
        expect(c.tier).toBe('');
    });
});

describe('the storage control and the backend', () => {
    it('opens the messages with the passphrase from call', async () => {
        const { transport, store } = await begunStore('locked');
        const c = storageControl(store);
        const done = c.unlockMain('hunter2');
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ passphrase: 'hunter2' });
        transport.fail('storage', 'unlock', 'incorrect passphrase');
        await done;
        expect(c.error).toBe('incorrect passphrase');
        expect(c.busy).toBe(false);
    });

    it('a start over the backend refuses says why and lets the gate go', async () => {
        const { transport, store } = await begunStore('locked');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        desktopKey(store, fakeShell({}).load);
        const c = storageControl(store);
        const done = c.startOver();
        expect(c.startingOver).toBe(true);
        await until(() => transport.calls('storage', 'destroy').length > 0, 'storage destroy');
        transport.fail('storage', 'destroy', 'storage is busy');
        await done;
        expect(c.startingOver).toBe(false);
        expect(c.error).toBe('storage is busy');
        expect(warn).toHaveBeenCalledWith('anotherim: the store was not started over', 'storage is busy');
    });

    it('Start over forgets the page\u2019s own entries naming accounts and chats (the audit of 2026-10-27, U13)', async () => {
        const kept = fakeLocalStorage({
            'anotherim.front': 'ann@another.im',
            'anotherim.room-level-ends': '{"ann@another.im\\u001fpond@muc.another.im":{"at":1,"back":"always"}}',
            'anotherim.plainNotice.closed': '["ann@another.im mira@example.org"]',
            'anotherim.theme': 'dark',
        });
        try {
            const deleted: string[] = [];
            const { indexedDB: idb } = fakeIdb();
            vi.stubGlobal('indexedDB', { open: idb.open.bind(idb), deleteDatabase: (name: string) => (deleted.push(name), {}) });
            const { transport, store } = await begunStore('locked');
            desktopKey(store, fakeShell({}).load);
            const c = storageControl(store);
            const done = c.startOver();
            await until(() => transport.calls('storage', 'destroy').length > 0, 'storage destroy');
            transport.answer('storage', 'destroy', null);
            await done;
            // The names the service worker's notices use, and the push keys.
            expect(deleted).toContain('anotherim-push');
            expect([...kept.keys()]).toEqual(['anotherim.theme']);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('a status that cannot be read after an action is said', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        const undo = autoAnswer(transport, { 'storage.request_decrypt': null, 'storage.status': new Error('backend gone') });
        const c = storageControl(store);
        await c.requestDecrypt();
        expect(c.error).toBe('backend gone');
        undo();
    });
});

/** A localStorage of the page's own (node has none). */
function fakeLocalStorage(seed: Record<string, string>): Map<string, string> {
    const m = new Map(Object.entries(seed));
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, String(v)),
        removeItem: (k: string) => void m.delete(k),
    });
    return m;
}
