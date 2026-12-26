import { saveCancelled, writeFile } from '../protocol/transport.js';
import type { BackupFormat, BackupInfo, BackupSummary } from '../protocol/model.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';
import { androidFiles, byPath, saveToDownloads } from './android-files.js';
import { Observable, errorText } from './observable.js';
import { desktopKey } from './desktop-key.js';
import { markRestoring, routeHold } from './route-hold.js';
import { storageControl } from './storage.js';
import type { NewInstallation } from './new-installation.js';

/** The sealed file's extension, which is also what the picker filters on. */
export const BACKUP_EXTENSION = '.aimbak';
/** The plain XEP-0227 document's. */
export const DOCUMENT_EXTENSION = '.xml';
/** What the restore picker accepts: both, since either restores. */
export const RESTORE_ACCEPT = `${BACKUP_EXTENSION},${DOCUMENT_EXTENSION}`;

const BACKUP_TYPE = 'application/octet-stream';

/** The extension a format's file gets. */
export function extensionFor(format: BackupFormat): string {
    return format === 'plain' ? DOCUMENT_EXTENSION : BACKUP_EXTENSION;
}

/** What `exportBackup` is asked for beyond the passphrase. */
export interface ExportOptions {
    /** `sealed` (the default) or `plain`. */
    format?: BackupFormat;
    /** Whether a document carries the accounts' passwords; true unless said. */
    passwords?: boolean;
    /** The file's name; dated by default. */
    name?: string;
}

/**
 * The backup, both ways: `storage export` from the Preferences sheet --
 * the install as one XEP-0227 document, sealed under a passphrase
 * (`.aimbak`) or plain (`.xml`, for any XEP-0227 importer) -- and `storage
 * import` from the welcome screen, of either or of a 0.3.x `.aimbak`
 * (`StorageController` in the Qt client grows the same three calls).
 *
 * The backend takes paths, and the page has none to give: a `File` a browser
 * picked is bytes with a name, and the worker's filesystem is its own. So
 * every call here starts or ends with the transport's file bridge
 * (`TransportFiles`): the picked file is put where the backend can open it and
 * that path is imported; an export is written to a scratch path the bridge
 * named and taken back out to be saved. A transport without a bridge has
 * `available` false and the views say the feature is not in this build.
 *
 * Restore is inspect-then-import on purpose: `inspect_backup` needs no
 * passphrase, so a file that is not a backup at all is refused as that before
 * a wrong-passphrase error could be blamed on the typist.
 */
export class BackupControl extends Observable {
    #store: Store;
    #busy = false;
    #error = '';
    #result: BackupSummary | null = null;
    #info: BackupInfo | null = null;
    #savedTo = '';
    #savedAs = '';

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** Whether the transport can carry a file across at all. */
    get available(): boolean {
        return this.#store.backend.files !== undefined;
    }

    get busy(): boolean {
        return this.#busy;
    }

    /** The last failure, in the backend's words; '' while none. */
    get error(): string {
        return this.#error;
    }

    /** The last export or restore that succeeded. */
    get result(): BackupSummary | null {
        return this.#result;
    }

    /** What the last inspected file said about itself. */
    get info(): BackupInfo | null {
        return this.#info;
    }

    /** Where the last export went: a path from the host, or '' for the browser's downloads. */
    get savedTo(): string {
        return this.#savedTo;
    }

