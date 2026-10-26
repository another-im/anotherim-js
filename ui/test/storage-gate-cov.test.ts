// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { StorageControl } from '../src/state/storage.js';
import '../src/views/storage-gate.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';
import { until } from './views2-cov-helpers.js';

/*
 * The storage gate's passphrase for the messages (a split store in `call`
 * whose presence key is gone): typed and sent as `storage unlock`, nothing
 * sent while the field is empty, and a refusal said on the card.
 */

const ENCLAVE = { available: true, hardware: true, kind: 'secure-enclave' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
    document.body.replaceChildren();
    delete androidCallbacks().__anotherDeviceUnlock;
    delete androidCallbacks().__anotherOverLockScreen;
    delete androidCallbacks().__anotherDeviceLocked;
});

async function callGate() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call' }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    desktopKey(store, async () => (async (cmd: string) => (cmd === 'presence_key_probe' ? ENCLAVE : null)) as never);
    const unlocks: Args[] = [];
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a?: Args) => {
        if (m === 'storage' && n === 'unlock') {
            unlocks.push(a ?? {});
            return a?.passphrase === 'hunter2' ? Promise.resolve(null) : Promise.reject(new Error('incorrect passphrase'));
        }
        return request(m, n, a);
    }) as Backend['request'];
    await store.begin();
    const el = document.createElement('aim-storage-gate') as AimStorageGate;
    el.store = store;
    el.status = 'call';
    document.body.replaceChildren(el);
    await el.updateComplete;
    await wait(20);
    await el.updateComplete;
    return { backend, store, el, root: el.shadowRoot!, unlocks };
}

const submit = (root: ShadowRoot) => root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

async function typePass(el: AimStorageGate, value: string) {
    const pass = el.shadowRoot!.querySelector<HTMLInputElement>('#pass')!;
    pass.value = value;
    pass.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

describe("the gate's passphrase for the messages", () => {
    it('sends nothing while empty, says a wrong one was refused, and sends the right one', async () => {
        const { backend, el, root, unlocks } = await callGate();
        expect(root.querySelector('#pass')).not.toBeNull();
        submit(root);
        await wait(5);
        expect(unlocks).toEqual([]);
        await typePass(el, 'wrong');
        submit(root);
        await until(() => !!root.querySelector('.why')?.textContent?.includes('incorrect passphrase'));
        expect(root.querySelector('.why')!.textContent).toContain('incorrect passphrase');
        expect(unlocks).toEqual([{ passphrase: 'wrong' }]);
        await typePass(el, 'hunter2');
        submit(root);
        await until(() => unlocks.length === 2);
        await wait(10);
        await el.updateComplete;
        expect(unlocks[1]).toEqual({ passphrase: 'hunter2' });
        expect(root.querySelector('.why')?.textContent ?? '').not.toContain('incorrect passphrase');
        await backend.stop();
    });
});

describe('a phone with no secure screen lock', () => {
    it('says the key to the messages is not protected by hardware', async () => {
        const shell = {
            deviceUnlockSaved: () => true,
            deviceUnlock: () => undefined,
            deviceUnlockSplit: () => undefined,
            deviceUnlockPrompt: () => undefined,
            deviceUnlockHardware: () => false,
            deviceLocked: () => true,
        };
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'call' }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        desktopKey(store, null);
        store.feature('storage', (st) => new StorageControl(st, shell));
        await store.begin();
        const el = document.createElement('aim-storage-gate') as AimStorageGate;
        el.store = store;
        el.status = 'call';
        document.body.replaceChildren(el);
        await until(() => !!el.shadowRoot?.querySelector('.not-hardware'));
        expect(el.shadowRoot!.querySelector('.not-hardware')!.textContent).toBe(
            'This phone has no secure screen lock, so the key that opens your messages is not protected by hardware.',
        );
        await backend.stop();
    });
});
