import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { idbShelf, memoryShelf, type GifRecord, type GifShelf } from './gif-shelf.js';
import { imageSize } from '../protocol/thumbs.js';
import { t } from '../i18n/index.js';

/**
 * The GIFs the user saved here, for the Media sheet's GIFs tab: "Save GIF"
 * on a message keeps a copy of its bytes as they are (no transcoding: a
 * GIF is an image/gif, or a short silent video/webm or video/mp4), and a
 * tap on one sends those bytes again as a GIF -- `message send_file
 * -animation 1` (libtacky 1.3.0's urn:tacky:animation:0), which a receiver
 * plays muted and looping. While the pinned libtacky lacks the option the
 * file goes without it (`SEND_FILE_ANIMATION`, protocol/api.ts): an
 * image/gif still loops by itself, a clip is drawn as a video.
 *
 * Kept per installation (gif-shelf.ts), at most `GIFS_MAX`, newest first;
 * saving past that drops the oldest and says so. No search, no provider:
 * nothing here asks any server for GIFs.
 */

/** One saved GIF, as the GIFs tab draws it. */
export interface SavedGif {
    id: string;
    name: string;
    mime: string;
    width?: number;
    height?: number;
    bytes: number;
    added: number;
    /** An object URL over its bytes, for the grid. */
    src: string;
}

export interface GifStore {
    /** The saved GIFs, newest first; [] until read (the read is started, and `subscribe` told). */
    list(): SavedGif[];
    subscribe(fn: () => void): () => void;
    /** Send a saved GIF to the open chat (`acc`, `chat` must be it). */
    sendGif(acc: string, chat: string, id: string): Promise<void>;
    /** Send a picked file as a GIF: image/gif, video/webm or video/mp4, else refused in words. */
    sendFileAsGif(acc: string, chat: string, file: File): Promise<void>;
    remove(id: string): Promise<void>;
    /** Keep a GIF from a message: its bytes fetched (decrypted) as Save… fetches them. */
    saveFromMessage(a: { url: string; name?: string; mime?: string; width?: number; height?: number }): Promise<void>;
    /** Every saved GIF gone (Start over). */
    clear(): Promise<void>;
}

/** How many saved GIFs are kept. */
const GIFS_MAX = 200;

/** The media types a GIF goes as, by the file's type or else its extension. */
const GIF_TYPES: Record<string, string> = { gif: 'image/gif', webm: 'video/webm', mp4: 'video/mp4' };

/** The file's GIF media type, or '' when it is no GIF we send. */
function gifType(file: { type: string; name: string }): string {
    const type = file.type.toLowerCase().split(';')[0]!.trim();
    if (type) return Object.values(GIF_TYPES).includes(type) ? type : '';
    const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
    return GIF_TYPES[ext] ?? '';
}

async function sha256Hex(blob: Blob): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A name for the file a GIF goes out as: its own, else one by its type. */
function fileName(name: string, mime: string): string {
    if (name) return name;
    const ext = Object.entries(GIF_TYPES).find(([, m]) => m === mime)?.[0] ?? 'gif';
    return `gif.${ext}`;
}

class Gifs extends Observable implements GifStore {
    #store: Store;
    #shelf: GifShelf;
    #rows: Array<GifRecord & { src: string }> | null = null;
    #reading: Promise<void> | null = null;

    constructor(store: Store, shelf: GifShelf) {
        super();
        this.#store = store;
        this.#shelf = shelf;
    }

    list(): SavedGif[] {
        if (!this.#rows) {
            void this.#read();
            return [];
        }
        return this.#rows.map(({ blob: _blob, ...g }) => g);
    }

