import type { TackyApi } from '../protocol/api.js';
import { HttpError, httpGet } from '../protocol/http.js';
import { decryptMedia, isAesgcmUrl, parseAesgcmUrl } from '../protocol/media.js';
import type { Transfer } from '../protocol/model.js';
import { thumbnail } from '../protocol/thumbs.js';
import { trace } from '../trace.js';

/** The two settings taco keeps for this, under the names taco keeps them. */
const AUTOFETCH = 'attachment_autofetch';
const AUTOFETCH_MAX = 'attachment_autofetch_max';
const AUTOFETCH_DEFAULT = 'contacts';
const AUTOFETCH_MAX_DEFAULT = 5_242_880;

/** Where the ciphertext lives between visits, when the browser allows one. */
const CACHE = 'anotherim-attachments';

/** Only these are fetched, as `is_remote_attachment_url` has it. */
function fetchable(url: string): boolean {
    return /^(https?|aesgcm):\/\//i.test(url);
}

/**
 * The media types a blob made from an attachment may carry.
 *
 * An object URL has this page's origin, and "Open" and "Save" put one where
 * a tab can *navigate* to it. A tab that navigates to a blob typed
 * `image/svg+xml`, `text/html` or `application/xhtml+xml` renders it as a
 * document, and a script inside runs as this origin -- with the store, the
 * cache and the accounts in reach. So the sender's `media-type` never names
 * a blob's type. Only a raster image or a plain audio/video type, which a
 * browser can only ever show or play, is kept; everything else is
 * `application/octet-stream`, which a tab downloads and does not render.
 * The `<img>` in the row is unaffected either way: an image element decodes
 * SVG without running anything.
 */
const SAFE_BLOB_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/bmp',
    'audio/ogg',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/webm',
    'audio/wav',
    'audio/x-wav',
    'audio/flac',
    'audio/opus',
    'video/mp4',
    'video/webm',
    'video/ogg',
    'video/quicktime',
    'video/3gpp',
]);

/** `mime` if a blob may safely carry it, else `application/octet-stream`. */
export function safeBlobType(mime: string): string {
    // Parameters (`; codecs=opus`) do not change what a tab does with it,
    // and a player does not need them on the blob.
    const bare = (mime.split(';')[0] ?? '').trim().toLowerCase();
    return SAFE_BLOB_TYPES.has(bare) ? bare : 'application/octet-stream';
}

/**
 * A url as a trace may show it: an `aesgcm://` fragment is the file's key,
 * and the trace goes to a log the reader may hand to someone.
 */
function loggable(url: string): string {
    if (!isAesgcmUrl(url)) return url;
    const hash = url.indexOf('#');
    return hash < 0 ? url : `${url.slice(0, hash)}#...`;
}

/**
 * Attachments, fetched and decrypted by the page.
 *
 * The counterpart of `state/uploads.ts` on the way in, and the same division:
 * the backend told us a URL, and everything after that -- the GET, the
 * XEP-0454 decryption, the cache and the policy about which of them to fetch
 * without being asked -- is a browser's own work.
 *
 * **What is cached is the ciphertext**, exactly as the server served it,
 * keyed by the `https://` URL. Decryption happens on every use and costs
 * nothing worth measuring. The alternative -- caching what was decrypted --
 * would leave OMEMO media in plaintext in the browser profile beside a store
 * that may be encrypted, which is the trade `file.tcl` refuses too ("never
 * decrypted to plaintext at rest"). The key and IV live only in the message
 * row, which is inside that store.
 *
 * Object URLs hold plaintext, and only in memory. `release` drops them.
 */
export class Attachments {
    #api: TackyApi;
    #onChange: (url: string, t: Transfer) => void;
    #state = new Map<string, Transfer>();
    #aborts = new Map<string, AbortController>();
    /** Full-size urls handed out by `full`, held only so they can be revoked. */
    #opened: string[] = [];
    #autofetch = AUTOFETCH_DEFAULT;
    #maxBytes = AUTOFETCH_MAX_DEFAULT;
    #isContact: (jid: string) => boolean = () => false;

