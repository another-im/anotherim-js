import type { Backend } from '../protocol/backend.js';
import type { TackyApi } from '../protocol/api.js';
import { roomOf } from '../protocol/model.js';

/**
 * Told after a change, with which pictures it touched: `changed(acc, jid)`
 * says whether that JID's may now be another. Never omitted here; a source
 * that cannot tell passes none, and every picture is then asked again.
 */
type Listener = (changed?: (acc: string, jid: string) => boolean) => void;

/**
 * The avatar layer, the web twin of the Qt client's `AvatarController`.
 *
 * Hashes arrive one way, as `avatar <Update>`, and marking a JID `visible` is
 * what asks for one: tacky re-emits an <Update> from its cache for every mark,
 * so a picture it already held before this page started arrives the way a
 * change does. Asking `avatar metadata` instead would answer from the metadata
 * row alone, which can name a hash whose bytes are still missing.
 *
 * The bytes are content-addressed by hash, so they are fetched once per hash
 * and kept as a `data:` URL. Not a `blob:` URL: the desktop shell's WebKitGTK
 * and the page's CSP both take `data:` without ceremony, and an avatar is a
 * few kilobytes.
 *
 * The bytes kept are bounded: at most CACHE_CHARS of
 * data URLs, the picture drawn least recently going first. A long session
 * scrolling a gateway's thousands of contacts kept every picture it ever
 * drew. A picture gone from the cache is fetched again by the next `src`
 * that wants it, from the backend's own store, and the rows on screen are
 * the ones drawn last, so they keep theirs.
 *
 * `visible` is never withdrawn, for the reason the Qt side gives: a mark left
 * standing only means tacky keeps that JID's avatar current.
 */
export class Avatars {
    #api: TackyApi;
    /** "acc\njid" -> hash */
    #hash = new Map<string, string>();
    /** hash -> data URL, or a promise while the bytes are on their way; least recently drawn first */
    #bytes = new Map<string, string | Promise<string>>();
    /** The characters of the data URLs in `#bytes` (the promises count none). */
    #chars = 0;
    /** The hash `#bytes` holds last, so a repaint of one picture costs no reordering. */
    #lastBytes = '';
    #cacheChars: number;
    /**
     * The hashes the bound pushed out of `#bytes`, which `src` fetches again;
     * not one whose fetch failed or came back empty, which would be asked for
     * at every draw. A short hash string per picture pushed out.
     */
    #evicted = new Set<string>();
    #visible = new Set<string>();
    #decor = true;
    #listeners = new Set<Listener>();
    /**
     * "acc\njid" -> hash of the pictures `src` handed out, the latest last
     * and at most KEEP_DRAWN of them: what `keep` saves for the page after
     * a lock's reload (see `keepAvatars`).
     */
    #drawn = new Map<string, string>();
    /** The key `#drawn` holds last, so a repaint of one picture costs no reordering. */
    #lastDrawn = '';

    constructor(backend: Backend, api: TackyApi, cacheChars = CACHE_CHARS) {
        this.#api = api;
        this.#cacheChars = cacheChars;
        backend.on('avatar', 'Update', (args) => {
            const a = args as { acc?: string; jid?: string; hash?: string };
            if (!a.jid) return;
            // A removal arrives as an empty hash.
            const k = key(a.acc ?? '', a.jid);
            if (a.hash) this.#hash.set(k, a.hash);
            else this.#hash.delete(k);
            if (a.hash) void this.#fetch(a.acc ?? '', a.hash);
            this.#changed((acc, jid) => key(acc, jid) === k);
        });
    }

