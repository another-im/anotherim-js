import type { Store } from './store.js';
import { heldBackNow } from './mux-rights.js';
import { Observable, errorText } from './observable.js';
import { logText } from './reason.js';
import { forgetGifs, idbShelf, type GifRecord, type GifShelf } from './gif-shelf.js';
import { ShelfFull, ShelfTooLarge, ShelfUnsupported, SyncedShelf, idbShelfCache, memoryShelfCache, pepTransfer, refusalLine, syncFull, type ShelfCache, type ShelfEntry, type ShelfKind, type ShelfTransfer } from './synced-shelf.js';
import { localJson, localSetJson } from './local.js';
import { imageSize } from '../protocol/thumbs.js';
import { t, tn } from '../i18n/index.js';

/**
 * The GIFs the user saved, for the Media sheet's GIFs tab: "Save GIF" on a
 * message keeps a copy of its bytes as they are (no transcoding: a GIF is
 * an image/gif, or a short silent video/webm or video/mp4), and a tap on
 * one sends those bytes again as a GIF -- `message send_file -animation 1`
 * (https://ns.another.im/animation/0), which a receiver plays muted and
 * looping.
 *
 * Saved per ACCOUNT and synced to its other devices (state/synced-shelf.ts,
 * sync-0.md §7.1 `gif/<sha256>`, the bytes sealed in the account's own
 * PEP), at most `GIFS_MAX`, each at most 4 MiB ("Too large to save"); a
 * save past the count, or one the store or the server has no room for,
 * removes the least recently used saved items (GIFs and apps alike) to
 * make room and says so. The tab shows the open chat's account's; a GIF's
 * bytes are fetched when its cell is shown, its `used` stamped when sent.
 *
 * Builds before this one kept them per installation (gif-shelf.ts): on the
 * first run they move into the account in front then, one after another in
 * the background (`migrate`), until the first refusal; what is left stays
 * on this device, usable from that account's tab, and is never retried.
 * No search, no provider: nothing here asks any server for GIFs.
 */

/** One saved GIF, as the GIFs tab draws it. */
export interface SavedGif {
    id: string;
    name: string;
    mime: string;
    width?: number;
    height?: number;
    bytes: number;
    /** When it was saved, ms since the epoch. */
    added: number;
    /** An object URL over its bytes, for the grid; '' while they are not here. */
    src: string;
    /** `ready`, `remote` (on the server, not asked yet), `loading` (being fetched), `missing` ("Not available": not to be had). */
    state: 'ready' | 'remote' | 'loading' | 'missing';
    /** Kept on this device alone: left from before GIFs were per account, the account had no room. */
    local?: boolean;
}

export interface GifStore {
    /** `acc`'s saved GIFs, newest first; [] until read (the read is started, and `subscribe` told). */
    list(acc: string): SavedGif[];
    subscribe(fn: () => void): () => void;
    /** Send a saved GIF to the open chat (`acc`, `chat` must be it). */
    sendGif(acc: string, chat: string, id: string): Promise<void>;
    /** Send a picked file as a GIF: image/gif, video/webm or video/mp4, else refused in words. */
    sendFileAsGif(acc: string, chat: string, file: File): Promise<void>;
    remove(acc: string, id: string): Promise<void>;
    /** A GIF's cell is shown: its bytes asked for when not here. */
    want(acc: string, id: string): void;
    /** Keep a GIF from a message of `acc`'s: its bytes fetched (decrypted) as Save… fetches them. */
    saveFromMessage(acc: string, a: { url: string; name?: string; mime?: string; width?: number; height?: number }): Promise<void>;
    /** Every saved GIF's bytes gone from this device (Start over). */
    clear(): Promise<void>;
}

/** How many saved GIFs an account keeps. */
export const GIFS_MAX = 200;

/** A `gif/<sha256>` entry (sync-0.md §7.1). */
export interface GifEntry extends ShelfEntry {
    type: string;
    width: number;
    height: number;
}

/** The media types a GIF goes as, by the file's type or else its extension. */
const GIF_TYPES: Record<string, string> = { gif: 'image/gif', webm: 'video/webm', mp4: 'video/mp4' };