    constructor(api: TackyApi, onChange: (url: string, t: Transfer) => void) {
        this.#api = api;
        this.#onChange = onChange;
    }

    /**
     * Read the policy from the backend, which is where both clients keep it.
     *
     * Failure is not fatal and not silent-by-accident: the defaults below are
     * taco's own, so a settings read that does not answer leaves the same
     * policy the backend would have applied.
     */
    async loadPolicy(): Promise<void> {
        const [mode, max] = await Promise.all([
            this.#api.settingGet(AUTOFETCH).catch(() => ''),
            this.#api.settingGet(AUTOFETCH_MAX).catch(() => ''),
        ]);
        this.applySetting(AUTOFETCH, mode);
        this.applySetting(AUTOFETCH_MAX, max);
    }

    /**
     * Follow a changed setting, from Preferences or from another frontend on
     * the same profile (`setting <Changed>`), so the next row drawn is
     * fetched under the policy the reader just chose. "" is a key never
     * written, which leaves the default in force (`AppSettings::applyValue`).
     */
    applySetting(key: string, value: string): void {
        if (key === AUTOFETCH) {
            this.#autofetch = value || AUTOFETCH_DEFAULT;
        } else if (key === AUTOFETCH_MAX) {
            const n = Number(value);
            // `0` is a real value here: no cap at all.
            this.#maxBytes = value !== '' && Number.isFinite(n) && n >= 0 ? n : AUTOFETCH_MAX_DEFAULT;
        }
    }

    /** How the `contacts` policy decides; the store knows the roster. */
    useContactTest(fn: (jid: string) => boolean): void {
        this.#isContact = fn;
    }

    get(url: string): Transfer | undefined {
        return this.#state.get(url);
    }

    /**
     * Make sure we have this attachment, or start getting it.
     *
     * `auto` is a fetch the client decided to make -- rendering an inline
     * image -- and is subject to the policy and the size cap. One the reader
     * asked for never is. Calling this repeatedly is free: a finished
     * attachment answers from memory and an in-flight one is joined.
     */
    want(url: string, opts: { auto?: boolean; from?: string; mime?: string } = {}): void {
        /*
         * Every exit below says so. Three of the four are silent by design --
         * a URL we do not follow, work already in hand, and a policy refusal
         * are all correct and none of them is visible, which is exactly what
         * "nothing happened and nobody said why" looks like from the outside.
         */
        if (!fetchable(url)) {
            trace('media', 'want: not a fetchable url', { url: loggable(url) });
            return;
        }
        const seen = this.#state.get(url);
        if (seen && (seen.state === 'active' || seen.state === 'done')) {
            trace('media', 'want: already in hand', { url: loggable(url), state: seen.state });
            return;
        }
        if (opts.auto && !this.#autofetchAllowed(opts.from ?? '')) {
            trace('media', 'want: autofetch refused', {
                url: loggable(url),
                from: opts.from ?? '',
                policy: this.#autofetch,
            });
            this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
            return;
        }
        trace('media', 'want: starting', { url: loggable(url), auto: opts.auto === true, mime: opts.mime ?? '' });
        this.#set(url, { state: 'active', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
        void this.#fetch(url, opts.auto === true, opts.mime ?? '');
    }