    /**
     * The picture for a JID as a URL an <img> can take, or '' while there is
     * none. The first call for a JID places the `visible` mark, which is what
     * makes the answer arrive; subscribe to hear when it does. With `near`
     * false (a row drawn out of view) no mark is placed: the picture is the
     * one known already, or none until the row comes near.
     */
    src(acc: string, jid: string, near = true): string {
        if (!acc || !jid) return '';
        const bare = roomOf(jid);
        // "Show profile styles" off: nobody's picture but our own, initials instead, and no mark that would fetch one.
        if (!this.#decor && bare.toLowerCase() !== acc.toLowerCase()) return '';
        const k = key(acc, bare);
        if (near && !this.#visible.has(k)) {
            this.#visible.add(k);
            this.#api.avatarVisible(acc, bare);
        }
        const hash = this.#hash.get(k);
        if (!hash) return '';
        const got = this.#bytes.get(hash);
        if (got === undefined) {
            // Pushed out of the cache: ask again, once.
            if (this.#evicted.delete(hash)) void this.#fetch(acc, hash);
            return '';
        }
        if (typeof got !== 'string') return '';
        this.#touch(hash, got);
        this.#noteDrawn(k, hash);
        return got;
    }

    /** `hash` the most recently drawn of the cache. */
    #touch(hash: string, url: string): void {
        if (this.#lastBytes === hash) return;
        this.#bytes.delete(hash);
        this.#bytes.set(hash, url);
        this.#lastBytes = hash;
    }

    /** Keep `url` as `hash`'s, the most recent, and forget the least recently drawn past CACHE_CHARS. */
    #put(hash: string, url: string): void {
        const old = this.#bytes.get(hash);
        if (typeof old === 'string') this.#chars -= old.length;
        this.#bytes.delete(hash);
        this.#bytes.set(hash, url);
        this.#evicted.delete(hash);
        this.#lastBytes = hash;
        this.#chars += url.length;
        for (const [h, v] of this.#bytes) {
            if (this.#chars <= this.#cacheChars) break;
            // The one just kept stays, even alone over the bound: dropping it
            // would only fetch it again at the next draw.
            if (h === hash || typeof v !== 'string') continue;
            this.#bytes.delete(h);
            this.#chars -= v.length;
            this.#evicted.add(h);
        }
    }

    #drop(hash: string): void {
        const old = this.#bytes.get(hash);
        if (typeof old === 'string') this.#chars -= old.length;
        this.#bytes.delete(hash);
        if (this.#lastBytes === hash) this.#lastBytes = '';
    }

    #noteDrawn(k: string, hash: string): void {
        if (this.#drawn.get(k) === hash && this.#lastDrawn === k) return;
        this.#drawn.delete(k);
        this.#drawn.set(k, hash);
        this.#lastDrawn = k;
        if (this.#drawn.size > KEEP_DRAWN) this.#drawn.delete(this.#drawn.keys().next().value as string);
    }

    /**
     * The pictures drawn last, newest first, as data URLs by hash, within
     * KEEP_CHARS of them: what the page reloaded at a lock draws before
     * the backend can answer (`keepAvatars`).
     */
    keep(): KeptAvatars {
        const jids: Array<[string, string]> = [];
        const bytes: Record<string, string> = {};
        let chars = 0;
        for (const [k, hash] of [...this.#drawn].reverse()) {
            if (this.#hash.get(k) !== hash) continue;
            const url = this.#bytes.get(hash);
            if (typeof url !== 'string') continue;
            if (!(hash in bytes)) {
                if (chars + url.length > KEEP_CHARS) continue;
                chars += url.length;
                bytes[hash] = url;
            }
            jids.push([k, hash]);
        }
        return { v: 1, jids, bytes };
    }

    /**
     * Take what the page before the reload drew (`takeKeptAvatars`): each
     * JID's hash and its bytes, as if their <Update> and fetch were done. A
     * JID the backend has told of since keeps what it was told, and the
     * marks still go out at the first `src`, so the backend's <Update>
     * (from its cache, the truth) corrects any picture changed meanwhile.
     */
    seed(kept: KeptAvatars | null): void {
        if (!kept) return;
        let any = false;
        for (const [k, hash] of kept.jids) {
            const url = kept.bytes[hash];
            if (this.#hash.has(k) || !url) continue;
            this.#hash.set(k, hash);
            if (!this.#bytes.has(hash)) this.#put(hash, url);
            any = true;
        }
        if (any) this.#changed(() => true);
    }

    /**
     * The hash on record for a JID, "" for none -- whether there is a picture
     * at all, which the account page asks before offering to remove one. The
     * hash is the truth rather than the loaded bytes, so the answer does not
     * blink while they are fetched (`AccountSettingsPage.qml`'s `hasAvatar`).
     */
    hashFor(acc: string, jid: string): string {
        return this.#hash.get(key(acc, jid)) ?? '';
    }

    /**
     * Ask the server again, ignoring the cached hash -- the way out when a
     * contact changed their picture and we never heard. The answer is an
     * ordinary <Update>.
     */
    refresh(acc: string, jid: string): void {
        if (acc && jid) this.#api.avatarRefresh(acc, roomOf(jid));
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * "Show profile styles" (`profile_styles`): off, `src` answers '' for
     * everyone but the account itself and places no `visible` mark, so the
     * page draws initials and asks libtacky for no one's picture (which
     * then keeps none, nor subscribes to any). Turned on again, the marks
     * are placed afresh at the next draw. Either way every picture redraws.
     */
    setDecor(on: boolean): void {
        if (on === this.#decor) return;
        this.#decor = on;
        if (on) this.#visible.clear();
        this.#changed(() => true);
    }

    get decor(): boolean {
        return this.#decor;
    }

    /**
     * Forget the marks. For when the backend behind them went away and a new
     * one knows nothing of them; the next `src` places each again.
     */
    reset(): void {
        this.#visible.clear();
    }

    async #fetch(acc: string, hash: string): Promise<void> {
        if (this.#bytes.has(hash)) return;
        const pending = this.#api.avatarData(acc, hash).then((b64) => (b64 ? dataUrl(b64.replace(/\s+/g, '')) : ''));
        this.#bytes.set(hash, pending);
        try {
            const url = await pending;
            // "" means the avatar went away mid-fetch, and the <Update> saying
            // so is already on its way; do not cache the absence by hash.
            if (url) this.#put(hash, url);
            else this.#drop(hash);
        } catch {
            this.#drop(hash);
        }
        // Every JID showing this hash, not only the one that asked: two
        // rooms' bookmarks, a contact and their secret chat.
        this.#changed((acc, jid) => this.#hash.get(key(acc, jid)) === hash);
    }

    /*
     * Each change names what it touched, so a picture arriving repaints the
     * avatars of its JID and not every one on the page: at start-up tacky
     * answers every row's `visible` mark with an <Update> of its own, each
     * in its own task, and with all of them repainting all of them a list
     * of 2000 chats would make millions of avatar redraws as its pictures came in
     * (tools/perf/bench-lists-webkit.py).
     */
    #changed(changed: (acc: string, jid: string) => boolean) {
        for (const fn of this.#listeners) {
            try {
                fn(changed);
            } catch (err) {
                console.error('anotherim: avatar listener threw', err);
            }
        }
    }
}

/**
 * The most characters of data URLs the page keeps:
 * a few hundred pictures at the 5-50 KB tacky's avatars weigh, base64 as
 * one-byte characters, well over a screen's worth and a chat's senders.
 */
export const CACHE_CHARS = 8 * 1024 * 1024;

/** The most pictures remembered as drawn (`keep`): a few screens of rows, the chat's senders. */
export const KEEP_DRAWN = 200;
/** The most characters of data URLs kept over a reload: sessionStorage holds a few million in all. */
export const KEEP_CHARS = 1_500_000;

/** sessionStorage: the pictures kept for the page reloaded at a lock (`keepAvatars`). */
export const KEPT_AVATARS_KEY = 'anotherim.avatars';

/** What `keep` saves: [key, hash] newest first, and each hash's data URL. */
export interface KeptAvatars {
    v: 1;
    jids: Array<[string, string]>;
    bytes: Record<string, string>;
}

/*
 * The pictures over the page's reload at a lock (state/device-lock.ts).
 * Reloaded, the page knows no picture: each is a `visible` mark, the
 * backend's <Update> and an `avatar data` answer away, and at an unlock
 * every one of those waits behind what the backend does first in that same
 * turn -- the full client built over the kept stream replays every
 * contact's presence and files what the call tier kept (libtacky client.tcl
 * AdoptedReady) -- and behind the thousands of frames that sends the page,
 * and then the catch-up's. The rows had their names (state/notice-context.ts)
 * and their dimmed dots (state/last-presence.ts) at once, and letters for
 * faces until the catch-up was through. Kept as those are, in this window's
 * sessionStorage, read once by the reloaded page and applied only once the
 * messages are open (Store's #opened): pictures contacts publish to their
 * contacts, the ones last drawn and a bounded amount of them, nothing of the
 * messages.
 */
export function keepAvatars(avatars: Avatars, storage: Pick<Storage, 'setItem'> | null = session()): void {
    if (!storage) return;
    try {
        storage.setItem(KEPT_AVATARS_KEY, JSON.stringify(avatars.keep()));
    } catch {
        // A storage that refuses (its quota): the reloaded page asks for each.
    }
}

/** What the last page kept, taken once: read and removed. */
export function takeKeptAvatars(storage: Pick<Storage, 'getItem' | 'removeItem'> | null = session()): KeptAvatars | null {
    if (!storage) return null;
    try {
        const raw = storage.getItem(KEPT_AVATARS_KEY);
        storage.removeItem(KEPT_AVATARS_KEY);
        const parsed = raw ? (JSON.parse(raw) as Partial<KeptAvatars>) : null;
        if (parsed?.v !== 1 || !Array.isArray(parsed.jids) || !parsed.bytes || typeof parsed.bytes !== 'object') return null;
        const jids = parsed.jids.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string');
        const bytes: Record<string, string> = {};
        for (const [hash, url] of Object.entries(parsed.bytes)) if (typeof url === 'string' && url.startsWith('data:image/')) bytes[hash] = url;
        return { v: 1, jids, bytes };
    } catch {
        return null;
    }
}

function session(): Storage | null {
    try {
        return typeof sessionStorage === 'undefined' ? null : sessionStorage;
    } catch {
        return null;
    }
}

function key(acc: string, jid: string): string {
    // A bookmark's `?join` suffix names the same room, and the same picture.
    return `${acc}\n${roomOf(jid)}`;
}

/**
 * The bytes as a `data:` URL. tacky hands over whatever was published without
 * a type, so the type is read off the first bytes; an image with a wrong
 * declared type is one WebKit refuses to draw where Chromium would sniff it.
 */
export function dataUrl(b64: string): string {
    return `data:${sniff(b64)};base64,${b64}`;
}

export function sniff(b64: string): string {
    // Base64 of each format's magic, which is enough to tell them apart
    // without decoding: PNG \x89PNG, JPEG \xff\xd8\xff, GIF GIF8, WebP
    // RIFF (the only RIFF an avatar is), and SVG as text.
    if (b64.startsWith('iVBOR')) return 'image/png';
    if (b64.startsWith('/9j/')) return 'image/jpeg';
    if (b64.startsWith('R0lGOD')) return 'image/gif';
    if (b64.startsWith('UklGR')) return 'image/webp';
    if (b64.startsWith('PHN2Zy') || b64.startsWith('PD94bW')) return 'image/svg+xml';
    if (b64.startsWith('AAAA')) return 'image/avif';
    return 'image/png';
}
