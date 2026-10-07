// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { StorageStatus } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { BackupControl, backupControl, defaultBackupName } from '../src/state/backup.js';
import { fakeBackend, flush } from './fake-transport.js';

/** A store over the mock, opened. `accounts: []` is the fresh install a restore wants. */
async function opened(options: { accounts?: string[]; storageStatus?: StorageStatus } = {}) {
    const transport = new MockTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { transport, backend, store, backup: backupControl(store) };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A backup of the mock's one account, as bytes the way a picked `File` holds them. */
async function backupBytes(passphrase = 'correct horse'): Promise<Uint8Array> {
    const { store, backend } = await opened();
    const files = backend.files!;
    const path = await files.scratch('source.aimbak');
    await store.api.storageExport(path, passphrase);
    const bytes = await files.take(path);
    await backend.stop();
    return bytes;
}

describe('the backup file', () => {
    /*
     * The browser's download is a link clicked; the click is stubbed and the
     * blob kept, so the test can look at what would have been saved.
     */
    const blobs: Blob[] = [];
    const anchors: HTMLAnchorElement[] = [];
    let savedCreate: typeof URL.createObjectURL;
    let savedRevoke: typeof URL.revokeObjectURL;

    beforeEach(() => {
        blobs.length = 0;
        anchors.length = 0;
        savedCreate = URL.createObjectURL;
        savedRevoke = URL.revokeObjectURL;
        URL.createObjectURL = (b: Blob) => {
            blobs.push(b);
            return `blob:${blobs.length}`;
        };
        URL.revokeObjectURL = () => {};
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            anchors.push(this);
        });
    });

    afterEach(() => {
        URL.createObjectURL = savedCreate;
        URL.revokeObjectURL = savedRevoke;
        vi.restoreAllMocks();
    });

    it('names the file after the day, and the plain document by its extension', () => {
        expect(defaultBackupName(new Date(2026, 8, 23))).toBe('another-im-2026-09-23.aimbak');
        expect(defaultBackupName(new Date(2026, 8, 23), 'plain')).toBe('another-im-2026-09-23.xml');
    });

    it('exports through storage export and hands the bytes to the browser as a download', async () => {
        const { store, backend, backup } = await opened();
        const exported: unknown[] = [];
        backend.on('storage', 'Exported', (args) => exported.push(args));
        const summary = await backup.exportBackup('correct horse');
        expect(summary?.accounts).toEqual([ACCOUNT]);
        expect(summary?.entries.map((e) => e.name)).toEqual(['accounts.db', `${ACCOUNT}.aps`]);
        expect(backup.error).toBe('');
        expect(backup.busy).toBe(false);
        // One download, of exactly what the backend wrote, under the dated name.
        expect(anchors).toHaveLength(1);
        expect(anchors[0]!.download).toBe(defaultBackupName());
        expect(blobs).toHaveLength(1);
        expect(blobs[0]!.size).toBe(summary!.bytes);
        expect(exported).toEqual([{ bytes: summary!.bytes, entries: 2, accounts: [ACCOUNT], format: 'sealed' }]);
        // The scratch file is gone from the bridge once taken.
        await expect(backend.files!.take('/xfer/1-' + defaultBackupName())).rejects.toThrow(/no such file/);
        expect(store.state.storageStatus).toBe('plaintext');
        await backend.stop();
    });

    it('hands the bytes to the host\'s save, and a save dialog the reader closed is no error', async () => {
        const { backend, backup } = await opened();
        const files = backend.files as { save?: (name: string, bytes: Uint8Array) => Promise<string> };
        files.save = async () => '/home/ann/Backups/b.aimbak';
        expect(await backup.exportBackup('correct horse')).not.toBeNull();
        expect(backup.savedTo).toBe('/home/ann/Backups/b.aimbak');
        files.save = async () => {
            throw 'cancelled';
        };
        expect(await backup.exportBackup('correct horse')).toBeNull();
        expect(backup.error).toBe('');
        expect(backup.busy).toBe(false);
        files.save = async () => {
            throw '/home/ann/Backups/b.aimbak: Permission denied';
        };
        expect(await backup.exportBackup('correct horse')).toBeNull();
        expect(backup.error).not.toBe('');
        expect(anchors).toHaveLength(0);
        delete files.save;
        await backend.stop();
    });

    it('refuses an empty passphrase in the backend\'s words', async () => {
        const { backend, backup } = await opened();
        expect(await backup.exportBackup('')).toBeNull();
        expect(backup.error).toBe('passphrase must not be empty');
        expect(anchors).toHaveLength(0);
        await backend.stop();
    });

    it('writes the plain XEP-0227 document with no passphrase, named .xml, and inspects it as such', async () => {
        const { backend, backup } = await opened();
        const sent: unknown[] = [];
        backend.on('storage', 'Exported', (args) => sent.push(args));
        const summary = await backup.exportBackup('', { format: 'plain', passwords: false });
        expect(summary?.accounts).toEqual([ACCOUNT]);
        expect(backup.error).toBe('');
        expect(backup.savedAs).toBe(defaultBackupName(new Date(), 'plain'));
        expect(anchors[0]!.download).toMatch(/\.xml$/);
        expect(sent).toEqual([{ bytes: summary!.bytes, entries: 2, accounts: [ACCOUNT], format: 'plain' }]);
        // The document, put back through the bridge, inspects as a plain one.
        const path = await backend.files!.put('gajim.xml', new Uint8Array(await blobs[0]!.arrayBuffer()));
        expect(await backend.request('storage', 'inspect_backup', { path })).toEqual({
            version: 0,
            created: expect.any(Number),
            entries: 1,
            encrypted: false,
            format: 'pie',
        });
        await backend.stop();
    });

    it('restores a plain document under a passphrase chosen for this device', async () => {
        const source = await opened();
        const path = await source.backend.files!.scratch('source.xml');
        await source.store.api.storageExport(path, '', 'plain');
        const bytes = await source.backend.files!.take(path);
        await source.backend.stop();
        const { store, backend, backup } = await opened({ accounts: [] });
        const summary = await backup.restore(new File([bytes as BlobPart], 'from-elsewhere.xml'), 'lock me');
        expect(summary?.accounts).toEqual([ACCOUNT]);
        expect(backup.info).toMatchObject({ version: 0, encrypted: false, format: 'pie', entries: 1 });
        await wait(20);
        expect(store.state.accounts).toEqual([ACCOUNT]);
        expect(store.state.storageStatus).toBe('unlocked');
        await backend.stop();
    });

    it('restores onto a fresh install, and the accounts arrive through storage <Imported>', async () => {
        const bytes = await backupBytes();
        const { store, backend, backup } = await opened({ accounts: [] });
        expect(store.state.accountsKnown).toBe(true);
        expect(store.state.accounts).toEqual([]);
        const file = new File([bytes as BlobPart], 'from-my-phone.aimbak');

        // A wrong passphrase leaves everything as it was, and says which it was.
        expect(await backup.restore(file, 'wrong')).toBeNull();
        expect(backup.error).toBe('incorrect passphrase');
        // Inspected before the passphrase came into it: the file is a backup.
        expect(backup.info).toEqual({ version: 2, created: expect.any(Number), entries: 1, encrypted: true, format: 'pie-sealed' });
        expect(store.state.accounts).toEqual([]);
        expect(store.state.storageStatus).toBe('plaintext');

        const summary = await backup.restore(file, 'correct horse', '482913');
        expect(summary?.accounts).toEqual([ACCOUNT]);
        await wait(20);
        expect(store.state.accounts).toEqual([ACCOUNT]);
        expect(store.state.activeAccount).toBe(ACCOUNT);
        // The restored store is encrypted under the backup's passphrase.
        expect(store.state.storageStatus).toBe('unlocked');
        expect(store.state.storageBlocked).toBe(false);
        await backend.stop();
    });

    // Review 2026-09-29, M7: the copy handed over for a restore is the whole
    // backup, and it stayed in the transfer folder for good.
    it('leaves no copy of the backup behind, whether the restore worked or not', async () => {
        const bytes = await backupBytes();
        const { transport, backend, backup } = await opened({ accounts: [] });
        const file = new File([bytes as BlobPart], 'from-my-phone.aimbak');
        expect(await backup.restore(file, 'wrong')).toBeNull();
        expect(transport.xferPaths).toEqual([]);
        expect(await backup.restore(new File(['not a backup'], 'notes.txt'), 'x')).toBeNull();
        expect(transport.xferPaths).toEqual([]);
        expect(await backup.restore(file, 'correct horse')).not.toBeNull();
        expect(transport.xferPaths).toEqual([]);
        await backend.stop();
    });

    it('refuses a file that is not a backup before asking anything of the passphrase', async () => {
        const { backend, backup } = await opened({ accounts: [] });
        const file = new File(['not a backup at all'], 'notes.txt');
        expect(await backup.restore(file, 'whatever')).toBeNull();
        expect(backup.error).toMatch(/not a backup/);
        expect(backup.info).toBeNull();
        await backend.stop();
    });

    it('refuses to restore over an install that already has an account', async () => {
        const bytes = await backupBytes();
        const { store, backend, backup } = await opened();
        expect(await backup.restore(new File([bytes as BlobPart], 'x.aimbak'), 'correct horse')).toBeNull();
        expect(backup.error).toBe('storage already has accounts');
        expect(store.state.accounts).toEqual([ACCOUNT]);
        await backend.stop();
    });

    it('is unavailable on a transport with no file bridge', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const backup = new BackupControl(store);
        expect(backup.available).toBe(false);
        const done = backup.exportBackup('pw');
        await flush();
        expect(await done).toBeNull();
        expect(backup.error).toBe('backups are not available in this build');
    });
});