    /**
     * The **full-size** image behind an attachment, as an object URL.
     *
     * What `get(url).src` holds is a scaled copy, because that is what a row
     * should keep (see `protocol/thumbs.ts`). This is the other half of that
     * bargain: the original, re-derived on demand from bytes that are already
     * in the browser's cache, so opening a picture is a decode and not a
     * download. Never capped -- the reader saw the size and asked for it.
     *
     * The url lives until `release`, which is the next chat switch.
     */
    async full(url: string, mime = ''): Promise<string> {
        const secret = parseAesgcmUrl(url);
        const httpUrl = secret?.url ?? url;
        let bytes = await this.#cached(httpUrl);
        if (!bytes) {
            bytes = await httpGet(httpUrl, {});
            await this.#store(httpUrl, bytes);
        }
        const plain = secret ? await decryptMedia(bytes, secret) : bytes;
        const src = URL.createObjectURL(new Blob([plain], { type: safeBlobType(mime) }));
        this.#opened.push(src);
        return src;
    }

    /**
     * The plain bytes behind an attachment, for a reader that is not the
     * browser: a WebXDC app's zip (state/webxdc.ts). Cached like `full`,
     * decrypted when the url carries a key, never capped -- the reader asked.
     */
    async bytes(url: string): Promise<Uint8Array> {
        const secret = parseAesgcmUrl(url);
        const httpUrl = secret?.url ?? url;
        let bytes = await this.#cached(httpUrl);
        if (!bytes) {
            bytes = await httpGet(httpUrl, {});
            await this.#store(httpUrl, bytes);
        }
        const plain = secret ? await decryptMedia(bytes, secret) : bytes;
        return plain instanceof Uint8Array ? plain : new Uint8Array(plain);
    }

    /** Stop one in flight. It ends `idle`: nothing happened, and a tap restarts it. */
    cancel(url: string): void {
        this.#aborts.get(url)?.abort();
        this.#aborts.delete(url);
    }

    /**
     * Forget one attachment: stop it, drop the page's copy of the bytes from
     * the browser's cache, and let its row go back to "Tap to load". The web
     * `file uncache`, since here the page is where the files are kept.
     */
    async forget(url: string): Promise<void> {
        this.cancel(url);
        const t = this.#state.get(url);
        if (t?.src) URL.revokeObjectURL(t.src);
        this.#state.delete(url);
        const httpUrl = parseAesgcmUrl(url)?.url ?? url;
        if (typeof caches === 'undefined') return;
        try {
            await (await caches.open(CACHE)).delete(httpUrl);
        } catch {
            // No storage to delete from; nothing was kept.
        }
    }

