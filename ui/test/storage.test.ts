import { describe, expect, it } from 'vitest';
import { StorageControl } from '../src/state/storage.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('StorageControl', () => {
    async function opened(status = 'plaintext') {
        const { transport, store } = await setup();
        const begun = store.begin();
        transport.answer('storage', 'status', status);
        await flush();
        void begun;
        return { transport, store, c: new StorageControl(store) };
    }

    it('sends each action as a request and asks for the status again after it', async () => {
        const { transport, store, c } = await opened('plaintext');
        const before = transport.calls('storage', 'status').length;
        const done = c.requestEncrypt();
        expect(transport.calls('storage', 'request_encrypt')[0]![1]).toBeTypeOf('number');
        expect(c.busy).toBe(true);
        transport.answer('storage', 'request_encrypt', null);
        await flush();
        expect(transport.calls('storage', 'status')).toHaveLength(before + 1);
        transport.answer('storage', 'status', 'pending-encrypt');
        await done;
        // Asked for from inside a running app, it is for the next start: the
        // gate stays up only at startup.
        expect(store.state.storageStatus).toBe('pending-encrypt');
        expect(store.state.storageBlocked).toBe(false);
        expect(c.busy).toBe(false);
    });

    it('puts a refused action in `error`, and follows <MigrateProgress>', async () => {
        const { transport, c } = await opened('plaintext');
        const done = c.requestDecrypt();
        transport.fail('storage', 'request_decrypt', 'storage is not unlocked');
        await done;
        expect([c.busy, c.error]).toEqual([false, 'storage is not unlocked']);
        transport.event('storage', 'MigrateProgress', { done: 2, total: 5 });
        expect([c.progressDone, c.progressTotal]).toEqual([2, 5]);
    });

    it('unlocks, encrypts and decrypts with the arguments StorageController sends', async () => {
        const { transport, c } = await opened('locked');
        void c.unlock('hunter2');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ passphrase: 'hunter2' });
        transport.answer('storage', 'unlock', null);
        await flush();
        transport.answer('storage', 'status', 'pending-encrypt');
        await flush();
        void c.encrypt('new one');
        expect(transport.calls('storage', 'encrypt')[0]![0]).toEqual({ passphrase: 'new one' });
        transport.answer('storage', 'encrypt', null);
        await flush();
        transport.answer('storage', 'status', 'pending-decrypt');
        await flush();
        void c.decrypt();
        expect(transport.calls('storage', 'decrypt')[0]![0]).toEqual({});
        void c.cancelPending();
    });

    it('re-asks the status on <Unlocked> and <MigrationComplete>', async () => {
        const { transport } = await opened('locked');
        const n = transport.calls('storage', 'status').length;
        transport.event('storage', 'Unlocked', {});
        transport.event('storage', 'MigrationComplete', {});
        expect(transport.calls('storage', 'status')).toHaveLength(n + 2);
    });
});