    #read(): Promise<void> {
        this.#reading ??= this.#shelf.all().then(
            (rows) => {
                this.#rows = rows.sort((a, b) => b.added - a.added).map((r) => ({ ...r, src: URL.createObjectURL(r.blob) }));
                this.changed();
            },
            (err: unknown) => {
                console.warn('anotherim: saved GIFs not read', errorText(err));
                this.#rows = [];
                this.changed();
            },
        );
        return this.#reading;
    }

    async saveFromMessage(a: { url: string; name?: string; mime?: string; width?: number; height?: number }): Promise<void> {
        try {
            const bytes = await this.#store.attachmentBytes(a.url);
            const mime = gifType({ type: a.mime ?? '', name: a.name ?? '' }) || (a.mime ?? '');
            const blob = new Blob([bytes as BlobPart], { type: mime });
            await this.#add(blob, a.name ?? '', mime, a.width, a.height);
            this.#store.ui.toast(t('GIF saved'));
        } catch (err) {
            this.#store.ui.toast(t('Could not save the GIF: {why}', { why: errorText(err) }), 5000);
        }
    }

    /** Keep `blob` (the same bytes again move to the front); the oldest dropped past `GIFS_MAX`, said so. */
    async #add(blob: Blob, name: string, mime: string, width?: number, height?: number): Promise<void> {
        await this.#read();
        const id = await sha256Hex(blob);
        let size = width && height ? { width, height } : null;
        if (!size && mime === 'image/gif') size = await imageSize(blob).catch(() => null);
        const rec: GifRecord = {
            id,
            name,
            mime,
            ...(size ? { width: size.width, height: size.height } : {}),
            bytes: blob.size,
            added: Date.now(),
            blob,
        };
        await this.#shelf.put(rec);
        const rows = this.#rows ?? [];
        const was = rows.find((r) => r.id === id);
        const kept = rows.filter((r) => r.id !== id);
        const src = was?.src ?? URL.createObjectURL(blob);
        kept.unshift({ ...rec, src });
        const over = kept.splice(GIFS_MAX);
        for (const r of over) {
            URL.revokeObjectURL(r.src);
            await this.#shelf.delete(r.id).catch(() => undefined);
        }
        this.#rows = kept;
        this.changed();
        if (over.length) this.#store.ui.toast(t('The oldest saved GIF was removed to make room.'), 4000);
    }

    async sendGif(acc: string, chat: string, id: string): Promise<void> {
        await this.#read();
        const g = this.#rows?.find((r) => r.id === id);
        if (!g) throw new Error(t('This GIF is no longer saved.'));
        this.#sendTo(acc, chat, new File([g.blob], fileName(g.name, g.mime), { type: g.mime }));
    }

    async sendFileAsGif(acc: string, chat: string, file: File): Promise<void> {
        const type = gifType(file);
        if (!type) {
            this.#store.ui.toast(t('A GIF is a .gif, .webm or .mp4 file.'), 4000);
            return;
        }
        this.#sendTo(acc, chat, file.type === type ? file : new File([file], file.name, { type }));
    }

    /** Into the open chat, as any file goes (its size bound the upload's), marked a GIF. */
    #sendTo(acc: string, chat: string, file: File): void {
        const s = this.#store.state;
        if (s.activeAccount !== acc || s.openChat !== chat) throw new Error('a GIF goes to the open chat');
        this.#store.sendFile([file], { animation: true });
    }

    async remove(id: string): Promise<void> {
        await this.#shelf.delete(id);
        const gone = this.#rows?.find((r) => r.id === id);
        if (gone) URL.revokeObjectURL(gone.src);
        if (this.#rows) this.#rows = this.#rows.filter((r) => r.id !== id);
        this.changed();
    }

    async clear(): Promise<void> {
        for (const r of this.#rows ?? []) URL.revokeObjectURL(r.src);
        this.#rows = [];
        this.changed();
        await this.#shelf.clear().catch(() => undefined);
    }
}

/** The saved GIFs of this installation; `shelf` for a test. */
export function gifs(store: Store, shelf?: GifShelf): GifStore {
    return store.feature('gifs', () => new Gifs(store, shelf ?? idbShelf() ?? memoryShelf()));
}
