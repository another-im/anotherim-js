// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('an export in the Android app', () => {
    afterEach(() => void delete (globalThis as { AndroidShell?: unknown }).AndroidShell);

    async function exporting(shell: { adopt?: string; save?: string }) {
        const { transport, backend } = await fakeBackend();
        const saveFrom = vi.fn(async () => '/storage/emulated/0/Android/data/im.another.messenger/files/Download/mine.aimbak');
        const drop = vi.fn(async () => undefined);
        (transport as unknown as { files: unknown }).files = { scratch: async (name: string) => `/cache/xfer/${name}`, take: vi.fn(), put: async () => '', saveFrom, drop };
        const android = {
            pushStatus: () => '',
            fileAdopt: vi.fn(() => shell.adopt ?? 'h1'),
            saveFile: vi.fn(() => shell.save ?? 'saved:mine (1).aimbak'),
        };
        (globalThis as { AndroidShell?: unknown }).AndroidShell = android;
        const b = backupControl(new Store(backend));
        const p = b.exportBackup('pass', { name: 'mine.aimbak' });
        for (let i = 0; i < 20 && !transport.calls('storage', 'export').length; i++) await flush();
        transport.answer('storage', 'export', { accounts: [], bytes: 1 } as never);
        return { b, summary: await p, saveFrom, drop, android };
    }

    it('goes to the public Downloads by its path, under the name it got there, never to the folder of the app', async () => {
        const { b, summary, saveFrom, android } = await exporting({});
        expect(summary).not.toBeNull();
        expect(android.fileAdopt).toHaveBeenCalledWith('/cache/xfer/mine.aimbak', 'mine.aimbak', 'application/octet-stream');
        expect(android.saveFile).toHaveBeenCalledWith('h1', 'Saved to Downloads');
        expect(saveFrom).not.toHaveBeenCalled();
        expect(b.savedTo).toBe('');
        expect(b.savedAs).toBe('mine (1).aimbak');
    });

    it('refused by the shell it is no backup: the reason, no "Backed up", the scratch file gone', async () => {
        for (const refusal of [{ adopt: 'error:not a transfer file' }, { save: 'error:Downloads refused the file' }]) {
            const { b, summary, drop } = await exporting(refusal);
            expect(summary).toBeNull();
            expect(b.result).toBeNull();
            expect(b.error).toContain(Object.values(refusal)[0]!.slice('error:'.length));
            expect(drop).toHaveBeenCalledWith('/cache/xfer/mine.aimbak');
        }
    });
});
