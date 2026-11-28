/**
 * The pictures (and posters, clips, originals) the page has drawn, held in
 * memory as blobs with their object URLs, so a chat opened again, a picture
 * opened again in the viewer, or a sticker drawn twice is drawn from here
 * without reading the browser's cache, decrypting or decoding anything.
 *
 * Byte-accounted against a quota: when an entry would take it over, the
 * least recently **used** entries go first (LRU: every hit moves an entry to
 * the back of the queue) and their object URLs are revoked then, and only
 * then. An entry that is on screen is pinned (`pin`, counted per holder) and
 * never evicted; while everything is pinned the quota may be exceeded until
 * something is unpinned. One entry larger than a quarter of the quota is not
 * kept at all (`put` answers null), so a single long video cannot empty the
 * cache of every picture.
 *
 * Memory only: nothing here outlives the page, and the bytes on disk stay
 * where `state/attachments.ts` keeps them (ciphertext for encrypted shares).
 */

/** One drawn file: what a row (or the viewer) shows, and what it costs. */
export interface MediaEntry {
    readonly key: string;
    /** The object URL of `blob`, alive until the entry is evicted or deleted. */
    readonly src: string;
    readonly blob: Blob;
    /** A video's poster frame, when the entry has one. */
    readonly poster: string;
    readonly posterBlob: Blob | null;
    /** The picture's (original's) size, for the row's box before paint. */
    readonly width: number;
    readonly height: number;
    /** The original file's size in bytes (what the row says), not this entry's. */
    readonly size: number;
    /** What this entry holds in memory: `blob` and `posterBlob`. */
    readonly bytes: number;
}

export interface MediaPut {
    blob: Blob;
    width?: number;
    height?: number;
    size?: number;
    posterBlob?: Blob | null;
}

/** 128 MB on a desktop, 48 MB on a phone (the user, 2026-11-28). */
export const DESKTOP_QUOTA = 128 * 1024 * 1024;
export const PHONE_QUOTA = 48 * 1024 * 1024;

/** The quota for where this page runs: a phone's (Android, iOS) or a desktop's. */
export function defaultMediaQuota(ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''): number {
    return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ? PHONE_QUOTA : DESKTOP_QUOTA;
}

interface Urls {
    create(blob: Blob): string;
    revoke(src: string): void;
}

const BROWSER_URLS: Urls = {
    create: (blob) => URL.createObjectURL(blob),
    revoke: (src) => URL.revokeObjectURL(src),
};

export class MediaCache {
    #quota: number;
    #urls: Urls;
    /** Least recently used first: a Map keeps insertion order, and a hit re-inserts. */
    #entries = new Map<string, MediaEntry>();
    #pins = new Map<string, number>();
    /** Every object URL an entry owns (src and poster), to its key. */
    #owned = new Map<string, string>();
    #bytes = 0;
    /** Entries dropped to stay under the quota, for the log and the tests. */
    evictions = 0;

    constructor(quota = defaultMediaQuota(), urls: Urls = BROWSER_URLS) {
        this.#quota = Math.max(0, quota);
        this.#urls = urls;
    }

    get quota(): number {
        return this.#quota;
    }

    /** What the entries hold, in bytes. */
    get bytes(): number {
        return this.#bytes;
    }

    get size(): number {
        return this.#entries.size;
    }

    /** A new quota; entries over it go at once (pinned ones stay). */
    setQuota(quota: number): void {
        this.#quota = Math.max(0, quota);
        this.#evict();
    }

    /** The entry under `key`, now the most recently used; undefined when there is none. */
    get(key: string): MediaEntry | undefined {
        const e = this.#entries.get(key);
        if (!e) return undefined;
        this.#entries.delete(key);
        this.#entries.set(key, e);
        return e;
    }

    /** The entry under `key`, its place in the queue left alone. */
    peek(key: string): MediaEntry | undefined {
        return this.#entries.get(key);
    }

    has(key: string): boolean {
        return this.#entries.has(key);
    }

    /**
     * Keep `blob` under `key` and answer its entry, the most recently used.
     * An entry already there and pinned (on screen) is kept and answered
     * instead, so a picture shown is never revoked under its row; an
     * unpinned one is replaced. Null when the entry alone is over a quarter
     * of the quota: the caller then draws it as before, uncached.
     */
    put(key: string, item: MediaPut): MediaEntry | null {
        const old = this.#entries.get(key);
        if (old && this.pinned(key)) return this.get(key)!;
        const bytes = item.blob.size + (item.posterBlob?.size ?? 0);
        if (bytes > this.#quota / 4) {
            if (old) this.delete(key);
            return null;
        }
        if (old) this.delete(key);
        const src = this.#urls.create(item.blob);
        const poster = item.posterBlob ? this.#urls.create(item.posterBlob) : '';
        const entry: MediaEntry = {
            key,
            src,
            blob: item.blob,
            poster,
            posterBlob: item.posterBlob ?? null,
            width: item.width ?? 0,
            height: item.height ?? 0,
            size: item.size ?? 0,
            bytes,
        };
        this.#entries.set(key, entry);
        this.#owned.set(src, key);
        if (poster) this.#owned.set(poster, key);
        this.#bytes += bytes;
        this.#evict(key);
        return entry;
    }

    /** Whether `src` (an object URL) belongs to an entry here: then only eviction revokes it. */
    owns(src: string): boolean {
        return !!src && this.#owned.has(src);
    }

    /** The key of the entry that owns `src`, or ''. */
    keyOf(src: string): string {
        return this.#owned.get(src) ?? '';
    }

    /** One more holder shows the entry owning `src` (a row, the viewer): it is not evicted. */
    pin(src: string): void {
        const key = this.#owned.get(src);
        if (!key) return;
        this.#pins.set(key, (this.#pins.get(key) ?? 0) + 1);
    }

    /** One holder of the entry owning `src` let it go; at none it may be evicted again. */
    unpin(src: string): void {
        const key = this.#owned.get(src);
        if (!key) return;
        const n = (this.#pins.get(key) ?? 0) - 1;
        if (n > 0) this.#pins.set(key, n);
        else this.#pins.delete(key);
        if (n <= 0) this.#evict();
    }

    pinned(key: string): boolean {
        return (this.#pins.get(key) ?? 0) > 0;
    }

    /** Drop one entry now, pinned or not (a file forgotten), its URLs revoked. */
    delete(key: string): void {
        const e = this.#entries.get(key);
        if (!e) return;
        this.#entries.delete(key);
        this.#pins.delete(key);
        this.#drop(e);
    }

    /** Drop every entry whose key `match` takes, pinned or not. */
    deleteWhere(match: (key: string) => boolean): void {
        for (const key of [...this.#entries.keys()]) if (match(key)) this.delete(key);
    }

    /** Drop every entry (the account's store locked, the page going away). */
    clear(): void {
        for (const e of this.#entries.values()) this.#drop(e);
        this.#entries.clear();
        this.#pins.clear();
    }

    #drop(e: MediaEntry): void {
        this.#owned.delete(e.src);
        if (e.poster) this.#owned.delete(e.poster);
        this.#bytes -= e.bytes;
        this.#urls.revoke(e.src);
        if (e.poster) this.#urls.revoke(e.poster);
    }

    /** Least recently used first, the pinned and `keep` passed over, until under the quota. */
    #evict(keep = ''): void {
        if (this.#bytes <= this.#quota) return;
        for (const [key, e] of this.#entries) {
            if (this.#bytes <= this.#quota) break;
            if (key === keep || this.pinned(key)) continue;
            this.#entries.delete(key);
            this.#drop(e);
            this.evictions++;
        }
    }
}
