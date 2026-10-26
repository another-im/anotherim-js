// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { backupControl } from '../src/state/backup.js';
import { fakeBackend, flush } from './fake-transport.js';

/* An export through a host with a save dialog: the summary kept as the result, and where it went. */

describe('an export saved through the host', () => {
    it('keeps what the backend said as the result, and where the host saved it', async () => {
        const { transport, backend } = await fakeBackend();
        const saved: Array<[string, Uint8Array]> = [];
        (transport as unknown as { files: unknown }).files = {
            scratch: async (name: string) => `/tmp/${name}`,
            take: async () => new Uint8Array([1, 2, 3]),
            save: async (name: string, bytes: Uint8Array) => (saved.push([name, bytes]), `/home/ann/${name}`),
            put: async () => '',
        };
        const b = backupControl(new Store(backend));
        expect(b.result).toBeNull();
        const p = b.exportBackup('pass', { name: 'mine.aimbak' });
        for (let i = 0; i < 20 && !transport.calls('storage', 'export').length; i++) await flush();
        expect(transport.calls('storage', 'export')[0]![0]).toMatchObject({ path: '/tmp/mine.aimbak', passphrase: 'pass', format: 'sealed' });
        const summary = { accounts: 1, messages: 42 };
        transport.answer('storage', 'export', summary as never);
        expect(await p).toEqual(summary);
        expect(b.result).toEqual(summary);
        expect(b.savedTo).toBe('/home/ann/mine.aimbak');
        expect(b.savedAs).toBe('mine.aimbak');
        expect(saved).toEqual([['mine.aimbak', new Uint8Array([1, 2, 3])]]);
        expect(b.busy).toBe(false);
        expect(b.error).toBe('');
    });
});
