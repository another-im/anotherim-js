import { writeFile } from '../protocol/transport.js';
import type { ConversationsBackupInfo, ConversationsImport } from '../protocol/generated/api.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';

/** What the picker accepts: Conversations names its files `<jid>.<date>.ceb`. */
export const CONVERSATIONS_ACCEPT = '.ceb';

/**
 * "Import from Conversations": a backup Android's Conversations (or a fork
 * that keeps its format: Monocles, Cheogram, blabber.im) wrote for one
 * account, read into this app by libtacky's `account
 * import_conversations_backup` -- the account, its history and its OMEMO
 * device, which goes on here under the same id.
 *
 * Like the restore (`state/backup.ts`) the backend takes a path and the page
 * has a `File`, so the file goes across the transport's file bridge first.
 * It goes once: `pick` puts it there and asks what it is
 * (`inspect_conversations_backup`, no password: a file that is no such
 * backup is refused as that, not as a wrong password), and `import` reads
 * the same copy, which goes when the import is over or another file is
 * picked. A transport without a bridge has `available` false.
 */
export class ConversationsImportControl extends Observable {
    #store: Store;
    #busy = false;
    #error = '';
    #info: ConversationsBackupInfo | null = null;
    #result: ConversationsImport | null = null;
    /** Where the picked file is on the bridge, '' while none is. */
    #path = '';
    /** Bumped at each pick, so an older pick's answer is not taken. */
    #seq = 0;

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

    /** What the picked file said of itself; null before one is picked or when it was refused. */
    get info(): ConversationsBackupInfo | null {
        return this.#info;
    }

    /** The import that succeeded last. */
    get result(): ConversationsImport | null {
        return this.#result;
    }

    /**
     * The backend's refusal is about an OMEMO identity the account already
     * has here (`OMEMO_CONFLICT`): the screen offers to replace it.
     */
    get omemoConflict(): boolean {
        return /OMEMO identity here/.test(this.#error);
    }

    /** Put `file` where the backend reads it and ask what it is. Resolves to the info, or null with `error` set. */
    async pick(file: File | null): Promise<ConversationsBackupInfo | null> {
        const seq = ++this.#seq;
        await this.#drop();
        this.#info = null;
        this.#result = null;
        this.#error = '';
        if (!file) {
            this.changed();
            return null;
        }
        this.#busy = true;
        this.changed();
        try {
            const files = this.#files();
            const path = await writeFile(files, 'xfer', file.name || 'conversations.ceb', file);
            if (seq !== this.#seq) {
                await files.drop?.(path).catch(() => {});
                return null;
            }
            this.#path = path;
            this.#info = await this.#store.api.accountInspectConversationsBackup(path);
        } catch (err) {
            if (seq === this.#seq) {
                this.#error = errorText(err);
                await this.#drop();
            }
        }
        if (seq === this.#seq) {
            this.#busy = false;
            this.changed();
        }
        return this.#info;
    }

    /**
     * Import the picked file under `password` (the account's: Conversations
     * seals each account's backup with its password). `replaceOmemo` lets
     * the backup's OMEMO device replace one the account already has here.
     * Resolves to the summary, or null with `error` set; the account
     * arrives as `account <Added>` (or was here), so nothing else has to
     * reload.
     */
    async import(password: string, replaceOmemo = false): Promise<ConversationsImport | null> {
        if (this.#busy || !this.#path) return null;
        this.#busy = true;
        this.#error = '';
        this.#result = null;
        this.changed();
        try {
            this.#result = await this.#store.api.accountImportConversationsBackup(this.#path, password, { replaceOmemo });
            await this.#drop();
            this.#info = null;
        } catch (err) {
            this.#error = errorText(err);
        }
        this.#busy = false;
        this.changed();
        return this.#result;
    }

    /** Forget the picked file (the screen closed): its copy goes. */
    async reset(): Promise<void> {
        this.#seq++;
        await this.#drop();
        this.#info = null;
        this.#error = '';
        this.#busy = false;
        this.changed();
    }

    #files() {
        const files = this.#store.backend.files;
        if (!files) throw new Error('importing a backup is not available in this build');
        return files;
    }

    async #drop(): Promise<void> {
        const path = this.#path;
        this.#path = '';
        if (path) await this.#store.backend.files?.drop?.(path).catch(() => {});
    }
}

export function conversationsImport(store: Store): ConversationsImportControl {
    return store.feature('conversations-import', (s) => new ConversationsImportControl(s));
}
