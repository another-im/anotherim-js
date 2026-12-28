import type { Store } from './store.js';
import { heldBackNow } from './mux-rights.js';
import { Observable, errorText } from './observable.js';
import { ITEM_MAX_BYTES, ShelfTooLarge, SyncedShelf, idbShelfCache, memoryShelfCache, pepTransfer, refusalLine, sha256Hex, type ShelfCache, type ShelfEntry, type ShelfKind, type ShelfTransfer } from './synced-shelf.js';
import { writeFile } from '../protocol/transport.js';
import type { WebxdcArchive } from '../protocol/generated/api.js';
import { MAX_APP_BYTES, WEBXDC_MIME } from '../protocol/webxdc.js';
import { toBase64 } from '../protocol/bytes.js';
import { iconUrl, refusalText } from './webxdc.js';
import { t } from '../i18n/index.js';
import { madeRoom } from './gifs.js';
import { appCache, savedName, sentName } from './app-cache.js';
import { androidFiles } from './android-files.js';

/*
 * The apps the user saved, for the Media sheet's Apps tab (DESIGN §5 of
 * webapps-1212): per ACCOUNT and synced to its other devices exactly as the
 * saved GIFs are (state/synced-shelf.ts, sync-0.md §7.1 `app/<sha256>`
 * {name, size, added, key, iv, parts}, the name the .xdc's file name, the
 * bytes sealed in the account's own PEP), bounded in count (a save past it,
 * or one the server has no room for, removes the least recently used saved
 * items to make room, D21) and each at most 4 MiB ("Too large to save"). A tap sends one
 * into the open chat as an app (`webxdc send_app`), its bytes fetched
 * first when not here. "Save app" on an app's card keeps its bytes as
 * Save GIF does; "Add from file…" keeps a picked one. Name and icon are
 * read off the
 * bytes by libtacky's bounded reader (`webxdc inspect`) on each device,
 * never stored in the entry; the page reads no zip. The tab shows the open
 * chat's account's. Nothing here asks any server for anything else.
 */

/** One saved app, as the Apps tab draws it. */
export interface SavedApp {
    id: string;
    /** The manifest's name once the bytes are here, else the file's without .xdc. */
    name: string;
    /** Its file name, for sending it again. */
    file: string;
    /** The icon as a data: URL, '' for none (or not here yet). */
    icon: string;
    source: string;
    bytes: number;
    /** When it was saved, ms since the epoch. */
    added: number;
    /** `ready`, `remote` (on the server, not asked yet), `loading` (being fetched), `missing` ("Not available"). */
    state: 'ready' | 'remote' | 'loading' | 'missing';
}

export interface AppStore {
    /** `acc`'s saved apps, newest first; [] until read (the read is started, and `subscribe` told). */
    list(acc: string): SavedApp[];
    subscribe(fn: () => void): () => void;
    /** Send a saved app into the open chat (`acc`, `chat` must be it). */
    sendSaved(acc: string, chat: string, id: string): Promise<void>;
    /** Send a picked .xdc into a chat as an app. */
    sendFile(acc: string, chat: string, file: File): Promise<void>;
    /** Keep a picked .xdc on `acc`'s shelf. */
    addFile(acc: string, file: File): Promise<void>;
    /** Keep an app from a message of `acc`'s; `names`: what the application's cache may have it by. */
    saveFromMessage(acc: string, a: { url: string; name?: string }, names?: string[]): Promise<void>;
    /** An app's cell is shown: its bytes asked for when not here. */
    want(acc: string, id: string): void;
    remove(acc: string, id: string): Promise<void>;
    /** Every saved app's bytes gone from this device (Start over). */
    clear(): Promise<void>;
}

/** How many saved apps an account keeps. */
export const APPS_MAX = 100;
/** One saved app's most (a saved item's, synced-shelf.ts). */
export const APP_MAX_BYTES = ITEM_MAX_BYTES;

/** An `app/<sha256>` entry (sync-0.md §7.1). */
export type AppEntry = ShelfEntry;

/** What a file input asking for an app offers: a .xdc, by its name or its type. */
export const APP_ACCEPT = `.xdc,${WEBXDC_MIME}`;

/**
 * The same on Android, whose picker knows types alone: the WebView keeps
 * the types of `accept` and drops a suffix it has no type for (.xdc has
 * none), and a provider types a .xdc by what it guesses, a zip or nothing
 * (application/octet-stream). So the zip types and the unknown one are
 * offered too, and the pick is checked after (`isPickedApp`).
 */
export const APP_ACCEPT_ANDROID = [WEBXDC_MIME, 'application/zip', 'application/x-zip-compressed', 'application/x-zip', 'application/octet-stream', '.xdc'].join(',');

