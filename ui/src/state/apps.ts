import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { SyncedShelf, idbShelfCache, memoryShelfCache, shelfTransfer, syncFull, type ShelfCache, type ShelfEntry, type ShelfKind, type ShelfTransfer } from './synced-shelf.js';
import { writeFile } from '../protocol/transport.js';
import type { WebxdcArchive } from '../protocol/generated/api.js';
import { WEBXDC_MIME } from '../protocol/webxdc.js';
import { toBase64 } from '../protocol/bytes.js';
import { iconUrl, refusalText } from './webxdc.js';
import { t } from '../i18n/index.js';

/*
 * The apps the user saved, for the Media sheet's Apps tab (DESIGN §5 of
 * webapps-1212): per ACCOUNT and synced to its other devices exactly as the
 * saved GIFs are (state/synced-shelf.ts, sync-0.md §7.1 `app/<sha256>`
 * {name, size, added, url}, the name the .xdc's file name), bounded in
 * count and in bytes, a save past either refused as "Storage full" (never
 * an eviction). A tap sends one into the open chat as an app (`webxdc
 * send_app`). "Save app" on an app's card keeps its bytes as Save GIF does
 * (a card of a message we sent: its file kept where it is, `file keep`);
 * "Add from file…" keeps a picked one. Name and icon are read off the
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
    /** `ready`, `loading` (being fetched), `missing` ("Not available"). */
    state: 'ready' | 'loading' | 'missing';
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
    /** Keep an app from a message of `acc`'s (`own`: one this account sent, whose file is kept where it is). */
    saveFromMessage(acc: string, a: { url: string; name?: string; own?: boolean }): Promise<void>;
    remove(acc: string, id: string): Promise<void>;
    /** Every saved app's bytes gone from this device (Start over). */
    clear(): Promise<void>;
}

/** How many saved apps an account keeps, and how many bytes of them. */
export const APPS_MAX = 100;
export const APPS_MAX_BYTES = 256 * 1024 * 1024;
/** One app's most: libtacky's reader refuses a bigger archive (32 MiB). */
export const APP_MAX_BYTES = 32 * 1024 * 1024;

/** An `app/<sha256>` entry (sync-0.md §7.1). */
export type AppEntry = ShelfEntry;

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
        maxBytes: APPS_MAX_BYTES,
        parse(v) {
            if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
            const o = v as Record<string, unknown>;
            const url = typeof o.url === 'string' ? o.url.slice(0, 4096) : '';
            if (url && !/^aesgcm:\/\//i.test(url)) return null;
            const size = num(o.size);
            if (size > APP_MAX_BYTES) return null;
            return { name: xdcName(typeof o.name === 'string' ? o.name.slice(0, 240) : ''), size, added: num(o.added), url };
        },
        write: (e) => ({ name: e.name, size: e.size, added: e.added, url: e.url }),
        mime: () => WEBXDC_MIME,
        async describe(acc, blob, entry) {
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
        this.#shelf = new SyncedShelf(store, appKind(store), opts);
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

    async saveFromMessage(acc: string, a: { url: string; name?: string; own?: boolean }): Promise<void> {
        try {
            const bytes = await this.#store.attachmentBytes(a.url);
            await this.#add(acc, new Blob([bytes as BlobPart], { type: WEBXDC_MIME }), xdcName(a.name ?? ''), a.own ? a.url : undefined);
            this.#store.ui.toast(t('App saved'));
        } catch (err) {
            this.#refused(err);
        }
    }

    async addFile(acc: string, file: File): Promise<void> {
        try {
            if (!/\.xdc$/i.test(file.name)) throw new Error(t('An app is a .xdc file.'));
            await this.#add(acc, new Blob([file], { type: WEBXDC_MIME }), xdcName(file.name));
            this.#store.ui.toast(t('App saved'));
        } catch (err) {
            this.#refused(err);
        }
    }

    #refused(err: unknown): void {
        if (syncFull(err)) this.#store.ui.toast(t('Storage full'), 5000);
        else this.#store.ui.toast(t('Could not save the app: {why}', { why: errorText(err) }), 5000);
    }

    async #add(acc: string, blob: Blob, file: string, reuse?: string): Promise<void> {
        if (blob.size > APP_MAX_BYTES) throw new Error(t('This app is too large to open.'));
        // libtacky's reader first: what it refuses (no archive, no index.html) is not kept.
        inspected.set(blob, await inspect(this.#store, acc, blob, file));
        await this.#shelf.save(acc, blob, { name: file }, reuse ? { reuse } : {});
    }

    async sendSaved(acc: string, chat: string, id: string): Promise<void> {
        await this.#shelf.ready(acc);
        const r = this.list(acc).find((x) => x.id === id);
        if (!r) throw new Error(t('This app is no longer saved.'));
        const blob = await this.#shelf.blob(acc, id);
        if (!blob) throw new Error(t('Not available'));
        await this.sendFile(acc, chat, new File([blob], r.file, { type: WEBXDC_MIME }));
    }

    async sendFile(acc: string, chat: string, file: File): Promise<void> {
        if (secretChat(this.#store, acc, chat)) {
            this.#store.ui.toast(t('A secret chat carries text only.'), 5000);
            return;
        }
        const files = this.#store.backend.files;
        if (!files) {
            this.#store.ui.toast(t('Apps cannot be sent from here.'), 5000);
            return;
        }
        try {
            const path = await writeFile(files, 'outbox', xdcName(file.name), file);
            await this.#store.api.wire.webxdc.send_app({ acc, jid: chat, path });
        } catch (err) {
            this.#store.ui.toast(t('Could not send the app: {why}', { why: refusalText(err) }), 5000);
        }
    }

    async remove(acc: string, id: string): Promise<void> {
        await this.#shelf.remove(acc, id);
    }

    async clear(): Promise<void> {
        await this.#shelf.clear();
    }
}

/** The saved apps; `opts` for a test (a cache, a transfer). */
export function apps(store: Store, opts?: { cache?: ShelfCache; transfer?: ShelfTransfer }): AppStore {
    return store.feature(
        'apps',
        () => new Apps(store, { cache: opts?.cache ?? idbShelfCache() ?? memoryShelfCache(), transfer: opts?.transfer ?? shelfTransfer(store) }),
    );
}
