import type { BackupInfo, BackupSummary } from '../protocol/model.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';

/** The file's extension, which is also what the picker filters on. */
export const BACKUP_EXTENSION = '.aimbak';

/**
 * The encrypted backup, both ways: `storage export` from the Preferences
 * sheet, `storage import` from the welcome screen (`StorageController` in the
 * Qt client grows the same three calls).
 *
 * The backend takes paths, and the page has none to give: a `File` a browser
 * picked is bytes with a name, and the worker's filesystem is its own. So
 * every call here starts or ends with the transport's file bridge
 * (`TransportFiles`): the picked file is put where the backend can open it and
 * that path is imported; an export is written to a scratch path the bridge
 * named and taken back out to be saved. A transport without a bridge has
 * `available` false and the views say the feature is not in this build.
 *
 * Restore is inspect-then-import on purpose: `inspectBackup` needs no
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
     * Restore `file` onto this install. Resolves to the summary, or null with
     * `error` set. The accounts arrive through `storage <Imported>`, which the
     * store already reloads on; nothing here has to.
     */
    async restore(file: File, passphrase: string, pin = ''): Promise<BackupSummary | null> {
        return this.#act(async () => {
            const files = this.#files();
            const path = await files.put(file.name || `restore${BACKUP_EXTENSION}`, new Uint8Array(await file.arrayBuffer()));
            this.#info = await this.#store.api.storageInspectBackup(path);
            this.changed();
            return this.#store.api.storageImport(path, passphrase, pin);
        });
    }

    /**
     * Write a backup of every store and hand it to the user: through the host
     * when it has a place for files (`files.save`), otherwise as the page's
     * own download. Resolves to the summary, or null with `error` set.
     */
    async exportBackup(passphrase: string, name = defaultBackupName()): Promise<BackupSummary | null> {
        return this.#act(async () => {
            const files = this.#files();
            const path = await files.scratch(name);
            const summary = await this.#store.api.storageExport(path, passphrase);
            const bytes = await files.take(path);
            this.#savedTo = files.save ? await files.save(name, bytes) : saveToDevice(name, bytes);
            return summary;
        });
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
            this.#error = errorText(err);
        }
        this.#busy = false;
        this.changed();
        return this.#result;
    }
}

export function backupControl(store: Store): BackupControl {
    return store.feature('backup', (s) => new BackupControl(s));
}

/** `another-im-2026-09-23.aimbak`: dated, so two backups do not overwrite each other. */
export function defaultBackupName(now = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `another-im-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}${BACKUP_EXTENSION}`;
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