/** The `accept` of an app's file input here. */
export function appAccept(android = androidFiles() !== null): string {
    return android ? APP_ACCEPT_ANDROID : APP_ACCEPT;
}

/** A file name that says it is an app. */
export function isXdcName(name: string): boolean {
    return /\.xdc$/i.test(name);
}

/** A file name ending .xdc. */
function xdcName(name: string): string {
    const base = (name || 'app').split(/[\\/]/).pop() || 'app';
    return /\.xdc$/i.test(base) ? base : `${base}.xdc`;
}

/** A chat an app cannot go to: a secret one (OTR's, Telegram's) carries text alone. */
function secretChat(store: Store, acc: string, chat: string): boolean {
    const row = store.state.chats.find((c) => c.acc === acc && c.jid === chat);
    return row?.kind === 'secret' || row?.kind === 'mtproto';
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** What libtacky's reader says of the archive: handed over by path where the backend has files, else whole. */
async function inspect(store: Store, acc: string, blob: Blob, name: string): Promise<WebxdcArchive> {
    const files = store.backend.files;
    const webxdc = store.api.wire.webxdc;
    if (files) return webxdc.inspect({ acc, path: await writeFile(files, 'xfer', name, blob) });
    return webxdc.inspect({ acc, data: toBase64(new Uint8Array(await blob.arrayBuffer())) });
}

/** What the reader said of bytes being saved, so the shelf's `describe` does not ask twice. */
const inspected = new WeakMap<Blob, WebxdcArchive>();

function appKind(store: Store): ShelfKind<AppEntry> {
    return {
        kind: 'app',
        max: APPS_MAX,
        parse(o) {
            const size = num(o.size);
            if (size > APP_MAX_BYTES) return null;
            return { name: xdcName(typeof o.name === 'string' ? o.name.slice(0, 240) : ''), size, added: num(o.added) };
        },
        write: (e) => ({ name: e.name, size: e.size, added: e.added }),
        mime: () => WEBXDC_MIME,
        async describe(acc, blob, entry) {
            // Saved here, or come from the account's other device: every chat has it from now on.
            const bytes = new Uint8Array(await blob.arrayBuffer());
            void appCache(store).put(acc, bytes, [savedName(await sha256Hex(bytes))]);
            const meta = inspected.get(blob) ?? (await inspect(store, acc, blob, entry.name));
            return {
                name: String(meta.name ?? '').slice(0, 200),
                icon: iconUrl(meta),
                source: /^https?:\/\//i.test(meta.source_code_url ?? '') ? String(meta.source_code_url) : '',
            };
        },
    };
}

class Apps extends Observable implements AppStore {
    #store: Store;
    #shelf: SyncedShelf<AppEntry>;

    constructor(store: Store, opts: { cache: ShelfCache; transfer: ShelfTransfer }) {
        super();
        this.#store = store;
        this.#shelf = new SyncedShelf(store, appKind(store), {
            ...opts,
            onFull: () => store.ui.toast(t('Storage full'), 5000),
            onEvicted: (_acc, n) => store.ui.toast(madeRoom(n), 5000),
        });
        this.#shelf.subscribe(() => this.changed());
    }

    list(acc: string): SavedApp[] {
        return this.#shelf.items(acc).map(({ id, entry, state, meta }) => ({
            id,
            name: meta.name || entry.name.replace(/\.xdc$/i, ''),
            file: entry.name,
            icon: meta.icon ?? '',
            source: meta.source ?? '',
            bytes: entry.size,
            added: entry.added * 1000,
            state,
        }));
    }

    want(acc: string, id: string): void {
        this.#shelf.want(acc, id);
    }

    async saveFromMessage(acc: string, a: { url: string; name?: string }, names: string[] = []): Promise<void> {
        try {
            const held = names.length ? await appCache(this.#store).find(acc, names) : null;
            const bytes = held ?? (await this.#store.attachmentBytes(a.url));
            await this.#add(acc, new Blob([bytes as BlobPart], { type: WEBXDC_MIME }), xdcName(a.name ?? ''));
            this.#store.ui.toast(t('App saved'));
        } catch (err) {
            this.#refused(err);
        }
    }

    async addFile(acc: string, file: File): Promise<void> {
        try {
            const blob = new Blob([file], { type: WEBXDC_MIME });
            if (!(await this.#isApp(acc, file.name, blob))) throw new Error(t('An app is a .xdc file.'));
            await this.#add(acc, blob, xdcName(file.name));
            this.#store.ui.toast(t('App saved'));
        } catch (err) {
            this.#refused(err);
        }
    }

    /**
     * A picked file is taken for an app when its name ends .xdc (libtacky
     * reads it later all the same), else when libtacky's reader takes the
     * archive (`webxdc inspect`, which refuses what is not an app): an
     * Android picker may name a pick without its suffix, and lets any zip
     * through (APP_ACCEPT_ANDROID).
     */
    async #isApp(acc: string, name: string, blob: Blob): Promise<boolean> {
        if (isXdcName(name)) return true;
        // Past what any app may unpack to: no app, and not read whole to find out.
        if (blob.size > MAX_APP_BYTES) return false;
        try {
            inspected.set(blob, await inspect(this.#store, acc, blob, xdcName(name)));
            return true;
        } catch {
            return false;
        }
    }

    #refused(err: unknown): void {
        const line = refusalLine(err, t);
        if (line) this.#store.ui.toast(line, 5000);
        else this.#store.ui.toast(t('Could not save the app: {why}', { why: errorText(err) }), 5000);
    }

    async #add(acc: string, blob: Blob, file: string): Promise<void> {
        if (blob.size > APP_MAX_BYTES) throw new ShelfTooLarge();
        // libtacky's reader first: what it refuses (no archive, no index.html) is not kept.
        if (!inspected.has(blob)) inspected.set(blob, await inspect(this.#store, acc, blob, file));
        await this.#shelf.save(acc, blob, { name: file });
    }

    async sendSaved(acc: string, chat: string, id: string): Promise<void> {
        await this.#shelf.ready(acc);
        const r = this.list(acc).find((x) => x.id === id);
        if (!r) throw new Error(t('This app is no longer saved.'));
        const blob = await this.#shelf.blob(acc, id);
        if (!blob) throw new Error(t('Not available'));
        await this.sendFile(acc, chat, new File([blob], r.file, { type: WEBXDC_MIME }));
        void this.#shelf.touch(acc, id);
    }

    async sendFile(acc: string, chat: string, file: File): Promise<void> {
        if (secretChat(this.#store, acc, chat)) {
            this.#store.ui.toast(t('A secret chat carries text only.'), 5000);
            return;
        }
        if (await heldBackNow(this.#store, acc, chat, 'attach')) return;
        const files = this.#store.backend.files;
        if (!files) {
            this.#store.ui.toast(t('Apps cannot be sent from here.'), 5000);
            return;
        }
        if (!(await this.#isApp(acc, file.name, file))) {
            this.#store.ui.toast(t('An app is a .xdc file.'), 5000);
            return;
        }
        if (this.#store.backend.browser) {
            // A tab's worker has no HTTP, so `send_app` cannot upload there: the page's
            // own upload into a thread of its own, which is all send_app does.
            const app = new File([file], xdcName(file.name), { type: WEBXDC_MIME });
            const thread = crypto.randomUUID();
            await appCache(this.#store).put(acc, new Uint8Array(await app.arrayBuffer()), [sentName(acc, chat, thread)]);
            this.#store.sendFile([app], { thread });
            return;
        }
        try {
            const path = await writeFile(files, 'outbox', xdcName(file.name), file);
            const appId = await this.#store.api.wire.webxdc.send_app({ acc, jid: chat, path });
            // Its card opens from here: our own app is never downloaded.
            await appCache(this.#store).put(acc, new Uint8Array(await file.arrayBuffer()), [sentName(acc, chat, String(appId ?? ''))]);
        } catch (err) {
            this.#store.ui.toast(t('Could not send the app: {why}', { why: refusalText(err) }), 5000);
        }
    }

    async remove(acc: string, id: string): Promise<void> {
        await this.#shelf.remove(acc, id);
        void appCache(this.#store).forget(acc, [savedName(id)]);
    }

    async clear(): Promise<void> {
        await this.#shelf.clear();
    }
}

/** A saved app this device has already is not asked of the server; the shelf checks its hash as of any. */
function fromCache(store: Store, t: ShelfTransfer): ShelfTransfer {
    return {
        put: (acc, id, bytes) => t.put(acc, id, bytes),
        get: async (acc, id, sealing) => (await appCache(store).find(acc, [], id)) ?? t.get(acc, id, sealing),
        drop: (acc, id, parts) => t.drop(acc, id, parts),
    };
}

/** The saved apps; `opts` for a test (a cache, a transfer). */
export function apps(store: Store, opts?: { cache?: ShelfCache; transfer?: ShelfTransfer }): AppStore {
    return store.feature(
        'apps',
        () => new Apps(store, { cache: opts?.cache ?? idbShelfCache() ?? memoryShelfCache(), transfer: fromCache(store, opts?.transfer ?? pepTransfer(store)) }),
    );
}
