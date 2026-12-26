import { wireBool } from '../protocol/coerce.js';
import type { Message } from '../protocol/model.js';
import { messageAttachments } from '../protocol/model.js';
import { instanceId, isWebxdc } from '../protocol/webxdc.js';
import { appCache } from './app-cache.js';
import { forgetAccountCache, forgetAllCaches, forgetShared } from './attachments.js';
import { errorText } from './observable.js';
import { orAfter } from './or-after.js';
import { shellForgets } from './shell-gone.js';
import type { Store } from './store.js';
import { idbShelfCache } from './synced-shelf.js';

/*
 * What an account's files leave readable on this device outside its store,
 * deleted when it is logged out (AccountsState.remove: Log out, a sign-in
 * taken back, an account deleted at its server). A disconnect, Disable or a
 * lock deletes nothing. What the person saved (Downloads, Save, the gallery,
 * a backup) is no such place and is never touched.
 *
 * Told apart by the account itself where the place says whose a file is:
 * the attachment caches (attachments.ts `cacheOf`), the saved GIFs and apps
 * (synced-shelf.ts), the chat apps' archives (app-cache.ts: one another
 * account refers to stays), the shell's notices' pictures and Android's shared
 * copies. Where it does not -- libtacky's downloads and the shell's copies of
 * sent files, one folder each for every account, and the attachment cache of
 * versions before 0.11 -- by the messages: a file the account's name and no
 * other account's do. Another account that cannot be asked keeps all of
 * those, till a later start can. With no account left, all of it goes.
 *
 * What is to go is written down first (`PENDING`), and struck off once it
 * went: a file held open (Windows), a quit in between, are tried again at
 * the next start.
 */

/** The installation setting that holds what is still to be deleted. */
export const PENDING = 'logged_out_files';
/** How long a log out waits for its messages to name their files. */
const LIST_MS = 10_000;
const PAGE = 500;

/** What one account left: by its messages, so only while it was here to ask. */
interface Files {
    /** Every file's address, as the messages quote it. */
    urls: string[];
    /** Those libtacky has downloaded. */
    held: string[];
    /** Files on this disk: libtacky's plain downloads, the shell's copies of what was sent. */
    paths: string[];
    /** Chat apps' instances, whose storage the shell or the tab keeps. */
    apps: string[];
}

/** What is still to be deleted, by the account that left it. */
type Left = Record<string, Files>;

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function parsed(raw: string): Left {
    try {
        const v = JSON.parse(raw) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        return Object.fromEntries(
            Object.entries(v as Record<string, Partial<Files> | null>).map(([acc, f]) => [acc, { urls: strings(f?.urls), held: strings(f?.held), paths: strings(f?.paths), apps: strings(f?.apps) }]),
        );
    } catch {
        return {};
    }
}

const NONE: Files = { urls: [], held: [], paths: [], apps: [] };

export class AccountFiles {
    #store: Store;
    /** Being logged out now: their files are neither struck off nor deleted before they have gone. */
    #leaving = new Set<string>();
    /** One change of the list or one sweep at a time. */
    #turn: Promise<unknown> = Promise.resolve();

    constructor(store: Store) {
        this.#store = store;
        // Heard in every window, whichever one logged it out.
        store.backend.on('account', 'Removed', (a) => {
            store.keepFilesOf(String(a.acc ?? ''), false);
            // A guest's too, who leaves without a log out.
            if (a.acc) void appCache(store).forget(String(a.acc));
        });
        store.backend.on('account', 'Added', (a) => {
            store.keepFilesOf(String(a.acc ?? ''), true);
            appCache(store).welcome(String(a.acc ?? ''));
        });
    }