    /**
     * Restore `file` onto this install. `passphrase` opens a sealed file and
     * becomes the restored store's; a plain document needs none, so for it
     * the passphrase is simply what locks this device. Resolves to the
     * summary, or null with `error` set. The accounts arrive through
     * `storage <Imported>`, which the store already reloads on; nothing here
     * has to. They come back disabled: each connects once its route is known
     * (state/route-hold.ts).
     *
     * A restore wants a fresh plaintext store, and a first
     * start encrypts the store with this device's key at once: an encrypted
     * store with no account is started afresh first (`storage destroy`, the
     * keys it was under forgotten), as there is nothing in it. The restored
     * store is under the backup's passphrase; on the desktop and on Android it gains this
     * device's key beside it, so it opens without the passphrase, which
     * stays the way in (the gate splits it at the next start).
     */
    async restore(file: File, passphrase: string, pin = ''): Promise<BackupSummary | null> {
        return this.#act(async () => {
            const files = this.#files();
            const path = await writeFile(files, 'xfer', file.name || `restore${BACKUP_EXTENSION}`, file);
            let emptied = false;
            // The copy is the whole backup; it goes once the backend has
            // read it, restored or not.
            try {
                this.#info = await this.#store.api.storageInspectBackup(path);
                this.changed();
                const st = this.#store.state;
                const fresh = st.accountsKnown && st.accounts.length === 0;
                const encrypted = st.storageStatus === 'unlocked' || st.storageStatus === 'call';
                if (fresh && encrypted) {
                    emptied = true;
                    await this.#store.api.storageDestroy();
                    await desktopKey(this.#store).forget();
                }
                // Unless accounts are here for sure: those are no restore's, and the import is refused.
                const none = st.accounts.length === 0;
                if (none) markRestoring(true);
                const summary = await this.#store.api.storageImport(path, passphrase, pin).catch(async (err: unknown) => {
                    // Accounts here after all: they came back disabled, and are asked about. None: nothing was restored.
                    const here = await this.#store.api.accountList().catch(() => null);
                    if (here?.length && none) await routeHold(this.#store).cutOff();
                    else if (here) markRestoring(false);
                    throw err;
                });
                // The accounts to ask about kept first: only this reply names them, and nothing connects them else.
                await routeHold(this.#store).restored(summary.accounts, summary.enabled);
                await desktopKey(this.#store)
                    .addDeviceSlot()
                    .catch((err: unknown) => console.warn('anotherim: the restored store keeps its passphrase alone', errorText(err)));
                await storageControl(this.#store)
                    .addDeviceSlot()
                    .catch((err: unknown) => console.warn('anotherim: the restored store keeps its passphrase alone', errorText(err)));
                await this.#store.recheckStorage().catch(() => undefined);
                return summary;
            } catch (err) {
                // Nothing came in, and what a new installation starts with went with the store.
                if (emptied) await this.#store.peekFeature<NewInstallation>('new-installation')?.look();
                throw err;
            } finally {
                await files.drop?.(path).catch(() => {});
            }
        });
    }

    /**
     * Write the backup and hand it to the user: through the host when it has
     * a place for files (`files.save`: the desktop shell's save dialog),
     * into the public Downloads in the Android app (`byPath`, as an
     * attachment is saved: the shell's own save puts it in a folder of the
     * app's no file manager opens and an uninstall deletes), otherwise as
     * the page's own download. The scratch file goes either way. Resolves to the summary, or
     * null with `error` set -- or with none, when the reader closed the
     * save dialog (`SAVE_CANCELLED`).
     */
    async exportBackup(passphrase: string, options: ExportOptions = {}): Promise<BackupSummary | null> {
        const format = options.format ?? 'sealed';
        const name = options.name ?? defaultBackupName(new Date(), format);
        return this.#act(async () => {
            const files = this.#files();
            const path = await files.scratch(name);
            const android = androidFiles();
            // The name it got: the Android app's Downloads may have added " (1)".
            let kept = name;
            try {
                const summary = await this.#store.api.storageExport(path, passphrase, format, options.passwords ?? true);
                // Moved where the reader says, never read into the page: a
                // backup with its files is as large as they are.
                const out = android && byPath(android);
                if (out) {
                    kept = out.save(path, name, BACKUP_TYPE, t('Saved to Downloads'));
                } else if (android) {
                    kept = await saveToDownloads(android, name, BACKUP_TYPE, await files.take(path), t('Saved to Downloads'));
                } else if (files.saveFrom) {
                    this.#savedTo = await files.saveFrom(path, name);
                } else {
                    const bytes = await files.take(path);
                    this.#savedTo = files.save ? await files.save(name, bytes) : saveToDevice(name, bytes);
                }
                this.#savedAs = kept;
                return summary;
            } catch (err) {
                // The whole backup, a plain one with the passwords in it: not left behind.
                await files.drop?.(path).catch(() => {});
                throw err;
            }
        });
    }

    /** The name the last export was saved under. */
    get savedAs(): string {
        return this.#savedAs;
    }

    #files() {
        const files = this.#store.backend.files;
        if (!files) throw new Error('backups are not available in this build');
        return files;
    }

    async #act(run: () => Promise<BackupSummary>): Promise<BackupSummary | null> {
        if (this.#busy) return null;
        this.#busy = true;
        this.#error = '';
        this.#result = null;
        this.#info = null;
        this.#savedTo = '';
        this.changed();
        try {
            this.#result = await run();
        } catch (err) {
            // A save dialog the reader closed is not a failure: no error,
            // no result, and the sheet stays where it was.
            if (!saveCancelled(err)) this.#error = errorText(err);
        }
        this.#busy = false;
        this.changed();
        return this.#result;
    }
}

export function backupControl(store: Store): BackupControl {
    return store.feature('backup', (s) => new BackupControl(s));
}

/** `another-im-2026-09-23.aimbak` (or `.xml`): dated, so two backups do not overwrite each other. */
export function defaultBackupName(now = new Date(), format: BackupFormat = 'sealed'): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `another-im-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}${extensionFor(format)}`;
}

/**
 * The browser's own way to keep a file: a download link, clicked. The object
 * URL is revoked later rather than at once, since the click only starts the
 * download and a revoked URL mid-flight is an empty file in some browsers.
 * Returns '' -- the page does not learn where a download went.
 */
export function saveToDevice(name: string, bytes: Uint8Array): string {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return '';
}
