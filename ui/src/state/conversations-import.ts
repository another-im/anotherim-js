import { writeFile } from '../protocol/transport.js';
import type { ConversationsBackupInfo, ConversationsImport, ConversationsImportOmemo } from '../protocol/generated/api.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { refusedAs } from './reason.js';
import { DIRECT, routeKind, type Route } from './route.js';
import { routeHold } from './route-hold.js';

/** What the picker accepts: Conversations names its files `<jid>.<date>.ceb`. */
export const CONVERSATIONS_ACCEPT = '.ceb';

/** libtacky's word for the import in `library version`'s `features` (since 1.4.0). */
export const CONVERSATIONS_FEATURE = 'conversations_backup';

/** Where a running import is (`account <ConversationsImportProgress>`). */
export interface ConversationsProgress {
    /** decrypt, read, omemo, accounts, messages or finishing. */
    phase: string;
    done: number;
    /** 0 when not known. */
    total: number;
}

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
 *
 * Whether the backend has the import at all is `library version`'s
 * `features` (libtacky 1.4.0; a 1.3 library names none): `supported` is
 * false until the answer says so, and the sign-in card offers the way in
 * only then. The import answers when it is over (an untimed request,
 * protocol/backend.ts); meanwhile `progress` follows libtacky's
 * `<ConversationsImportProgress>` for the file this import named.
 */
export class ConversationsImportControl extends Observable {
    #store: Store;
    #busy = false;
    #error = '';
    /** That failure is `OMEMO_CONFLICT` (`omemoConflict`). */
    #conflict = false;
    #info: ConversationsBackupInfo | null = null;
    #result: ConversationsImport | null = null;
    /** Where the picked file is on the bridge, '' while none is. */
    #path = '';
    /** Bumped at each pick, so an older pick's answer is not taken. */
    #seq = 0;
    /** The backend has the import: null until `library version` answered. */
    #supported: boolean | null = null;
    /** The path an import is running on, '' while none is. */
    #importing = '';
    #progress: ConversationsProgress | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('account', 'ConversationsImportProgress', (a) => {
            if (!this.#importing || a.path !== this.#importing) return;
            this.#progress = { phase: String(a.phase ?? ''), done: Number(a.done ?? 0), total: Number(a.total ?? 0) };
            this.changed();
        });
        void this.probe();
    }

    /** Whether the backend has the import (`library version` names it); false until known. */
    get supported(): boolean {
        return this.#supported === true;
    }

    /** Ask the backend once whether it has the import. */
    async probe(): Promise<boolean> {
        if (this.#supported !== null) return this.#supported;
        let has = false;
        try {
            const v = await this.#store.api.wire.library.version();
            has = Array.isArray(v?.features) && v.features.includes(CONVERSATIONS_FEATURE);
        } catch {
            has = false;
        }
        if (this.#supported === null) {
            this.#supported = has;
            this.changed();
        }
        return this.#supported;
    }

    /** True while an import runs (not while a picked file is looked at). */
    get importing(): boolean {
        return this.#importing !== '';
    }

    /** Where the running import is, null before its first word. */
    get progress(): ConversationsProgress | null {
        return this.#progress;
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
     * The OMEMO device the picked file's account has here (libtacky 1.4.1's
     * `omemo_device`), 0 for none or before a file is picked: with one, the
     * screen asks beforehand whether to keep it or take the backup's.
     */
    get omemoHere(): number {
        return Number(this.#info?.omemo_device ?? 0) || 0;
    }

    /**
     * The backend's refusal is about an OMEMO identity the account already
     * has here (`OMEMO_CONFLICT`, a state the screen did not foresee): the
     * screen offers the same choice then.
     */
    get omemoConflict(): boolean {
        return this.#conflict;
    }

    /** Put `file` where the backend reads it and ask what it is. Resolves to the info, or null with `error` set. */
    async pick(file: File | null): Promise<ConversationsBackupInfo | null> {
        const seq = ++this.#seq;
        await this.#drop();
        this.#info = null;
        this.#result = null;
        this.#error = '';
        this.#conflict = false;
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
     * seals each account's backup with its password). `omemo` is the
     * choice over an OMEMO identity the account already has here: `keep`
     * (the messages alone) or `replace` (the backup's device takes its
     * place); left out, the backend refuses an import that would replace it.
     * Resolves to the summary, or null with `error` set; the account
     * arrives as `account <Added>` (or was here), so nothing else has to
     * reload. `route`, for an account that is not here yet, is how it is to
     * connect: it is made disabled then, and enabled once the route is set;
     * one that cannot be set leaves it waiting (state/route-hold.ts).
     */
    async import(password: string, omemo?: ConversationsImportOmemo, route: Route = DIRECT): Promise<ConversationsImport | null> {
        if (this.#busy || !this.#path) return null;
        this.#busy = true;
        this.#error = '';
        this.#conflict = false;
        this.#result = null;
        /** The route is set after the import, the account disabled until then. */
        let by = false;
        this.#importing = this.#path;
        this.#progress = null;
        this.changed();
        try {
            by = this.#info?.exists === false && routeKind(route) !== 'direct';
            // One here that waits for its route waits on, its messages in.
            const held = this.#info?.exists === true && (await routeHold(this.#store).waits(this.#info.jid));
            // Cut off before its route is set, it waits for one.
            if (by) await routeHold(this.#store).hold(this.#info!.jid, 'link', routeKind(route));
            const done = await this.#store.api.accountImportConversationsBackup(this.#path, password, { ...(omemo ? { omemo } : {}), ...(by || held ? { enable: false } : {}) });
            this.#result = done;
            if (held) void routeHold(this.#store).enable(done.acc);
            if (by) {
                try {
                    await this.#store.api.accountSetRoute(done.acc, route);
                    routeHold(this.#store).answered(done.acc);
                } catch (err) {
                    console.warn('anotherim: the imported account waits for a route', errorText(err));
                    void routeHold(this.#store).askWaiting();
                }
            }
            await this.#drop();
            this.#info = null;
        } catch (err) {
            if (by && this.#info) routeHold(this.#store).release(this.#info.jid);
            this.#error = errorText(err);
            this.#conflict = refusedAs(err, { code: /^TACKY CEB OMEMO_CONFLICT$/, text: /OMEMO identity here/ });
        }
        this.#importing = '';
        this.#progress = null;
        this.#busy = false;
        this.changed();
        return this.#result;
    }

    /** Forget the picked file (the screen closed): its copy goes. */
    async reset(): Promise<void> {
        // An import under way keeps its file and its report: it cannot be
        // stopped, and its answer still comes.
        if (this.#importing) return;
        this.#seq++;
        await this.#drop();
        this.#info = null;
        this.#error = '';
        this.#conflict = false;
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