    /**
     * Before the account goes, while its messages can still name its files:
     * undefined where there is nothing to ask for. Never fails, and never
     * takes longer than LIST_MS.
     */
    before(acc: string): Promise<void> | undefined {
        this.#store.keepFilesOf(acc, false);
        this.#leaving.add(acc);
        if (typeof caches === 'undefined' && !this.#store.backend.hostUploads) return undefined;
        return orAfter(this.#note(acc), LIST_MS, undefined).catch((err: unknown) => this.#failed(err));
    }

    /** Its files' names written down, and libtacky's downloads of them dropped, which an account's own client does. */
    async #note(acc: string): Promise<void> {
        const mine = await this.#named(acc, true);
        await this.#change((left) => ({ ...left, [acc]: mine }));
        if (!mine.held.length) return;
        const others = await this.#others([acc]);
        if (others) for (const url of mine.held) if (!others.urls.has(url)) this.#store.api.fileUncache(acc, url);
    }

    /** After `account remove` was sent. */
    async after(acc: string): Promise<void> {
        await this.#change((left) => ({ [acc]: NONE, ...left })).catch((err: unknown) => this.#failed(err));
        this.#leaving.delete(acc);
        await this.sweep();
    }

    /** Delete what is written down; what cannot go yet stays written down. */
    sweep(): Promise<void> {
        return this.#next(() => this.#sweep()).catch((err: unknown) => this.#failed(err));
    }

    async #sweep(): Promise<void> {
        const left = parsed(await this.#store.settings.read(PENDING));
        if (!Object.keys(left).length) return;
        // Answered after an `account remove` sent before it: its transfers have ended.
        const here = await this.#store.api.accountList();
        // Signed in again, or never gone (a quit before the removal): what is here is in use.
        for (const acc of Object.keys(left)) if (here.includes(acc) && !this.#leaving.has(acc)) delete left[acc];
        const gone = Object.keys(left).filter((acc) => !here.includes(acc));
        const last = !here.length;
        const others = last ? { urls: new Set<string>(), paths: new Set<string>() } : await this.#others([]);
        const everything = !last || (await forgetAllCaches());
        for (const acc of gone) {
            const f = left[acc]!;
            const still: Files = { ...NONE };
            let done = everything && (await forgetAccountCache(acc));
            done = (await (last ? appCache(this.#store).clear() : appCache(this.#store).forget(acc))) && done;
            done = (await (idbShelfCache()?.clearAccount(acc) ?? Promise.resolve()).then(() => true, () => false)) && done;
            // Signed in again since the list was read: its new push tag is in use, as all of it (above).
            if ((await this.#store.api.accountList()).includes(acc)) {
                delete left[acc];
                continue;
            }
            await shellForgets(acc);
            if (f.apps.length) {
                const { webxdc } = await import('./webxdc.js');
                still.apps = await webxdc(this.#store).forget(f.apps);
            }
            const free = (list: string[], used: Set<string> | undefined) => list.filter((x) => !used?.has(x));
            if (!others) Object.assign(still, { urls: f.urls, held: f.held, paths: f.paths });
            else if (!last) {
                const urls = free(f.urls, others.urls);
                if (!(await forgetShared(urls))) still.urls = urls;
                for (const url of free(f.held, others.urls)) this.#store.api.fileUncache(here[0]!, url);
            }
            const forget = this.#store.backend.files?.forget;
            if (forget) {
                const paths = others ? free(f.paths, others.paths) : [];
                const kept = await forget(acc, paths, last).catch(() => paths.concat(acc));
                still.paths = [...still.paths, ...kept.filter((p) => p !== acc)];
                done &&= !kept.includes(acc);
            }
            if (done && !still.urls.length && !still.held.length && !still.paths.length && !still.apps.length) delete left[acc];
            else left[acc] = still;
        }
        this.#write(left);
    }

    /** Every account's at once (Start over). */
    async forgetAll(): Promise<void> {
        await forgetAllCaches();
        await this.#store.backend.files?.forget?.('', [], true).catch(() => undefined);
    }

    /** The files the accounts here but `except` name; null when one of them cannot say. */
    async #others(except: string[]): Promise<{ urls: Set<string>; paths: Set<string> } | null> {
        try {
            const here = (await this.#store.api.accountList()).filter((a) => !except.includes(a) && !this.#leaving.has(a));
            const all = await Promise.all(here.map((a) => this.#named(a)));
            return { urls: new Set(all.flatMap((f) => f.urls)), paths: new Set(all.flatMap((f) => f.paths)) };
        } catch {
            return null;
        }
    }

    /** The files an account's messages name; its chat apps too, asked with `apps`. */
    async #named(acc: string, apps = false): Promise<Files> {
        const [urls, held, paths, instances] = [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()];
        for (let before = 0; ; ) {
            const rows = await this.#store.api.wire.message.media<Array<Message & { chat_jid?: string }>>({ acc, chat: '', kind: '', limit: PAGE, ...(before ? { before } : {}) });
            if (!Array.isArray(rows)) throw new Error('no list of files');
            for (const m of rows) {
                for (const a of messageAttachments(m)) {
                    if (a.url) urls.add(a.url);
                    if (a.url && wireBool(a.downloaded)) held.add(a.url);
                    for (const p of [a.path, a.localpath]) if (p) paths.add(p);
                    if (apps && m.chat_jid && isWebxdc(m, a)) instances.add(await instanceId(acc, m.chat_jid, m.thread!));
                }
            }
            const oldest = rows.at(-1)?.timestamp;
            if (rows.length < PAGE || !oldest) break;
            before = oldest;
        }
        return { urls: [...urls], held: [...held], paths: [...paths], apps: [...instances] };
    }

    #next<T>(fn: () => Promise<T>): Promise<T> {
        const turn = this.#turn.then(fn);
        this.#turn = turn.catch(() => undefined);
        return turn;
    }

    #change(change: (left: Left) => Left): Promise<void> {
        return this.#next(async () => this.#write(change(parsed(await this.#store.settings.read(PENDING)))));
    }

    #write(left: Left): void {
        const raw = Object.keys(left).length ? JSON.stringify(left) : '';
        if (this.#store.settings.get(PENDING) !== raw) this.#store.settings.set(PENDING, raw);
    }

    #failed(err: unknown): void {
        console.warn('anotherim: files of a logged-out account are still here', errorText(err));
    }
}

export function accountFiles(store: Store): AccountFiles {
    return store.feature('account-files', (s) => new AccountFiles(s));
}