/** The file's GIF media type, or '' when it is no GIF we send. */
function gifType(file: { type: string; name: string }): string {
    const type = file.type.toLowerCase().split(';')[0]!.trim();
    if (type) return Object.values(GIF_TYPES).includes(type) ? type : '';
    const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
    return GIF_TYPES[ext] ?? '';
}

/** A name for the file a GIF goes out as: its own, else one by its type. */
function fileName(name: string, mime: string): string {
    if (name) return name;
    const ext = Object.entries(GIF_TYPES).find(([, m]) => m === mime)?.[0] ?? 'gif';
    return `gif.${ext}`;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const str = (v: unknown, max = 512) => (typeof v === 'string' ? v.slice(0, max) : '');

export const GIF_KIND: ShelfKind<GifEntry> = {
    kind: 'gif',
    max: GIFS_MAX,
    parse(v) {
        const o = v;
        const type = str(o.type, 64).toLowerCase();
        if (!Object.values(GIF_TYPES).includes(type)) return null;
        return { name: str(o.name, 240), type, size: num(o.size), width: num(o.width), height: num(o.height), added: num(o.added) };
    },
    write: (e) => ({ name: e.name, type: e.type, size: e.size, width: e.width, height: e.height, added: e.added }),
    mime: (e) => e.type,
};

/** The one line said when saving removed old items to make room (D21). */
export function madeRoom(n: number): string {
    return tn('Removed {n} old saved item to make room', 'Removed {n} old saved items to make room', n);
}

/** Where the move of the installation's GIFs into an account stands (localStorage, this installation's). */
export const GIFS_MOVED_KEY = 'anotherim.gifs.moved';
interface Moved {
    /** The account they move into: the one in front at the first run. */
    acc: string;
    /** `moving` (resumed at the next start), `stopped` (refused once: the rest stay here), `done`. */
    state: 'moving' | 'stopped' | 'done';
}

function readMoved(): Moved | null {
    const v = localJson(GIFS_MOVED_KEY) as Partial<Moved> | null;
    if (!v || typeof v.acc !== 'string' || !['moving', 'stopped', 'done'].includes(String(v.state))) return null;
    return v as Moved;
}

class Gifs extends Observable implements GifStore {
    #store: Store;
    #shelf: SyncedShelf<GifEntry>;
    /** The installation's shelf of before, while anything is left on it. */
    #legacy: GifShelf | null;
    #legacyRows: Array<GifRecord & { src: string }> | null = null;
    #reading: Promise<void> | null = null;
    #moving: Promise<void> | null = null;

    constructor(store: Store, opts: { cache: ShelfCache; transfer: ShelfTransfer; legacy: GifShelf | null }) {
        super();
        this.#store = store;
        this.#shelf = new SyncedShelf(store, GIF_KIND, {
            cache: opts.cache,
            transfer: opts.transfer,
            onFull: () => store.ui.toast(t('Storage full'), 5000),
            onEvicted: (_acc, n) => store.ui.toast(madeRoom(n), 5000),
        });
        this.#shelf.subscribe(() => this.changed());
        this.#legacy = readMoved()?.state === 'done' ? null : opts.legacy;
    }

    /** The GIFs left on the installation's shelf of before, for `acc` (the account they were moving into). */
    #left(acc: string): Array<GifRecord & { src: string }> {
        if (!this.#legacy || !this.#legacyRows) return [];
        return readMoved()?.acc === acc ? this.#legacyRows : [];
    }

    list(acc: string): SavedGif[] {
        if (this.#legacy && !this.#legacyRows) void this.#readLegacy();
        const out: SavedGif[] = this.#shelf.items(acc).map(({ id, entry, state, src }) => ({
            id,
            name: entry.name,
            mime: entry.type,
            ...(entry.width && entry.height ? { width: entry.width, height: entry.height } : {}),
            bytes: entry.size,
            added: entry.added * 1000,
            src,
            state,
        }));
        const have = new Set(out.map((g) => g.id));
        for (const r of this.#left(acc)) {
            if (have.has(r.id)) continue;
            out.push({
                id: r.id,
                name: r.name,
                mime: r.mime,
                ...(r.width && r.height ? { width: r.width, height: r.height } : {}),
                bytes: r.bytes,
                added: r.added,
                src: r.src,
                state: 'ready',
                local: true,
            });
        }
        return out.sort((a, b) => b.added - a.added);
    }

    #readLegacy(): Promise<void> {
        return (this.#reading ??= this.#legacy!.all().then(
            (rows) => {
                this.#legacyRows = rows.map((r) => ({ ...r, src: URL.createObjectURL(r.blob) }));
                this.changed();
            },
            (err: unknown) => {
                console.warn('anotherim: saved GIFs of before not read', logText(err));
                this.#legacyRows = [];
                this.changed();
            },
        ));
    }

    want(acc: string, id: string): void {
        this.#shelf.want(acc, id);
    }

    async saveFromMessage(acc: string, a: { url: string; name?: string; mime?: string; width?: number; height?: number }): Promise<void> {
        try {
            const bytes = await this.#store.attachmentBytes(a.url);
            const mime = gifType({ type: a.mime ?? '', name: a.name ?? '' }) || (a.mime ?? '');
            const blob = new Blob([bytes as BlobPart], { type: mime });
            await this.#save(acc, blob, a.name ?? '', mime, a.width, a.height);
            this.#store.ui.toast(t('GIF saved'));
        } catch (err) {
            const line = refusalLine(err, t);
            if (line) this.#store.ui.toast(line, 5000);
            else this.#store.ui.toast(t('Could not save the GIF: {why}', { why: errorText(err) }), 5000);
        }
    }

    async #save(acc: string, blob: Blob, name: string, mime: string, width?: number, height?: number, added?: number, evict = true): Promise<void> {
        let size = width && height ? { width, height } : null;
        if (!size && mime === 'image/gif') size = await imageSize(blob).catch(() => null);
        await this.#shelf.save(acc, blob, { name, type: mime, width: size?.width ?? 0, height: size?.height ?? 0 }, { ...(added ? { added } : {}), evict });
    }

    async #blob(acc: string, id: string): Promise<{ blob: Blob; name: string; mime: string } | null> {
        const g = this.list(acc).find((x) => x.id === id);
        if (!g) return null;
        if (g.local) {
            const r = this.#left(acc).find((x) => x.id === id);
            return r ? { blob: r.blob, name: r.name, mime: r.mime } : null;
        }
        const blob = await this.#shelf.blob(acc, id);
        return blob ? { blob, name: g.name, mime: g.mime } : null;
    }

    async sendGif(acc: string, chat: string, id: string): Promise<void> {
        await this.#shelf.ready(acc);
        if (this.#legacy) await this.#readLegacy();
        const g = await this.#blob(acc, id);
        if (!g) throw new Error(this.list(acc).some((x) => x.id === id) ? t('Not available') : t('This GIF is no longer saved.'));
        await this.#sendTo(acc, chat, new File([g.blob], fileName(g.name, g.mime), { type: g.mime }));
        if (!this.#left(acc).some((r) => r.id === id)) void this.#shelf.touch(acc, id);
    }

    async sendFileAsGif(acc: string, chat: string, file: File): Promise<void> {
        const type = gifType(file);
        if (!type) {
            this.#store.ui.toast(t('A GIF is a .gif, .webm or .mp4 file.'), 4000);
            return;
        }
        await this.#sendTo(acc, chat, file.type === type ? file : new File([file], file.name, { type }));
    }

    /** Into the open chat, as any file goes (its size bound the upload's), marked a GIF. */
    async #sendTo(acc: string, chat: string, file: File): Promise<void> {
        if (await heldBackNow(this.#store, acc, chat, 'attach')) return;
        const s = this.#store.state;
        if (s.activeAccount !== acc || s.openChat !== chat) throw new Error('a GIF goes to the open chat');
        this.#store.sendFile([file], { animation: true });
    }

    async remove(acc: string, id: string): Promise<void> {
        const left = this.#left(acc).find((r) => r.id === id);
        if (left) {
            await this.#legacy!.delete(id);
            URL.revokeObjectURL(left.src);
            this.#legacyRows = this.#legacyRows!.filter((r) => r.id !== id);
            this.changed();
        }
        if (this.#shelf.entries(acc).some((x) => x.id === id)) await this.#shelf.remove(acc, id);
    }

    async clear(): Promise<void> {
        for (const r of this.#legacyRows ?? []) URL.revokeObjectURL(r.src);
        this.#legacyRows = [];
        this.#legacy = null;
        forgetGifs();
        await this.#shelf.clear();
    }

    /**
     * Move the installation's GIFs of before into the account in front (the
     * first run's; resumed into the same one), oldest first, one after
     * another: each already in the account's list is only taken off the old
     * shelf (re-keyed, not doubled). The first refusal ("Storage full", one
     * too large, a server without shared items) stops it for good: the rest
     * stay on this device. Any other failure (offline) stops it until the
     * next start.
     */
    migrate(): Promise<void> {
        return (this.#moving ??= this.#migrate().finally(() => (this.#moving = null)));
    }

    async #migrate(): Promise<void> {
        if (!this.#legacy) return;
        let moved = readMoved();
        if (moved?.state === 'done' || moved?.state === 'stopped') return;
        await this.#readLegacy();
        const rows = [...(this.#legacyRows ?? [])].sort((a, b) => a.added - b.added);
        if (!rows.length) return this.#finish(moved?.acc ?? '');
        const acc = moved?.acc || this.#store.state.activeAccount;
        if (!acc) return;
        if (!moved) localSetJson(GIFS_MOVED_KEY, (moved = { acc, state: 'moving' }));
        const sync = this.#shelf.sync;
        await sync.load(acc);
        // The list read first: a GIF moved by a run cut short is in it, and is not uploaded twice.
        if (!sync.loaded(acc)) return;
        for (const r of rows) {
            try {
                // Never at the cost of the account's own saved items: the first "no room" stops it.
                await this.#save(acc, r.blob, r.name, r.mime, r.width, r.height, Math.floor(r.added / 1000) || undefined, false);
            } catch (err) {
                if (err instanceof ShelfFull || err instanceof ShelfTooLarge || err instanceof ShelfUnsupported || syncFull(err)) {
                    localSetJson(GIFS_MOVED_KEY, { acc, state: 'stopped' });
                    this.changed();
                } else {
                    console.warn('anotherim: a saved GIF was not moved into the account', logText(err));
                }
                return;
            }
            await this.#legacy?.delete(r.id).catch(() => undefined);
            URL.revokeObjectURL(r.src);
            if (this.#legacyRows) this.#legacyRows = this.#legacyRows.filter((x) => x.id !== r.id);
            this.changed();
        }
        this.#finish(acc);
    }

    #finish(acc: string): void {
        localSetJson(GIFS_MOVED_KEY, { acc, state: 'done' });
        this.#legacy = null;
        this.#legacyRows = null;
        forgetGifs();
        this.changed();
    }
}

export type GifsFeature = GifStore & { migrate(): Promise<void> };

/** The saved GIFs; `opts` for a test (a cache, a transfer, the shelf of before). */
export function gifs(store: Store, opts?: { cache?: ShelfCache; transfer?: ShelfTransfer; legacy?: GifShelf | null }): GifsFeature {
    return store.feature(
        'gifs',
        () =>
            new Gifs(store, {
                cache: opts?.cache ?? idbShelfCache() ?? memoryShelfCache(),
                transfer: opts?.transfer ?? pepTransfer(store),
                legacy: opts && 'legacy' in opts ? (opts.legacy ?? null) : idbShelf(),
            }),
    );
}

/** Whether the installation's GIFs of before may still be moving into an account (state/shelf-hooks.ts). */
export function gifsToMove(): boolean {
    const state = readMoved()?.state;
    return state !== 'done' && state !== 'stopped' && typeof indexedDB !== 'undefined';
}