    /**
     * Drop every object URL. Called when the open chat changes: the bytes stay
     * in the browser's cache, so coming back re-derives them without a
     * request, and a long session does not accumulate blobs for every picture
     * it has ever scrolled past.
     */
    release(): void {
        for (const c of this.#aborts.values()) c.abort();
        this.#aborts.clear();
        for (const t of this.#state.values()) {
            if (t.src) URL.revokeObjectURL(t.src);
        }
        for (const src of this.#opened.splice(0)) URL.revokeObjectURL(src);
        this.#state.clear();
    }

    // -- the fetch -----------------------------------------------------

    async #fetch(url: string, auto: boolean, mime: string): Promise<void> {
        const secret = parseAesgcmUrl(url);
        // An `aesgcm://` URL is fetched in its `https://` form, and cached
        // under that, so two messages quoting the same file share one copy.
        const httpUrl = secret?.url ?? url;
        const abort = new AbortController();
        this.#aborts.set(url, abort);
        try {
            let bytes = await this.#cached(httpUrl);
            trace('media', bytes ? 'fetch: cache hit' : 'fetch: cache miss', {
                url: httpUrl,
                encrypted: secret !== null,
                bytes: bytes?.byteLength,
            });
            if (!bytes) {
                bytes = await httpGet(httpUrl, {
                    signal: abort.signal,
                    // The same cap, told to a transport that can act on it
                    // before the first byte (the desktop shell does).
                    maxBytes: auto ? this.#maxBytes : 0,
                    onProgress: ({ loaded, total }) => {
                        /*
                         * The cap is checked against `total` (Content-Length)
                         * and against `loaded` -- the second catches a server
                         * that understated the first, which is the only way a
                         * cap that trusted the header could be walked past.
                         */
                        if (auto && this.#maxBytes > 0 && (total > this.#maxBytes || loaded > this.#maxBytes)) {
                            abort.abort();
                            return;
                        }
                        this.#set(url, { state: 'active', loaded, total, src: '', width: 0, height: 0, error: '' });
                    },
                });
                trace('media', 'fetch: got bytes', { url: httpUrl, bytes: bytes.byteLength });
                await this.#store(httpUrl, bytes);
            }
            const plain = secret ? await decryptMedia(bytes, secret) : bytes;
            if (secret) trace('media', 'fetch: decrypted', { url: httpUrl, bytes: plain.byteLength });
            const blob = new Blob([plain], { type: safeBlobType(mime) });
            /*
             * A row holds the scaled copy, not the picture. CSS scales after
             * the decode, so `max-width: 320px` on a twelve-megapixel image
             * costs the full bitmap -- fifty of those is a tab the browser
             * kills. The original is still one re-derivation away: its bytes
             * are in the cache, and nothing here needed a second request.
             */
            const thumb = mime.startsWith('image/') ? await thumbnail(blob) : null;
            this.#set(url, {
                state: 'done',
                loaded: plain.byteLength,
                total: plain.byteLength,
                src: thumb?.src ?? URL.createObjectURL(blob),
                width: thumb?.width ?? 0,
                height: thumb?.height ?? 0,
                error: '',
            });
            trace('media', 'fetch: done', { url: httpUrl });
        } catch (err) {
            // A cancel and a cap are the same neutral end as a policy refusal:
            // nothing is on disk, nothing failed, and a tap will start it.
            // The cap may have been applied by the transport itself (the
            // shell answers "too large" before the first byte), and that is
            // the same cap, so the same end.
            const aborted =
                (err instanceof Error && err.name === 'AbortError') ||
                (auto && err instanceof HttpError && err.message.startsWith('too large'));
            trace('media', aborted ? 'fetch: aborted' : 'fetch: failed', {
                url: httpUrl,
                error: aborted ? undefined : err,
            });
            this.#set(url, {
                state: aborted ? 'idle' : 'failed',
                loaded: 0,
                total: 0,
                src: '',
                width: 0,
                height: 0,
                error: aborted ? '' : message(err),
            });
        } finally {
            this.#aborts.delete(url);
        }
    }

    #autofetchAllowed(from: string): boolean {
        switch (this.#autofetch) {
            case 'never':
                return false;
            case 'contacts':
                /*
                 * A fetch is an outbound request to a host the *sender* chose,
                 * so under `everyone` a stranger's message reports our address
                 * the moment it arrives. A room JID is never a roster entry,
                 * so a MUC image waits for a tap under this default -- which
                 * is the same behaviour the desktop clients have.
                 */
                return from !== '' && this.#isContact(bare(from));
            default:
                return true;
        }
    }

    // -- the browser's cache, when it has one ---------------------------

    async #cached(url: string): Promise<ArrayBuffer | null> {
        if (typeof caches === 'undefined') return null;
        try {
            const hit = await (await caches.open(CACHE)).match(url);
            return hit ? await hit.arrayBuffer() : null;
        } catch {
            // A private window, or site data blocked. Fetching still works.
            return null;
        }
    }

    async #store(url: string, bytes: ArrayBuffer): Promise<void> {
        if (typeof caches === 'undefined') return;
        try {
            await (await caches.open(CACHE)).put(url, new Response(bytes));
        } catch {
            // Out of quota, or no storage at all. Not worth failing a transfer
            // that has already succeeded.
        }
    }

    #set(url: string, t: Transfer): void {
        const old = this.#state.get(url);
        if (old?.src && old.src !== t.src) URL.revokeObjectURL(old.src);
        this.#state.set(url, t);
        this.#onChange(url, t);
    }
}

function bare(jid: string): string {
    return jid.split('/')[0] ?? jid;
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
