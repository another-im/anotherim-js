import { t } from '../i18n/index.js';
import type { TackyApi } from '../protocol/api.js';
import { HttpError, HttpWaits, httpGet, type HttpOptions, type ResponseInfo } from '../protocol/http.js';
import { accountIsOff } from './reason.js';
import {
    decryptMedia,
    isAescbcUrl,
    isAesgcmUrl,
    MediaDecryptError,
    parseAesgcmUrl,
    TAG_BYTES,
    type MediaSecret,
} from '../protocol/media.js';
import type { Transfer } from '../protocol/model.js';
import { AUTOFETCH, AUTOFETCH_FOREIGN, AUTOFETCH_MAX, AUTOFETCH_METERED, AUTOFETCH_STICKERS, KEEP_DECRYPTED } from './preferences.js';
import { type Thumb, thumbnail, tooManyPixels, videoPoster } from '../protocol/thumbs.js';
import { report, trace } from '../trace.js';
import { errorText } from './observable.js';
import { writeFile, type TransportFiles } from '../protocol/transport.js';
import { batchSchedule, Coalesced, frameTimer, type Schedule, steadyTimer } from './batch.js';
import { orAfter } from './or-after.js';
import { MediaCache } from './media-cache.js';
import { markMedia } from './media-timing.js';

/**
 * An encrypted share that did not decrypt, from Open, Save or Share: its
 * message is the one a reader is shown (the row's Transfer.error says the
 * same), never the engine's bare "operation failed".
 */
export class UndecryptableAttachment extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UndecryptableAttachment';
    }
}

/** Bytes as `Attachments` got them: from the browser's cache, or from the network and how it answered. */
interface Got {
    bytes: ArrayBuffer;
    /** How the network answered: null for a copy out of the cache, or a transport that did not say. */
    response: ResponseInfo | null;
    /** Out of the browser's cache, not the network. */
    cached: boolean;
}

/** The defaults of the two settings taco keeps for automatic fetches (`state/preferences.ts`). */
const AUTOFETCH_DEFAULT = 'contacts';
const AUTOFETCH_MAX_DEFAULT = 5_242_880;
/** Stickers' own policy (`attachment_autofetch_stickers`): contacts' by default, as pictures. */
const STICKERS_DEFAULT = 'contacts';

/**
 * The two auto-download policies as the app has them: `never`, or
 * `contacts` for anything else -- unset, an older build's `everyone`,
 * libtacky's permissive `anyone` (which the app never offers), a typo.
 */
export function autofetchMode(value: string): 'contacts' | 'never' {
    return value === 'never' ? 'never' : 'contacts';
}
/** The most an automatic sticker fetch takes, as libtacky's `http download -sticker` caps it. */
export const STICKER_MAX = 512 * 1024;

/** A sticker fetch's own checks: whether it came by itself, and the hash its pack names ('' for none). */
interface StickerFetch {
    auto: boolean;
    hash: string;
}

/** What an automatic sticker fetch asks for beyond an ordinary one. */
interface WantOpts {
    auto?: boolean;
    draw?: boolean;
    from?: string;
    /**
     * In a room, the message's occupant id (Message.occupant_id): who the
     * occupant is, for the contacts test and the backend's gate, after they
     * left or changed nick.
     */
    occupantId?: string;
    mime?: string;
    path?: string;
    size?: number;
    /** A sticker's picture: judged by the stickers' own policy, https only, 512 KiB, an image. */
    sticker?: boolean;
    /** The picture's XEP-0300 hash as a pack names it (`sha-256:BASE64`), checked once it is here. */
    hash?: string;
    /**
     * An automatic fetch admitted for a sender on the user's "Always
     * download from" list (`trusted-senders.ts`), not by the contacts
     * policy: the page's size cap holds, and the backend is asked as for
     * a tap, its own gate knowing nothing of the list.
     */
    trusted?: boolean;
    /** With `auto`: not fetched whatever the policy says; bytes already here are drawn (`Message.untrusted_reason`). */
    held?: boolean;
}

/**
 * The image types a sticker fetched by itself may be, by their first
 * bytes (what libtacky's stickers module reads a picture by): PNG (APNG
 * too), GIF, JPEG and WebP. Anything else is not drawn.
 */
export function stickerImage(bytes: Uint8Array): boolean {
    const at = (i: number, ...b: number[]) => b.every((x, k) => bytes[i + k] === x);
    return (
        at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ||
        at(0, 0x47, 0x49, 0x46, 0x38) ||
        at(0, 0xff, 0xd8, 0xff) ||
        (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
    );
}

/** Suffixes that name a local network, never a public host (RFC 6761/6762/8375, ICANN's .internal, and common router defaults). */
const LOCAL_SUFFIXES = ['.local', '.localdomain', '.home.arpa', '.internal', '.lan', '.home', '.intranet', '.corp', '.private'];

/**
 * Whether a URL's host is one an automatic sticker fetch must not reach
 * by its name alone: `localhost`, a name of one label or under a
 * local-network suffix (`printer`, `nas.lan`, `router.home.arpa`), or an
 * address literal of this device or of a private, shared, link-local or
 * unique-local network.
 *
 * A name is judged where it resolves, by the backend (`http download
 * -sticker`), in the shells. The browser edition fetches from the tab and
 * has only this check: a public-looking name whose DNS answers with a
 * private address still reaches the user's network there (a GET of at most
 * 512 KiB, an image only, no cookies of that host's): no cheap check
 * closes that in a tab.
 */
export function localHost(url: string): boolean {
    let host: string;
    try {
        host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
        return true;
    }
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (!host.startsWith('[') && !host.includes('.')) return true;
    if (LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return true;
    const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])];
        return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
    }
    if (host.startsWith('[')) {
        const h = host.slice(1, -1);
        return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h) || h.startsWith('::ffff:') || h.startsWith('64:ff9b:');
    }
    return false;
}

/** Where the ciphertext lives between visits, when the browser allows one. */
export const CACHE = 'anotherim-attachments';
/**
 * Where the plaintext of an encrypted share lives when, and only when, the
 * reader turned `keep_attachments_decrypted` on. A cache of its own, so
 * turning it off is one `caches.delete` and nothing has to tell a
 * ciphertext entry from a plaintext one. What an earlier version left here
 * goes the same way when the policy is read with the switch off.
 */
export const PLAIN_CACHE = 'anotherim-attachments-plain';

/**
 * An account's own cache of the two kinds, so that Log out takes all that
 * was kept for it, and nothing of another's, by deleting one cache
 * (account-files.ts). The bare name is what versions before 0.11 kept every
 * account's files in: read still, written no more. Two accounts that drew
 * the same file each keep it.
 */
export function cacheOf(kind: string, acc: string): string {
    return acc ? `${kind}:${acc.toLowerCase()}` : kind;
}

/** Every cache of `kind` this origin has, the shared one of before with them. */
async function cachesOf(kind: string): Promise<string[]> {
    if (typeof caches.keys !== 'function') return [kind];
    return (await caches.keys()).filter((n) => n === kind || n.startsWith(`${kind}:`));
}

/**
 * `url` in the account's own cache, else in another's or the shared one of
 * before: taken over into its own then, so it stays when that one goes.
 */
async function findCached(kind: string, acc: string, url: string): Promise<Response | null> {
    const own = await caches.open(cacheOf(kind, acc));
    const hit = await own.match(url);
    if (hit) return hit;
    for (const name of await cachesOf(kind)) {
        if (name === cacheOf(kind, acc)) continue;
        const theirs = await caches.open(name);
        const other = await theirs.match(url);
        if (!other) continue;
        try {
            await own.put(url, other);
            return (await own.match(url)) ?? null;
        } catch {
            // No room for a copy of our own: read from theirs.
            return (await theirs.match(url)) ?? null;
        }
    }
    return null;
}

/** Drop everything the browser's caches keep of `acc`; whether it went. */
export async function forgetAccountCache(acc: string): Promise<boolean> {
    if (typeof caches === 'undefined') return true;
    try {
        for (const kind of [CACHE, PLAIN_CACHE]) await caches.delete(cacheOf(kind, acc));
        return true;
    } catch {
        return false;
    }
}

/** Drop the attachment caches of every account (none is left, Start over); whether they went. */
export async function forgetAllCaches(): Promise<boolean> {
    if (typeof caches === 'undefined') return true;
    try {
        for (const kind of [CACHE, PLAIN_CACHE]) for (const name of await cachesOf(kind)) await caches.delete(name);
        return true;
    } catch {
        return false;
    }
}

/** Drop `urls` (as messages quote them) from the shared cache of before 0.11, whose entries name no account; whether they went. */
export async function forgetShared(urls: Iterable<string>): Promise<boolean> {
    if (typeof caches === 'undefined') return true;
    try {
        for (const kind of [CACHE, PLAIN_CACHE]) {
            if (!(await cachesOf(kind)).includes(kind)) continue;
            const c = await caches.open(kind);
            for (const url of urls) if (fetchable(url)) await c.delete(parseAesgcmUrl(url)?.url ?? url);
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Who hears of every answer the two caches keep, by its URL: a guest's
 * session (state/guest.ts), whose room's files go with it.
 */
let cacheWatch: ((url: string) => void) | null = null;

export function watchCached(fn: ((url: string) => void) | null): void {
    cacheWatch = fn;
}

/** Tell the watcher a URL was kept (the caches' own put, below). */
export function noteCached(url: string): void {
    cacheWatch?.(url);
}

/** Drop these URLs from every cache (a guest's files at Leave, or at the next start). */
export async function forgetCached(urls: Iterable<string>): Promise<void> {
    if (typeof caches === 'undefined') return;
    try {
        const kept: Cache[] = [];
        for (const name of new Set([CACHE, PLAIN_CACHE, ...(await cachesOf(CACHE)), ...(await cachesOf(PLAIN_CACHE))])) kept.push(await caches.open(name));
        for (const url of urls) for (const c of kept) await c.delete(url);
    } catch {
        // No storage to delete from: nothing was kept.
    }
}

/** How long a row waits for the store's kept thumbnail before going on without it. */
const KEPT_WAIT_MS = 1500;
/** How long a fetch waits for the kept thumbnail's answer before it starts anyway (`#keptFirst`). */
const KEPT_HEAD_START_MS = 150;

/** The media cache's key for what a row draws of `url` (its scaled copy, poster or clip). */
function rowKey(url: string): string {
    return `row ${url}`;
}

/** The media cache's key for the original behind `url`, as the viewer opens it (`full`). */
function fullKey(url: string, type = ''): string {
    return `full ${type} ${url}`;
}

/** Only these are fetched, as `is_remote_attachment_url` has it. */
function fetchable(url: string): boolean {
    return /^(https?|aesgcm):\/\//i.test(url);
}

/** A picture the page holds whole as a `data:` URI, as a link preview's (views/rows/link-card.ts `safeImage`). */
const INLINE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const INLINE_MAX = 64 * 1024;

/** The bytes of such a URI, decoded here, or null for any other url: nothing is fetched for one. */
export function inlineImageBytes(url: string): ArrayBuffer | null {
    if (url.length > INLINE_MAX) return null;
    const m = INLINE_IMAGE.exec(url);
    if (!m) return null;
    try {
        const bin = atob(m[1]!);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
    } catch {
        return null;
    }
}

/**
 * The address of a file of ours with no url (yet): a tray tile's
 * (`local:tray:<id>`), a pending upload's (`local:up:<id>`), a file sent by
 * path before its url lands (`local:path:<path>`). Only what the page lent
 * (`Attachments.lend`) reads anything: a message quoting such an address
 * itself is never followed.
 */
export function localUrl(kind: 'tray' | 'up' | 'path', id: string): string {
    return `local:${kind}:${kind === 'path' ? encodeURIComponent(id) : id}`;
}

export function isLocalUrl(url: string): boolean {
    return url.startsWith('local:');
}

/**
 * Where a file of ours is read before its url lands: sent by path (not a
 * direct one), its path's address (`localUrl`); '' for any other.
 */
export function ownLocalUrl(m: { is_outgoing?: boolean } | null | undefined, a: { url: string; path?: string; p2p?: boolean | number }): string {
    if (a.url || !m?.is_outgoing || !a.path || a.p2p === true || a.p2p === 1) return '';
    return localUrl('path', a.path);
}

/**
 * A file that came straight from the contact's device (JINGLE-FT.md §1):
 * `p2p:<sha-256>/<name>`. Nothing to GET -- the bytes are in the backend's
 * store, read through `file read`, and already decrypted there when they
 * were sealed.
 */
export function isDirectUrl(url: string): boolean {
    return /^p2p:/i.test(url);
}

/**
 * A Telegram secret chat's file (libtacky's mtproto.tcl): `mtproto:<id>/<chat
 * tag>/<name>`, or an older backend's `mtproto:<id>/<name>`. Nothing
 * to GET: the ciphertext stays on Telegram until the reader asks for it,
 * when the backend fetches it through the gateway (`file download`, never
 * automatically) and keeps it sealed at rest; the bytes are then read
 * through `file read`, decrypted there.
 */
export function isMtprotoUrl(url: string): boolean {
    return /^mtproto:/i.test(url);
}

/**
 * A Matrix file (libtacky's matrix.tcl, matrix-e2e-0.md "Media"):
 * `mxc://server/id`, an encrypted one with its iv, key and SHA-256 in the
 * fragment. Nothing to GET either: `file download` has the gateway say
 * where its copy is, checks the ciphertext's hash and decrypts it into the
 * attachments store, and `file read` gives the bytes, as for an `mtproto:`
 * file -- and, like one, fetched only on the reader's tap.
 */
export function isMatrixUrl(url: string): boolean {
    return /^mxc:\/\//i.test(url) || isMegolmUrl(url);
}

/**
 * megolm/0's encrypted file with no gateway (megolm-0 §6):
 * `megolm+https://…#<iv, key, hash>`, the ciphertext on the sender's upload
 * service and its key in the fragment, which is never shown. The backend
 * fetches and opens it as it does an `mxc://` one (`file download`, then
 * `file read`), only on the reader's tap.
 */
export function isMegolmUrl(url: string): boolean {
    return /^megolm\+https:\/\//i.test(url);
}

/**
 * A file the backend fetches and opens itself: through its gateway
 * (`mtproto:`, `mxc://`), or a XEP-0448 aes-256-cbc share (`aescbc://`,
 * which the backend decrypts and hash-checks): `file download`, then
 * `file read`, and only on the reader's tap.
 */
export function isGatewayFileUrl(url: string): boolean {
    return isMtprotoUrl(url) || isMatrixUrl(url) || isAescbcUrl(url);
}

/**
 * The file name an `mtproto:` url ends in, either shape: the chat tag is
 * the first 16 hex digits of the chat JID's SHA-1. '' for any other url.
 */
export function mtprotoFileName(url: string): string {
    if (!isMtprotoUrl(url)) return '';
    const parts = url.slice('mtproto:'.length).split('/');
    if (parts.length < 2) return '';
    const rest = parts.length > 2 && /^[0-9a-f]{16}$/i.test(parts[1]!) ? parts.slice(2) : parts.slice(1);
    return rest.join('/');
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
 * A url as a trace may show it: an `aesgcm://`, `aescbc://`, `mxc://` or
 * `megolm+https://` fragment is the file's key, and the trace goes to a log the reader may
 * hand to someone.
 */
export function loggable(url: string): string {
    if (!isAesgcmUrl(url) && !isAescbcUrl(url) && !isMatrixUrl(url)) return url;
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
 * keyed by the `https://` URL, in a cache of the account's own
 * (`cacheOf`). Decryption happens on every use and costs
 * nothing worth measuring. The alternative -- caching what was decrypted --
 * would leave OMEMO media in plaintext in the browser profile beside a store
 * that may be encrypted, which is the trade `file.tcl` refuses too ("never
 * decrypted to plaintext at rest"). The key and IV live only in the message
 * row, which is inside that store. The one exception is the reader's own
 * choice (`keep_attachments_decrypted` set to `1`, MEDIA.md §0.2): then the
 * plaintext is kept too, in a cache of its own, and read first.
 *
 * Object URLs hold plaintext, and only in memory. What a row or the viewer
 * drew is kept in the media cache (`state/media-cache.ts`): a chat opened
 * again draws from there at once, with no read, decryption or decode, and
 * an object URL is revoked only when its entry is evicted (least recently
 * used first, over the quota), never while it is shown.
 */
export class Attachments {
    #api: TackyApi;
    #onChange: (url: string, t: Transfer) => void;
    #state = new Map<string, Transfer>();
    #aborts = new Map<string, AbortController>();
    /** What the message said each file's size is (`noteSize`). */
    #sizes = new Map<string, number>();
    /** Files `held` is asking the cache about, so a row drawn twice asks once. */
    #holding = new Set<string>();
    /** Full-size urls handed out by `full`, held until `revoke` or `release` lets them go. */
    #opened: string[] = [];
    /** What was drawn, in memory, by url and variant (`rowKey`, `fullKey`). */
    #cache = new MediaCache();
    #autofetch = AUTOFETCH_DEFAULT;
    #maxBytes = AUTOFETCH_MAX_DEFAULT;
    #foreign = false;
    /** "Auto-download on mobile data" (`attachment_autofetch_metered`), off by default. */
    #onMetered = false;
    /** Whether the connection is metered now (`state/metered.ts`); never, until the store says how to tell. */
    #metered: () => boolean = () => false;
    #stickers = STICKERS_DEFAULT;
    /**
     * The stickers already here by their hash (`sha-256:BASE64`): a picture
     * two packs, or a pack and a message, name under different URLs is
     * fetched once and drawn from the first.
     */
    #byHash = new Map<string, string>();
    #keepDecrypted = false;
    #ownDomain: () => string = () => '';
    #isContact: (jid: string, occupantId: string) => boolean | Promise<boolean> = () => false;
    #isTrusted: (jid: string, occupantId: string) => boolean | Promise<boolean> = () => false;
    /** Automatic fetches waiting on an asynchronous contact test. */
    #judging = new Set<string>();
    /** Whose page this is, for `file read`; the store knows. */
    #account: () => string = () => '';
    /**
     * Our own files whose plain bytes this page still holds, by the url the
     * message quotes: what the page itself just uploaded (`adopt`). Memory
     * only, like the object URLs, and gone with them on `release`.
     */
    #local = new Map<string, Blob>();
    /**
     * Where the backend has our own file on its disk, by the url the message
     * quotes: a file sent by path (`Transport.hostUploads`) stays there for
     * as long as the row names it, and `file read -path` hands its bytes
     * over without anyone downloading our own upload again. Only a fact
     * about where bytes are, so it outlives `release`.
     */
    #paths = new Map<string, string>();
    /**
     * Files of ours not sent yet or still going up, lent by the page under a
     * `local:` address (`localUrl`): a tray tile's, a pending upload's. The
     * viewer, Open, Save… and the row's players read them as they read any
     * attachment. Not memory a chat switch frees: the tray outlives one.
     * Given back with `unlend`.
     */
    #lent = new Map<string, Blob>();
    /*
     * The thumbnails drawn for images live in `#cache` (memory, across
     * chats) and each is kept in the account's store too (`file
     * set_thumbnail`), so the next run has them from the first frame. Not
     * in the browser's cache: a scaled private photograph is still the
     * photograph, and the store is where the client keeps what it must
     * keep, encrypted at rest when the store is.
     */
    /** Urls the store had no thumbnail for, asked once per chat visit. */
    #notKept = new Set<string>();
    /**
     * `loadPolicy`'s reads and `applySetting`'s writes each take the next
     * number; the last write of each key keeps its number, so a read that
     * went out before it does not put back what it replaced.
     */
    #gen = 0;
    #followed = new Map<string, number>();
    /**
     * The host's files where the backend keeps a card's file on its own
     * disk and hands it out by path (`useBackendFiles`: the desktop and
     * Android shells); null where the page holds every file (a browser).
     */
    #files: Pick<TransportFiles, 'put' | 'keep' | 'write' | 'scratch'> | null = null;
    /** The urls drawn as a card (`held`): a file, never drawn or played in the page. */
    #cards = new Set<string>();
    /**
     * Card files the backend holds on its disk, which the page never read
     * (`#fetchToDisk`): a fact about where the bytes are, so it outlives
     * `release` as `#paths` does.
     */
    #onDisk = new Set<string>();
    /** The backend downloads of cards in flight, for `cancel`. */
    #toDisk = new Set<string>();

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
        const gen = ++this.#gen;
        // One request for the six (`setting get_many`).
        const read = await this.#api
            .settingGetMany([AUTOFETCH, AUTOFETCH_MAX, AUTOFETCH_FOREIGN, KEEP_DECRYPTED, AUTOFETCH_STICKERS, AUTOFETCH_METERED])
            .catch((): Record<string, string> => ({}));
        const stored = read[AUTOFETCH] ?? '';
        const max = read[AUTOFETCH_MAX] ?? '';
        const foreign = read[AUTOFETCH_FOREIGN] ?? '';
        const keep = read[KEEP_DECRYPTED] ?? '';
        const stickers = read[AUTOFETCH_STICKERS] ?? '';
        const metered = read[AUTOFETCH_METERED] ?? '';
        /*
         * "Auto-download from contacts" is one switch: a contact's files
         * from any server, or nothing; strangers' never. Stickers the same.
         * A store that says anything else
         * than `contacts` or `never` for either -- an older build's
         * `everyone`, libtacky's permissive `anyone` -- is written back as
         * `contacts` here, at start, so nothing permissive stays stored;
         * and the foreign-host setting follows the switch, libtacky's gate
         * included.
         */
        let mode = stored;
        // A key followed since the reads went out (Preferences' write, a
        // `<Changed>`) keeps what it was told: these answers are older.
        const fresh = (key: string) => (this.#followed.get(key) ?? 0) < gen;
        if (!fresh(AUTOFETCH)) mode = this.#autofetch;
        else if (mode !== '' && mode !== autofetchMode(mode)) {
            mode = 'contacts';
            this.#api.settingSet(AUTOFETCH, mode);
        }
        if (fresh(AUTOFETCH_STICKERS) && stickers !== '' && stickers !== autofetchMode(stickers)) {
            this.#api.settingSet(AUTOFETCH_STICKERS, 'contacts');
        }
        const follows = mode === 'never' ? '0' : '1';
        if (fresh(AUTOFETCH_FOREIGN)) {
            if (foreign !== follows) this.#api.settingSet(AUTOFETCH_FOREIGN, follows);
            this.#apply(AUTOFETCH_FOREIGN, follows);
        }
        if (fresh(AUTOFETCH)) this.#apply(AUTOFETCH, mode);
        if (fresh(AUTOFETCH_STICKERS)) this.#apply(AUTOFETCH_STICKERS, stickers);
        if (fresh(AUTOFETCH_MAX)) this.#apply(AUTOFETCH_MAX, max);
        if (fresh(KEEP_DECRYPTED)) this.#apply(KEEP_DECRYPTED, keep);
        if (fresh(AUTOFETCH_METERED)) this.#apply(AUTOFETCH_METERED, metered);
        // Off: a plaintext cache left by an earlier spell (or version) goes.
        if (!this.#keepDecrypted) await this.#dropPlain();
    }

    /**
     * Follow a changed setting, from Preferences or from another frontend on
     * the same profile (`setting <Changed>`), so the next row drawn is
     * fetched under the policy the reader just chose. "" is a key never
     * written, which leaves the default in force (`AppSettings::applyValue`).
     */
    applySetting(key: string, value: string): void {
        this.#followed.set(key, ++this.#gen);
        this.#apply(key, value);
    }

    #apply(key: string, value: string): void {
        if (key === AUTOFETCH) {
            this.#autofetch = value ? autofetchMode(value) : AUTOFETCH_DEFAULT;
        } else if (key === AUTOFETCH_MAX) {
            const n = Number(value);
            // `0` is a real value here: no cap at all.
            this.#maxBytes = value !== '' && Number.isFinite(n) && n >= 0 ? n : AUTOFETCH_MAX_DEFAULT;
        } else if (key === AUTOFETCH_FOREIGN) {
            this.#foreign = value === '1';
        } else if (key === AUTOFETCH_METERED) {
            this.#onMetered = value === '1';
        } else if (key === AUTOFETCH_STICKERS) {
            this.#stickers = value ? autofetchMode(value) : STICKERS_DEFAULT;
        } else if (key === KEEP_DECRYPTED) {
            const on = value === '1';
            if (!on && this.#keepDecrypted) void this.#dropPlain();
            this.#keepDecrypted = on;
        }
    }

    /** Whether the plaintext of an encrypted share is kept too (`keep_attachments_decrypted`). */
    get keepDecrypted(): boolean {
        return this.#keepDecrypted;
    }

    /** The account's domain, for the own-server rule; the store knows whose page this is. */
    useOwnDomain(fn: () => string): void {
        this.#ownDomain = fn;
    }

    /**
     * How the `contacts` policy decides; the store knows the roster. Given
     * the sender as stored -- a bare JID, or `room/nick` in a group chat
     * with the message's occupant id, where the answer needs the backend's
     * word on who the occupant is and so may come later.
     */
    useContactTest(fn: (jid: string, occupantId: string) => boolean | Promise<boolean>): void {
        this.#isContact = fn;
    }

    /**
     * How the "Always download from" list decides (`trusted-senders.ts`):
     * the sender as `useContactTest` is given it.
     */
    useTrustTest(fn: (jid: string, occupantId: string) => boolean | Promise<boolean>): void {
        this.#isTrusted = fn;
    }

    /** How to tell a metered connection (the Android shell's `metered`); none elsewhere. */
    useMetered(fn: () => boolean): void {
        this.#metered = fn;
    }

    /** The account a `p2p:` file is read under (`file read` is per account). */
    useAccount(fn: () => string): void {
        this.#account = fn;
    }

    /**
     * Keep a card's file on the backend's disk, never in the page: a card's
     * Download is the backend's `file download`, and Save and Open write the
     * file out by path (`toFile`): a file of hundreds of MB fetched into
     * the page and handed back to the shell can take the window down.
     * `files` is the host's (the
     * shells'); null keeps every file in the page, as a browser must.
     */
    useBackendFiles(files: Pick<TransportFiles, 'put' | 'keep' | 'write' | 'scratch'> | null): void {
        this.#files = files;
    }

    get(url: string): Transfer | undefined {
        return this.#state.get(url);
    }

    /**
     * Where the backend keeps our own file behind `url` (`file read -path`),
     * without fetching anything: a video or a file of ours is not drawn in
     * place, but the viewer, Open and "Save…" read it from there rather than
     * asking the url -- a `p2p:` url the sender's own store may not hold.
     */
    notePath(url: string, path: string): void {
        if (url && path) this.#paths.set(url, path);
    }

    /**
     * A file of ours with no url yet, at `local`'s address (`localUrl`): its
     * bytes, or where the backend has it (`path`). Read like any attachment
     * from then on; a card's (`card`) is here at once, as a fetched one is.
     */
    lend(local: string, src: { plain?: Blob; path?: string }, card = false): void {
        if (!isLocalUrl(local)) return;
        if (src.plain) this.#lent.set(local, src.plain);
        if (src.path) this.#paths.set(local, src.path);
        if (card) this.here(local, src.plain?.size ?? 0, src.plain ? '' : (src.path ?? ''));
    }

    /** A lent file given back (sent, removed from the tray): its address reads nothing any more. */
    unlend(local: string): void {
        if (!this.#lent.delete(local) && !this.#paths.delete(local)) return;
        const t = this.#state.get(local);
        if (t) {
            this.#letSrcGo(t.src);
            this.#letPosterGo(t.poster ?? '');
            this.#state.delete(local);
        }
    }

    /** Whether `url` is a lent file of ours (`lend`): read, never fetched. */
    #isLent(url: string): boolean {
        return isLocalUrl(url) && (this.#lent.has(url) || this.#paths.has(url));
    }

    /**
     * A card's file of ours, on this device (lent, or at `path` while the
     * backend says it is still there): `done`, as a fetched one is, so the
     * card offers Open or Save… and not a Download of our own file. One
     * whose copy is gone stays as it was: fetched from its url like any.
     */
    here(url: string, size = 0, path = ''): void {
        if (!url || this.#state.has(url)) return;
        const done = () => {
            if (this.#state.has(url)) return;
            this.#set(url, { state: 'done', loaded: size, total: size, src: '', width: 0, height: 0, error: '' });
        };
        if (!path) {
            done();
            return;
        }
        const acc = this.#account();
        if (!acc) return;
        void this.#api
            .fileOnDisk(acc, path)
            .catch(() => false)
            .then((yes) => {
                if (yes) done();
            });
    }

    /**
     * The size the message gave for a file (SIMS `<size>`, the row's
     * `size`), when it gave one: only to say, when an encrypted share does
     * not decrypt, whether what arrived was the length it should have been
     * (that plus the tag). Nothing is refused on it -- a sender may count
     * differently, and the tag is the check that decides.
     */
    noteSize(url: string, size: number | undefined): void {
        if (typeof size === 'number' && Number.isFinite(size) && size > 0) this.#sizes.set(url, size);
    }

    /**
     * A file drawn as a card -- not a picture, a clip, a sound or a circle,
     * which `want` draws -- and never fetched by itself: shown as here
     * ("Save", Open on its menu) when its bytes are in the cache already,
     * from a Download in an earlier visit to the chat or an earlier run.
     * Nothing is read: Open and Save read the cache when asked (`full`,
     * `bytes`). Without it the card offered Download again after every
     * restart (interop batch 1, Kaidan's files) and every chat switch.
     */
    held(url: string, size?: number): void {
        this.noteSize(url, size);
        if (url) this.#cards.add(url);
        if (this.#state.has(url) || this.#holding.has(url)) return;
        // Where the backend keeps a card's file, it is here when the backend
        // says so (`file describe`), whatever kind of url names it.
        if (this.#files && (fetchable(url) || isDirectUrl(url) || isGatewayFileUrl(url))) {
            this.#holding.add(url);
            void (async () => this.#onDisk.has(url) || (await this.#isCached(url)) || (await this.#backendHolds(url)))()
                .then((yes) => {
                    if (!yes || this.#state.has(url)) return;
                    trace('media', 'held: the file is here', { url: loggable(url) });
                    const n = this.#sizes.get(url) ?? 0;
                    this.#set(url, { state: 'done', loaded: n, total: n, src: '', width: 0, height: 0, error: '' });
                })
                .finally(() => this.#holding.delete(url));
            return;
        }
        if (!fetchable(url)) return;
        this.#holding.add(url);
        void this.#isCached(url)
            .then((yes) => {
                if (!yes || this.#state.has(url)) return;
                trace('media', 'held: the bytes are in the cache', { url: loggable(url) });
                const n = this.#sizes.get(url) ?? 0;
                this.#set(url, { state: 'done', loaded: n, total: n, src: '', width: 0, height: 0, error: '' });
            })
            .finally(() => this.#holding.delete(url));
    }

    /**
     * Make sure we have this attachment, or start getting it.
     *
     * `auto` is a fetch the client decided to make -- rendering an inline
     * image -- and is subject to the policy and the size cap. One the reader
     * asked for never is. Calling this repeatedly is free: a finished
     * attachment answers from memory and an in-flight one is joined.
     *
     * `draw` is a row drawing what it holds, our own picture included,
     * which is not under the policy (`auto` is false for it) but is drawn
     * from its kept thumbnail all the same: reading and decoding the
     * original again on every open tears down a picture already on screen
     * (it blinks). `auto` implies it.
     */
    want(url: string, opts: WantOpts = {}): void {
        this.noteSize(url, opts.size);
        /*
         * Every exit below says so. Three of the four are silent by design --
         * a URL we do not follow, work already in hand, and a policy refusal
         * are all correct and none of them is visible, which is exactly what
         * "nothing happened and nobody said why" looks like from the outside.
         */
        const direct = isDirectUrl(url);
        const secret = isGatewayFileUrl(url);
        // A direct file of our own keeps its path too: the backend rewrites
        // the url to `p2p:` once the contact's device has it, and the sender
        // reads the file where it was sent from.
        if (opts.path) this.#paths.set(url, opts.path);
        if (!direct && !secret && !fetchable(url) && !this.#isLent(url)) {
            trace('media', 'want: not a fetchable url', { url: loggable(url) });
            return;
        }
        markMedia(url, 'want');
        const seen = this.#state.get(url);
        if (seen && (seen.state === 'active' || seen.state === 'done')) {
            trace('media', 'want: already in hand', { url: loggable(url), state: seen.state });
            // The reader asked for one still waiting its turn: it goes next.
            if (seen.state === 'active' && !opts.auto && !opts.draw) this.inView(url);
            return;
        }
        // A fetch that failed waits for the reader's Retry: a row drawn
        // again (the chat opened again) neither fetches it once more by
        // itself nor forgets that it failed.
        if (seen?.state === 'failed' && opts.auto) {
            trace('media', 'want: failed, waiting for a retry', { url: loggable(url) });
            return;
        }
        // Drawn before (this chat, an earlier visit, another chat quoting the
        // same file): from memory, with no request, read or decode, whatever
        // the policy would say -- the bytes are here already.
        if (this.#drawCached(url)) return;
        // (A thumbnail kept in the store from an earlier run is asked for
        // where the fetch or the refusal would otherwise begin, `#fetch`
        // and `#refuse`.)
        // A card's file the reader asked for, where the backend keeps it:
        // fetched to the backend's disk, never into the page.
        if (!opts.auto && !opts.draw && !opts.sticker && this.#keptByBackend(url, opts.mime ?? '')) {
            this.#fetchToDisk(url);
            return;
        }
        // A Telegram secret chat's file, or a Matrix one, is never fetched by
        // itself: drawn when this device already holds it, else it waits for a tap.
        // An `aescbc://` share (Kaidan's) is a file like any other: judged
        // below as one, then the backend's own automatic
        // download judges it again (`#fetchMtproto` with `auto`).
        if (opts.auto && secret && !isAescbcUrl(url)) {
            this.#heldOrIdle(url, opts);
            return;
        }
        // A sticker already here under another URL (the same hash): drawn
        // from that one, nothing asked of anybody.
        if (opts.sticker && opts.hash && this.#sameSticker(url, opts.hash)) return;
        // A direct file is already on this device: reading it asks nobody
        // for anything, so the policy about outbound requests does not apply.
        if (opts.auto && !direct) {
            if (opts.held) {
                this.#refuse(url, opts);
                return;
            }
            const ok = opts.sticker
                ? this.#stickerAllowed(url, opts.from ?? '', opts.occupantId ?? '')
                : this.#autofetchAllowed(url, opts.from ?? '', opts.occupantId ?? '');
            if (ok instanceof Promise) {
                if (this.#judging.has(url)) return;
                this.#judging.add(url);
                void ok
                    .catch(() => false as const)
                    .then((yes) => {
                        this.#judging.delete(url);
                        const now = this.#state.get(url);
                        if (now && now.state !== 'idle') return;
                        if (yes) this.#start(url, yes === 'trusted' ? { ...opts, trusted: true } : opts);
                        else this.#refuse(url, opts);
                    });
                return;
            }
            if (!ok) {
                this.#refuse(url, opts);
                return;
            }
            if (ok === 'trusted') opts = { ...opts, trusted: true };
        }
        this.#start(url, opts);
    }

    #refuse(url: string, opts: WantOpts): void {
        trace('media', 'want: autofetch refused', {
            url: loggable(url),
            from: opts.from ?? '',
            policy: opts.sticker ? `stickers ${this.#stickers}` : this.#autofetch,
            foreign: this.#foreign,
            metered: !opts.sticker && !this.#onMetered && this.#metered(),
        });
        // A file the backend opens (`aescbc://`) is drawn when it holds it already.
        if (isGatewayFileUrl(url)) {
            this.#heldOrIdle(url, opts);
            return;
        }
        this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
        // The policy is about requests, and bytes already in the cache (the
        // reader loaded it by hand before, in another visit to this chat)
        // need none: they are drawn as if the reader had tapped again.
        void (async () => {
            if (opts.mime?.startsWith('image/') && (await this.#askKept(url))) return;
            if (!(await this.#isCached(url)) || this.#state.get(url)?.state !== 'idle') return;
            trace('media', 'want: refused, but the bytes are in the cache', { url: loggable(url) });
            this.#start(url, { ...opts, auto: false });
        })();
    }

    /** Draw `url` from the sticker already here under `hash`, when there is one; true when it was. */
    #sameSticker(url: string, hash: string): boolean {
        const other = this.#byHash.get(hash);
        if (!other || other === url) return false;
        const t = this.#state.get(other);
        if (t?.state === 'done' && t.src) {
            trace('media', 'want: the same sticker is here already', { url: loggable(url) });
            this.#set(url, { ...t });
            return true;
        }
        // Drawn in an earlier visit: the media cache still has it.
        const e = this.#cache.get(rowKey(other));
        if (!e) return false;
        trace('media', 'want: the same sticker is in the media cache', { url: loggable(url) });
        this.#set(url, { state: 'done', loaded: e.size, total: e.size, src: e.src, width: e.width, height: e.height, poster: e.poster, error: '' });
        return true;
    }

    /**
     * A Telegram secret chat's file a row draws by itself: `idle` ("Tap to
     * load"), then drawn from its kept thumbnail or, when the backend holds
     * the file already (opened before), from `file read` -- which asks
     * nobody for anything. A file not on this device stays `idle`: only a
     * tap has the gateway asked for it (`#fetchMtproto`).
     */
    #heldOrIdle(url: string, opts: { mime?: string }): void {
        trace('media', 'want: a secret chat file, never fetched by itself', { url: loggable(url) });
        this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
        void (async () => {
            if (opts.mime?.startsWith('image/') && (await this.#askKept(url))) return;
            let bytes: Uint8Array;
            try {
                bytes = await this.#api.fileRead(this.#account(), url);
            } catch {
                return; // Not on this device yet.
            }
            if (this.#state.get(url)?.state !== 'idle') return;
            await this.#finish(url, new Blob([bytes as BlobPart], { type: safeBlobType(opts.mime ?? '') }), opts.mime ?? '').catch(() => undefined);
        })();
    }

    /** Whether the bytes behind `url` are in the browser's cache, either one. */
    async #isCached(url: string): Promise<boolean> {
        if (typeof caches === 'undefined') return false;
        const httpUrl = parseAesgcmUrl(url)?.url ?? url;
        await this.#written(httpUrl, CACHE);
        if (this.#keepDecrypted) await this.#written(httpUrl, PLAIN_CACHE);
        try {
            const acc = this.#account();
            if (await findCached(CACHE, acc, httpUrl)) return true;
            return this.#keepDecrypted && !!(await findCached(PLAIN_CACHE, acc, httpUrl));
        } catch {
            return false;
        }
    }

    // -- kept thumbnails -----------------------------------------------

    /** Draw `url` from what the media cache holds of it; whether it held anything. */
    #drawCached(url: string): boolean {
        const e = this.#cache.get(rowKey(url));
        if (!e) return false;
        trace('media', 'want: drawn from the media cache', { url: loggable(url) });
        markMedia(url, 'done', { via: 'memory' });
        this.#set(url, {
            state: 'done',
            loaded: e.size,
            total: e.size,
            src: e.src,
            width: e.width,
            height: e.height,
            poster: e.poster,
            error: '',
        });
        return true;
    }

    /** What the media cache holds now: entries, bytes, quota and evictions so far. */
    cacheStats(): { entries: number; bytes: number; quota: number; evictions: number } {
        return { entries: this.#cache.size, bytes: this.#cache.bytes, quota: this.#cache.quota, evictions: this.#cache.evictions };
    }

    /** The media cache's quota in bytes (`state/media-cache.ts` picks a phone's or a desktop's by default). */
    useMediaQuota(bytes: number): void {
        if (Number.isFinite(bytes) && bytes >= 0) this.#cache.setQuota(bytes);
    }

    /** A row (or the viewer) stops showing `src`: an entry of the cache is unpinned, anything else revoked. */
    #letSrcGo(src: string): void {
        if (!src) return;
        if (this.#cache.owns(src)) this.#cache.unpin(src);
        else URL.revokeObjectURL(src);
    }

    /** The same for a poster: one of the cache's goes with its entry (pinned through its src). */
    #letPosterGo(poster: string): void {
        if (poster && !this.#cache.owns(poster)) URL.revokeObjectURL(poster);
    }

    /**
     * Ask the store for a kept thumbnail of `url`, and draw it; whether
     * there was one. Asked once per url per chat visit (`#notKept`).
     */
    async #askKept(url: string): Promise<boolean> {
        if (this.#notKept.has(url) || !this.#account() || isLocalUrl(url)) return false;
        let got: Awaited<ReturnType<TackyApi['fileThumbnail']>> = null;
        try {
            // A store that does not answer in time is a store without one:
            // the row goes on as before rather than waiting on it.
            markMedia(url, 'kept-ask');
            got = await orAfter(this.#api.fileThumbnail(this.#account(), url), KEPT_WAIT_MS, null);
            markMedia(url, 'kept-answer');
        } catch (err) {
            trace('media', 'want: no kept thumbnail (the store did not answer)', { url: loggable(url), error: err });
            return false;
        }
        if (!got || !got.mime.startsWith('image/')) {
            this.#notKept.add(url);
            return false;
        }
        const now = this.#state.get(url)?.state;
        if (now === 'done' || now === 'failed') return true;
        this.#cache.put(rowKey(url), { blob: new Blob([got.bytes], { type: got.mime }), width: got.width, height: got.height, size: this.#sizes.get(url) ?? 0 });
        markMedia(url, 'done', { via: 'kept' });
        // Drawn unless something else has drawn it meanwhile or failed it.
        return this.#drawCached(url);
    }

    /**
     * The kept thumbnail asked for before the fetch starts, but waited for
     * only `KEPT_HEAD_START_MS`: the store is in the backend, which may be
     * busy opening the chat or catching up, and a picture never drawn has
     * no thumbnail kept. One that answers later still draws the row, and
     * the fetch, no longer needed, stops. True when it was drawn in time.
     */
    async #keptFirst(url: string, abort: AbortController): Promise<boolean> {
        const kept = this.#askKept(url);
        const first = await orAfter(kept, KEPT_HEAD_START_MS, null);
        if (first !== null) return first;
        void kept.then((drawn) => {
            if (drawn) abort.abort();
        });
        return false;
    }

    /** A thumbnail just drawn from the original: kept in the account's store (the cache has it already). */
    #keepThumb(acc: string, url: string, thumb: Thumb): void {
        // A lent file's address is the page's alone: nothing to keep under it.
        if (thumb.original || !(thumb.blob instanceof Blob) || isLocalUrl(url)) return;
        this.#notKept.delete(url);
        if (!acc) return;
        void thumb.blob
            .arrayBuffer()
            .then((buf) =>
                this.#api.fileKeepThumbnail(acc, url, new Uint8Array(buf), thumb.blob.type || 'image/png', thumb.width, thumb.height),
            )
            .catch((err: unknown) => trace('media', 'keep thumbnail: failed', { url: loggable(url), error: err }));
    }

    #start(url: string, opts: WantOpts): void {
        trace('media', 'want: starting', { url: loggable(url), auto: opts.auto === true, mime: opts.mime ?? '', sticker: opts.sticker === true });
        this.#set(url, { state: 'active', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
        const sticker = opts.sticker ? { auto: opts.auto === true, hash: opts.hash ?? '' } : null;
        const run = () =>
            this.#fetch(
                url,
                opts.auto === true,
                opts.mime ?? '',
                opts.from ?? '',
                opts.auto === true || opts.draw === true,
                sticker,
                opts.occupantId ?? '',
                opts.trusted === true,
            );
        // What the reader asked for starts at once; what a row draws by
        // itself waits its turn (`#pump`).
        if (!opts.auto && !opts.draw) {
            void run();
            return;
        }
        this.#queued.set(url, { run, seq: ++this.#seq });
        this.#pumpSoon();
    }

    // -- the order automatic fetches run in -----------------------------

    /**
     * What a row draws by itself, waiting for a turn: by url, with the
     * order it was asked in. At most `FETCHES_AT_ONCE` run at once, the
     * pictures on screen first (`inView`), then the newest asked: a chat
     * opens at its newest rows, and a page of history is asked oldest
     * first. Without an order, the twenty pictures of a chat's page all
     * started together, the three on screen sharing the link, the
     * backend and the decoder with seventeen nobody was looking at.
     */
    #queued = new Map<string, { run: () => Promise<void>; seq: number }>();
    #seq = 0;
    #running = 0;
    /** How many of those running are on screen. */
    #runningInView = 0;
    /** The fetches running, by url, and whether each is on screen. */
    #runs = new Map<string, { run: () => Promise<void>; seq: number; seen: boolean }>();
    /** Running fetches stopped to make way (`inView`): queued again, never `idle`. */
    #preempted = new Set<string>();
    /** Urls a row said are on screen, with when it said so (the latest first). */
    #inView = new Map<string, number>();
    #pumping = false;

    /**
     * A row's picture is on screen (`views/message-row.ts`, an
     * IntersectionObserver): its fetch, if it is still waiting, goes before
     * the others'.
     */
    inView(url: string): void {
        this.#markSeen(url);
        const running = this.#runs.get(url);
        if (!running && !this.#queued.has(url)) return;
        // Begun before the rows said what is on screen: what nobody sees
        // makes way, and waits its turn again -- once every row of this
        // report has spoken (the observer tells them in one go).
        if (this.#preempting) return;
        this.#preempting = true;
        queueMicrotask(() => {
            this.#preempting = false;
            for (const [other, run] of this.#runs) {
                if (run.seen || this.#preempted.has(other)) continue;
                this.#preempted.add(other);
                this.#aborts.get(other)?.abort();
            }
            this.#pumpSoon();
        });
    }

    #preempting = false;

    /** `url` is on screen: it ranks above what is not, a running one counts as such. */
    #markSeen(url: string): void {
        this.#inView.delete(url);
        this.#inView.set(url, ++this.#seq);
        if (this.#inView.size > 200) this.#inView.delete(this.#inView.keys().next().value as string);
        const running = this.#runs.get(url);
        if (running && !running.seen) {
            running.seen = true;
            this.#runningInView++;
        }
    }

    /** What is on screen now, by url; nothing until the store says how to tell. */
    #onScreen: () => string[] | null = () => [];
    /** Until when the first pump of a burst waits for a row to measure (`#pump`). */
    #drawnBy = 0;

    /**
     * Rows of a chat's history are about to ask for their pictures (the
     * store, before `want`s them): the first turn may wait, up to
     * `ROWS_WAIT_MS`, for one of them to be drawn and measured.
     */
    expectRows(): void {
        this.#drawnBy = Date.now() + ROWS_WAIT_MS;
    }

    /** A row drew a picture's box (`state/media-in-view.ts`): a turn waiting for one goes now. */
    rowDrawn(): void {
        if (!this.#drawnBy || !this.#queued.size || this.#running) return;
        // The rest of the page's rows are drawn in the same turn or the next.
        frameTimer(() => {
            if (!this.#drawnBy || this.#running) return;
            this.#drawnBy = 0;
            this.#pump();
        });
    }

    /** How to measure which pictures are on screen (`state/media-in-view.ts`'s `mediaOnScreen`); null: not yet known. */
    useOnScreen(fn: () => string[] | null): void {
        this.#onScreen = fn;
    }

    /**
     * Start what may start, after the rows asking now have been drawn and
     * said which of them are on screen: one frame (`queueSchedule`).
     */
    #pumpSoon(): void {
        if (this.#pumping) return;
        this.#pumping = true;
        // The first after a quiet spell waits for the rows asking to be
        // drawn and seen; one asked while others run, only for the next turn.
        (this.#running ? batchSchedule() : queueSchedule())(() => {
            this.#pumping = false;
            this.#pump();
        });
    }

    #pump(): void {
        // What is on screen now, measured (`useOnScreen`), stands in for
        // what the rows said before: a row seen for a moment while the
        // chat was still being laid out (scrolled to its top) is not.
        const now = this.#queued.size ? this.#onScreen() : [];
        // No row drawn yet to measure (a loaded machine lays the chat out
        // late): wait for one, a little, rather than guess.
        if (now === null && !this.#running && Date.now() < this.#drawnBy) {
            this.#pumping = true;
            frameTimer(() => {
                this.#pumping = false;
                this.#pump();
            });
            return;
        }
        if (now?.length) {
            this.#inView.clear();
            for (const url of now) this.#markSeen(url);
        }
        while (this.#running < FETCHES_AT_ONCE && this.#queued.size) {
            let best = '';
            let rank = -Infinity;
            for (const [url, q] of this.#queued) {
                // On screen ranks above anything that is not, the latest seen first.
                const r = (this.#inView.get(url) ?? 0) * 2 ** 21 + q.seq;
                if (r > rank) {
                    rank = r;
                    best = url;
                }
            }
            const seen = this.#inView.has(best);
            // While a picture on screen is still coming, one nobody sees
            // does not start: it would share the link with it.
            if (!seen && this.#runningInView > 0) return;
            const q = this.#queued.get(best)!;
            this.#queued.delete(best);
            // Let go of meanwhile (a chat switch, a cancel): nothing to run.
            if (this.#state.get(best)?.state !== 'active') continue;
            this.#running++;
            if (seen) this.#runningInView++;
            const entry = { ...q, seen };
            this.#runs.set(best, entry);
            void q.run().finally(() => {
                this.#running--;
                // Seen now, if a row said so while it ran (`inView`).
                if (entry.seen) this.#runningInView--;
                this.#runs.delete(best);
                // Made way for one on screen (`inView`): queued again as it was.
                if (this.#preempted.delete(best) && this.#state.get(best)?.state === 'active') this.#queued.set(best, q);
                this.#pump();
            });
        }
    }

    /**
     * Our own file, just uploaded by the page: `plain` is what the reader
     * chose, `sent` the bytes that went up (the ciphertext of an encrypted
     * share). The row that quotes `url` is then drawn from these and never
     * fetched: `sent` goes into the cache exactly as the server will serve
     * it, so a later visit derives it again without a request, and `plain`
     * stays in memory until `release` for the viewer and "Save…".
     *
     * Marked `active` at once, so the row's own `want`, which can arrive
     * while this is still writing, joins this rather than starting a GET.
     * `acc` is the account it went up from, whose cache it goes into: another
     * one may be in front by now.
     */
    async adopt(acc: string, url: string, plain: Blob, sent: Blob | ArrayBuffer, mime = plain.type): Promise<void> {
        if (!fetchable(url)) return;
        const seen = this.#state.get(url);
        if (seen && (seen.state === 'active' || seen.state === 'done')) return;
        this.#local.set(url, plain);
        this.#set(url, { state: 'active', loaded: 0, total: plain.size, src: '', width: 0, height: 0, error: '' });
        try {
            const secret = parseAesgcmUrl(url);
            const httpUrl = secret?.url ?? url;
            const bytes = sent instanceof ArrayBuffer ? sent : await sent.arrayBuffer();
            await this.#store(acc, httpUrl, bytes);
            if (secret) await this.#keep(acc, httpUrl, await plain.arrayBuffer());
            trace('media', 'adopt: our own upload', { url: loggable(url), bytes: plain.size });
            await this.#finish(url, plain, mime);
        } catch (err) {
            // Nothing lost: the row falls back to fetching it like any other.
            // Fetched now, not left `idle`: the row's own `want` came while
            // this was under way and was told it was in hand, so nobody
            // else will ask, and an idle own picture is a "Tap to load".
            trace('media', 'adopt: failed', { url: loggable(url), error: err });
            this.#local.delete(url);
            this.#state.delete(url);
            // Fetched into the account in front's cache: no other's file.
            if (acc === this.#account()) this.#start(url, { mime });
        }
    }

    /**
     * Our own picture, already drawn by the page while it went up (the
     * scaled copy the store made of the file, `LocalShot`): the row that
     * quotes `url` takes that very image, so the bubble neither changes
     * size nor flickers, and nothing is read or fetched for it. `plain` is
     * the file itself, for the viewer and "Save…", and `path` where the
     * backend keeps it once this page has let the file go (`release`).
     *
     * False when the url is already in hand or not ours to keep; the
     * caller then still owns `shot.src`.
     */
    settle(url: string, shot: { src: string; width: number; height: number }, own: { plain?: Blob; path?: string } = {}): boolean {
        if (!fetchable(url) && !isDirectUrl(url)) return false;
        const seen = this.#state.get(url);
        if (seen && (seen.state === 'active' || seen.state === 'done')) return false;
        if (own.plain) this.#local.set(url, own.plain);
        if (own.path) this.#paths.set(url, own.path);
        const size = own.plain?.size ?? 0;
        trace('media', 'settle: our own picture, as drawn while it went up', { url: loggable(url) });
        this.#set(url, {
            state: 'done',
            loaded: size,
            total: size,
            src: shot.src,
            width: shot.width,
            height: shot.height,
            poster: '',
            error: '',
        });
        return true;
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
     * The url is pinned until `revoke` or `release` (the next chat switch),
     * then kept in the media cache until it is evicted, so opening the same
     * picture again is the same url at once.
     */
    async full(url: string, mime = ''): Promise<string> {
        // Opened before: the same object URL, from memory.
        const type = safeBlobType(mime);
        const hit = this.#cache.get(fullKey(url, type));
        if (hit) {
            trace('media', 'full: from the media cache', { url: loggable(url) });
            this.#cache.pin(hit.src);
            this.#opened.push(hit.src);
            return hit.src;
        }
        const plain = await this.#plain(url);
        const blob = new Blob([plain], { type });
        const kept = this.#cache.put(fullKey(url, type), { blob, size: blob.size });
        const src = kept ? kept.src : URL.createObjectURL(blob);
        if (kept) this.#cache.pin(src);
        this.#opened.push(src);
        return src;
    }

    /**
     * Give back one url `full` handed out, before the next `release`: the
     * media viewer keeps the item on screen and its two neighbours, and
     * lets the rest go as it steps, so a walk through a long chat holds
     * three originals in memory and not every one it passed.
     */
    revoke(src: string): void {
        const at = this.#opened.indexOf(src);
        if (at < 0) return;
        this.#opened.splice(at, 1);
        this.#letSrcGo(src);
    }

    /**
     * The plain bytes behind an attachment, for a reader that is not the
     * browser: "Save…" (`Store.saveAttachment`). Cached like `full`,
     * decrypted when the url carries a key, never capped -- the reader asked.
     * `acc`: whose file it is, the account in front's when not said.
     */
    async bytes(url: string, opts: { acc?: string; signal?: AbortSignal; onProgress?: HttpOptions['onProgress'] } = {}): Promise<Uint8Array> {
        const plain = await this.#plain(url, opts);
        return plain instanceof Uint8Array ? plain : new Uint8Array(plain);
    }

    /** The plain bytes behind an unencrypted attachment where the page has them, never fetched; null where not. */
    async onHand(acc: string, url: string): Promise<BlobPart | null> {
        return this.#local.get(url) ?? (await this.#cached(acc, url));
    }

    /**
     * The plain bytes of an attachment, from whichever cache has them, else
     * fetched once and cached as served. Never capped: every caller here is
     * acting on a reader's request.
     */
    async #plain(url: string, opts: { acc?: string; signal?: AbortSignal; onProgress?: HttpOptions['onProgress'] } = {}): Promise<ArrayBuffer> {
        // A link preview's picture (issue #236): already here, never asked of a server.
        const inline = inlineImageBytes(url);
        if (inline) return inline;
        // The account read before the first await.
        const acc = opts.acc ?? this.#account();
        const local = this.#local.get(url);
        if (local) return local.arrayBuffer();
        const own = await this.#ownBytes(url, acc);
        if (own) return own.buffer.slice(own.byteOffset, own.byteOffset + own.byteLength) as ArrayBuffer;
        if (isDirectUrl(url) || isGatewayFileUrl(url)) {
            const bytes = isGatewayFileUrl(url) ? await this.#mtprotoBytes(url, acc) : await this.#api.fileRead(acc, url);
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        }
        const secret = parseAesgcmUrl(url);
        const httpUrl = secret?.url ?? url;
        if (secret) {
            const kept = await this.#cachedPlain(acc, httpUrl);
            if (kept) return kept;
        }
        const options: HttpOptions = { acc: acc || undefined, signal: opts.signal, onProgress: opts.onProgress };
        const cached = await this.#cached(acc, httpUrl);
        const got = cached ? { bytes: cached, response: null, cached: true } : await this.#download(httpUrl, options);
        try {
            return await this.#reveal(acc, url, httpUrl, secret, got, () => this.#download(httpUrl, options));
        } catch (err) {
            throw err instanceof MediaDecryptError ? new UndecryptableAttachment(this.#decryptFailure(url, err)) : err;
        }
    }

    /** One GET of `httpUrl`, with what answered it. */
    async #download(httpUrl: string, options: HttpOptions): Promise<Got> {
        let response: ResponseInfo | null = null;
        const bytes = await httpGet(httpUrl, { ...options, onResponse: (r) => (response = r) });
        return { bytes, response, cached: false };
    }

    /**
     * The plain bytes behind `got`, and the cache filled from it.
     *
     * A plain file is itself, cached as served. An encrypted share is
     * decrypted, and its ciphertext is cached **only once it has
     * decrypted**: bytes that fail the tag are not the file, and a copy of
     * them kept would fail every later Retry, Open and Save from the cache
     * without one request -- which is how one bad download stayed bad for
     * good. A cached copy that fails is dropped and the file fetched once
     * more before giving up; whatever fails is logged
     * (`#reportDecryptFailure`) and thrown as the `MediaDecryptError`.
     */
    async #reveal(
        acc: string,
        url: string,
        httpUrl: string,
        secret: MediaSecret | null,
        got: Got,
        refetch: () => Promise<Got>,
    ): Promise<ArrayBuffer> {
        // The cache is written behind the picture: it is not what the row waits for.
        if (!secret) {
            if (!got.cached) this.#writeBehind(acc, httpUrl, got.bytes);
            return got.bytes;
        }
        try {
            const plain = await decryptMedia(got.bytes, secret);
            markMedia(url, 'decrypt-done');
            if (!got.cached) this.#writeBehind(acc, httpUrl, got.bytes);
            if (this.#keepDecrypted) this.#writeBehind(acc, httpUrl, plain, PLAIN_CACHE);
            return plain;
        } catch (err) {
            if (!(err instanceof MediaDecryptError)) throw err;
            this.#reportDecryptFailure(url, httpUrl, secret, got, err);
            if (!got.cached) throw err;
            await this.#uncache(acc, httpUrl);
        }
        const again = await refetch();
        try {
            const plain = await decryptMedia(again.bytes, secret);
            await this.#store(acc, httpUrl, again.bytes);
            await this.#keep(acc, httpUrl, plain);
            return plain;
        } catch (err) {
            if (err instanceof MediaDecryptError) this.#reportDecryptFailure(url, httpUrl, secret, again, err);
            throw err;
        }
    }

    /**
     * The log line for a share that did not decrypt, always written
     * (`report`): where it came from and what came, never the key, the IV
     * or the path's secret fragment -- the host, the HTTP status and type,
     * the bytes against what the message promised, the IV's length and the
     * engine's error name.
     */
    #reportDecryptFailure(url: string, httpUrl: string, secret: MediaSecret, got: Got, err: MediaDecryptError): void {
        const size = this.#sizes.get(url);
        report('media', 'decrypt failed', {
            host: hostOf(httpUrl),
            from: got.cached ? 'cache' : (got.response?.via ?? 'network'),
            status: got.response?.status,
            type: got.response ? got.response.type || '(not reported)' : undefined,
            bytes: got.bytes.byteLength,
            expected: size !== undefined ? size + TAG_BYTES : undefined,
            iv: secret.iv.byteLength,
            reason: err.reason,
            error: err.causeName || err.name,
        });
    }

    /** What a reader is told when an encrypted share did not decrypt: what happened, in their words. */
    #decryptFailure(url: string, err: MediaDecryptError): string {
        if (err.reason === 'secret') return t('The message has no key for this file. It has to be sent again.');
        const size = this.#sizes.get(url);
        if (size !== undefined && err.received !== undefined && err.received !== size + TAG_BYTES) {
            return t('The file did not arrive whole. Try again.');
        }
        return t('The file is damaged or was changed. It has to be sent again.');
    }

    /** Stop one in flight. It ends `idle`: nothing happened, and a tap restarts it. */
    cancel(url: string): void {
        // Still waiting its turn: it never starts.
        if (this.#queued.delete(url) && this.#state.get(url)?.state === 'active') {
            this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
        }
        this.#aborts.get(url)?.abort();
        this.#aborts.delete(url);
        if (this.#toDisk.has(url) && this.#account()) this.#api.fileCancelUrl(this.#account(), url);
    }

    /**
     * Forget one attachment: stop it, drop the page's copy of the bytes from
     * the browser's cache, and let its row go back to "Tap to load". The web
     * `file uncache`, since here the page is where the files are kept.
     */
    async forget(url: string): Promise<void> {
        this.cancel(url);
        const t = this.#state.get(url);
        if (t?.src) this.#letSrcGo(t.src);
        if (t?.poster) this.#letPosterGo(t.poster);
        this.#state.delete(url);
        this.#local.delete(url);
        this.#onDisk.delete(url);
        // Forgotten means gone from memory too, shown or not.
        this.#cache.delete(rowKey(url));
        this.#cache.deleteWhere((key) => key.startsWith('full ') && key.endsWith(` ${url}`));
        this.#notKept.add(url);
        const acc = this.#account();
        if (acc) this.#api.fileUncache(acc, url);
        const httpUrl = parseAesgcmUrl(url)?.url ?? url;
        if (typeof caches === 'undefined') return;
        try {
            for (const kind of [CACHE, PLAIN_CACHE]) {
                await (await caches.open(cacheOf(kind, acc))).delete(httpUrl);
                // Else the copy of before would be taken over again (`findCached`).
                await (await caches.open(kind)).delete(httpUrl);
            }
        } catch {
            // No storage to delete from; nothing was kept.
        }
    }

    /** The accounts logged out this run: an answer still on its way keeps nothing of theirs. */
    #left = new Set<string>();

    /**
     * `acc` was logged out (account-files.ts): nothing more is kept for it,
     * and what the media cache holds of pictures not on screen, anybody's,
     * goes. Added again (`back`), it is an account like any other.
     */
    forgetAccount(acc: string, back = false): void {
        if (back) return void this.#left.delete(acc);
        this.#left.add(acc);
        this.#cache.deleteWhere((key) => !this.#cache.pinned(key));
    }

    /**
     * Let go of the files of rows the open chat's window dropped (history
     * `trim`), as `release` does for a whole chat: each finished one's
     * object URLs and state, so its bytes are the browser cache's alone
     * again, re-derived from there if the row comes back. A fetch still
     * running or one that failed stays. The urls let go are returned.
     */
    letGo(urls: Iterable<string>): string[] {
        const gone: string[] = [];
        for (const url of urls) {
            const t = this.#state.get(url);
            if (t?.state !== 'done') continue;
            this.#letSrcGo(t.src);
            this.#letPosterGo(t.poster ?? '');
            this.#state.delete(url);
            gone.push(url);
        }
        return gone;
    }

    /**
     * Let go of every state but a failure. Called when the open chat
     * changes: what the media cache holds is unpinned, not revoked, so
     * coming back draws it from memory at once; the cache's quota, not the
     * chat switch, bounds what a long session holds. Object URLs the cache
     * does not own (a clip too large for it) are revoked; their bytes stay
     * in the browser's cache, so coming back re-derives them without a
     * request.
     */
    release(): void {
        this.#queued.clear();
        this.#preempted.clear();
        for (const c of this.#aborts.values()) c.abort();
        this.#aborts.clear();
        for (const [url, t] of this.#state) {
            // What the media cache holds is only unpinned: coming back draws it from there.
            this.#letSrcGo(t.src);
            // A video's poster frame is a blob of its own.
            this.#letPosterGo(t.poster ?? '');
            // A fetch that failed stays failed, so the row still says so
            // and offers to try again when the chat is opened again; it
            // holds no bytes. Everything else is re-derived on the way back.
            if (t.state !== 'failed') this.#state.delete(url);
        }
        for (const src of this.#opened.splice(0)) this.#letSrcGo(src);
        this.#local.clear();
        // Asked again on the next visit: a thumbnail may have been kept since.
        this.#notKept.clear();
    }

    // -- files the backend keeps -----------------------------------------

    /**
     * Whether `url` is a card's file the backend keeps (`useBackendFiles`):
     * one `held` registered as a card, or by its type one no row draws or
     * plays (not a picture, a sound or a video).
     */
    #keptByBackend(url: string, mime: string): boolean {
        if (!this.#files) return false;
        if (!fetchable(url) && !isDirectUrl(url) && !isGatewayFileUrl(url)) return false;
        return this.#cards.has(url) || (mime !== '' && !/^(image|audio|video)\//i.test(mime));
    }

    /** Whether the backend holds `url`'s file (`file describe`); false when it cannot say. */
    async #backendHolds(url: string): Promise<boolean> {
        const acc = this.#account();
        if (!acc) return false;
        try {
            return await this.#api.fileHeld(acc, url);
        } catch {
            return false;
        }
    }

    /**
     * A card's file fetched to the backend's own disk (`file download`, its
     * progress as `file <Update>`, `progress`), for Save and Open to write
     * out by path (`toFile`); `done` with nothing in the page. A direct
     * file is on the disk already or nowhere.
     */
    #fetchToDisk(url: string): void {
        const acc = this.#account();
        trace('media', 'want: a card file, to the backend\'s disk', { url: loggable(url) });
        this.#set(url, { state: 'active', loaded: 0, total: this.#sizes.get(url) ?? 0, src: '', width: 0, height: 0, error: '' });
        this.#toDisk.add(url);
        void (async () => {
            try {
                if (!isDirectUrl(url)) await this.#api.fileDownload(acc, url);
                if (!(await this.#api.fileHeld(acc, url))) {
                    // Cancelled (`file cancel` ends it with nothing kept), or
                    // a direct file this device does not hold.
                    if (this.#state.get(url)?.state === 'active') {
                        this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
                    }
                    return;
                }
                this.#onDisk.add(url);
                const n = this.#sizes.get(url) ?? 0;
                this.#set(url, { state: 'done', loaded: n, total: n, src: '', width: 0, height: 0, error: '' });
            } catch (err) {
                trace('media', 'to disk: failed', { url: loggable(url), error: err });
                const cancelled = /cancel/i.test(message(err));
                this.#set(url, {
                    state: cancelled ? 'idle' : 'failed',
                    loaded: 0,
                    total: 0,
                    src: '',
                    width: 0,
                    height: 0,
                    error: cancelled ? '' : message(err),
                });
            } finally {
                this.#toDisk.delete(url);
            }
        })();
    }

    /**
     * The plain file behind an attachment as a file in the host's transfer
     * folder, for the host to hand out by path (Save, Open, Share): never
     * the whole file in the page. The page's own copy where it
     * holds one -- a file it just sent, a plain download in its cache, the
     * plaintext kept by the reader's choice -- written a piece at a time;
     * else the backend's, which it fetches first when it has none (`file
     * download`) and writes out itself (`file export`), decrypted where it
     * keeps it sealed. Null where the host keeps no files for the backend.
     */
    async toFile(url: string, name: string): Promise<string | null> {
        const files = this.#files;
        if (!files) return null;
        const acc = this.#account();
        const local = this.#local.get(url) ?? this.#lent.get(url);
        if (local) return writeFile(files, 'xfer', name, local);
        const inline = inlineImageBytes(url);
        if (inline) return writeFile(files, 'xfer', name, new Blob([inline]));
        const own = this.#paths.get(url);
        if (own) {
            try {
                return await this.#export(acc, url, name, own);
            } catch (err) {
                trace('media', 'to file: our own file is not at its path', { url: loggable(url), error: err });
                this.#paths.delete(url);
            }
        }
        if (!this.#onDisk.has(url) && fetchable(url)) {
            const secret = parseAesgcmUrl(url);
            const httpUrl = secret?.url ?? url;
            const hit = secret ? (this.#keepDecrypted ? await this.#cachedResponse(acc, httpUrl, PLAIN_CACHE) : null) : await this.#cachedResponse(acc, httpUrl);
            if (hit?.body) return writeFile(files, 'xfer', name, hit.body);
        }
        if (!isDirectUrl(url) && !this.#onDisk.has(url)) await this.#api.fileDownload(acc, url);
        return this.#export(acc, url, name);
    }

    /** `url`'s file (our own at `path`) written out by the backend to a scratch path of the host's; that path. */
    async #export(acc: string, url: string, name: string, path = ''): Promise<string> {
        const to = await this.#files!.scratch(name);
        await this.#api.fileExport(acc, url, to, path);
        return to;
    }

    // -- the fetch -----------------------------------------------------

    async #fetch(
        url: string,
        auto: boolean,
        mime: string,
        from = '',
        draw = auto,
        sticker: StickerFetch | null = null,
        occupantId = '',
        trusted = false,
    ): Promise<void> {
        // Whose fetch this is, read before the first await (the account in
        // front may change meanwhile), and its cancel registered before
        // it too, so a release or a cancel meanwhile stops it.
        const acc = this.#account();
        const abort = new AbortController();
        this.#aborts.set(url, abort);
        try {
            await this.#fetchAs(url, auto, mime, from, draw, acc, abort, sticker, occupantId, trusted);
        } finally {
            if (this.#aborts.get(url) === abort) this.#aborts.delete(url);
        }
    }

    async #fetchAs(
        url: string,
        auto: boolean,
        mime: string,
        from: string,
        draw: boolean,
        acc: string,
        abort: AbortController,
        sticker: StickerFetch | null = null,
        occupantId = '',
        trusted = false,
    ): Promise<void> {
        // An automatic sticker fetch has its own cap, whatever the media one says.
        const cap = sticker?.auto ? STICKER_MAX : auto ? this.#maxBytes : 0;
        // What the backend's own gate judges: an automatic fetch, unless the
        // user's list admitted it, which the backend's gate does not know
        // (`#autofetchAllowed`); that one goes as a tap does, under the cap.
        const gate = auto && !trusted;
        // A picture drawn in an earlier run has its thumbnail in the store:
        // the row is drawn from it, and the original waits for the viewer
        // -- our own too, before its original is read from its path.
        if (draw && mime.startsWith('image/') && (await this.#keptFirst(url, abort))) return;
        // Our own file, still where the backend was handed it: read there,
        // and no GET of our own upload -- nor a `file read` of a direct url
        // the sender's store does not hold.
        const own = await this.#ownBytes(url);
        if (!own && isDirectUrl(url)) return this.#read(url, mime);
        if (!own && isGatewayFileUrl(url)) return this.#fetchMtproto(url, mime, auto ? from : null, occupantId);
        if (own) {
            trace('media', 'fetch: our own file, from its path', { url: loggable(url), bytes: own.byteLength });
            return this.#finish(url, new Blob([own as BlobPart], { type: safeBlobType(mime) }), mime).catch((err: unknown) =>
                this.#set(url, { state: 'failed', loaded: 0, total: 0, src: '', width: 0, height: 0, error: message(err) }),
            );
        }
        const secret = parseAesgcmUrl(url);
        // An `aesgcm://` URL is fetched in its `https://` form, and cached
        // under that, so two messages quoting the same file share one copy.
        const httpUrl = secret?.url ?? url;
        const options: HttpOptions = {
            signal: abort.signal,
            // Whose fetch this is: the account's certificate answers,
            // and for an automatic one its domain rule on every
            // redirect too, where the backend makes the request.
            acc: acc || undefined,
            // An automatic fetch is judged again by the backend's own
            // gate (file.tcl's and http.tcl's AutofetchRefusal), which
            // also refuses a redirect to a foreign host; a sticker's by
            // its own (http.tcl's StickerRefusal, the public-only dial).
            auto: gate,
            ...(gate && sticker ? { sticker: true } : {}),
            // The sender, which the backend's own policy check
            // judges for a host other than the account's.
            ...(gate && from ? { from } : {}),
            // A room's occupant, by the message's occupant id.
            ...(gate && from && occupantId ? { occupantId } : {}),
            // The same cap, told to a transport that can act on it
            // before the first byte (the desktop shell does).
            maxBytes: cap,
            onProgress: ({ loaded, total }) => {
                /*
                 * The cap is checked against `total` (Content-Length)
                 * and against `loaded` -- the second catches a server
                 * that understated the first, which is the only way a
                 * cap that trusted the header could be walked past.
                 */
                if (auto && cap > 0 && (total > cap || loaded > cap)) {
                    abort.abort();
                    return;
                }
                this.#set(url, { state: 'active', loaded, total, src: '', width: 0, height: 0, error: '' });
            },
        };
        try {
            const bytes = await this.#cached(acc, httpUrl);
            markMedia(url, 'cache-read', bytes ? { via: 'cache', bytes: bytes.byteLength } : {});
            // The plaintext kept by the reader's choice stands in for both
            // the ciphertext and the decryption.
            const kept = secret && !bytes ? await this.#cachedPlain(acc, httpUrl) : null;
            trace('media', bytes || kept ? 'fetch: cache hit' : 'fetch: cache miss', {
                url: httpUrl,
                encrypted: secret !== null,
                bytes: (bytes ?? kept)?.byteLength,
                plain: kept !== null,
            });
            let plain: ArrayBuffer;
            if (kept) {
                plain = kept;
            } else {
                if (!bytes) markMedia(url, 'download-start', { via: 'download' });
                const got = bytes ? { bytes, response: null, cached: true } : await this.#download(httpUrl, options);
                if (!got.cached) {
                    markMedia(url, 'download-done', { bytes: got.bytes.byteLength });
                    trace('media', 'fetch: got bytes', { url: httpUrl, bytes: got.bytes.byteLength });
                }
                plain = await this.#reveal(acc, url, httpUrl, secret, got, () => this.#download(httpUrl, options));
                if (secret) trace('media', 'fetch: decrypted', { url: httpUrl, bytes: plain.byteLength });
            }
            if (sticker) await this.#checkSticker(plain, sticker);
            // Drawn meanwhile from its kept thumbnail (`#keptFirst`): that stays.
            if (this.#state.get(url)?.state === 'done') return;
            await this.#finish(url, new Blob([plain], { type: safeBlobType(mime) }), mime);
            if (sticker?.hash) this.#byHash.set(sticker.hash, url);
            trace('media', 'fetch: done', { url: httpUrl });
        } catch (err) {
            // Drawn meanwhile from its kept thumbnail, which stopped this.
            if (this.#state.get(url)?.state === 'done') return;
            // Stopped to make way for a picture on screen: it stays `active`,
            // queued again (`#pump`).
            if (this.#preempted.has(url) && err instanceof Error && err.name === 'AbortError') {
                trace('media', 'fetch: made way for one on screen', { url: httpUrl });
                return;
            }
            // A cancel and a cap are the same neutral end as a policy refusal:
            // nothing is on disk, nothing failed, and a tap will start it.
            // The cap may have been applied by the transport itself (the
            // backend answers "too large" before the first byte), and that
            // is the same cap, so the same end; so is the backend's domain
            // rule refusing a redirect (or the URL) of an automatic fetch.
            // The account waits for its route, or is off: what a row draws by itself waits with it, a tap is told.
            const aborted =
                (err instanceof Error && err.name === 'AbortError') ||
                (draw && err instanceof HttpWaits) ||
                (auto &&
                    err instanceof HttpError &&
                    /^(too large|redirect refused|autofetch refused)|has no public address|a public-only fetch/.test(err.message));
            if (aborted) {
                trace('media', 'fetch: aborted', { url: httpUrl });
            } else if (!(err instanceof MediaDecryptError)) {
                // A decryption failure was logged where it happened, with
                // what came; anything else is logged here, always.
                report('media', 'fetch failed', {
                    host: hostOf(httpUrl),
                    status: err instanceof HttpError ? err.status : undefined,
                    error: err,
                });
            }
            this.#set(url, {
                state: aborted ? 'idle' : 'failed',
                loaded: 0,
                total: 0,
                src: '',
                width: 0,
                height: 0,
                error: aborted ? '' : err instanceof MediaDecryptError ? this.#decryptFailure(url, err) : message(err),
            });
        }
    }

    /**
     * Whether an automatic fetch of `url` sent by `from` is made, as
     * libtacky's `AutofetchRefusal` has it. `never` refuses all. Otherwise
     * (`contacts`, the only other the app has) the sender must be on the
     * roster at subscription both (or ourselves), or a
     * sender the user trusts for auto-download (`trusted-senders.ts`) -- a
     * room's occupant as the person the room shows behind the nick --
     * wherever the file is (strangers
     * never auto-download, not even from our own server); and the file on
     * our own server (the account's domain or a subdomain: the upload
     * service, a gateway's media) unless the foreign-host setting, which
     * follows the switch, allows any. On a metered connection (the
     * Android app on mobile data) nothing at all, unless "Auto-download on
     * mobile data" is on: Conversations' Wi-Fi rule.
     * A sticker is not an attachment, and keeps its own rule and its
     * 512 KiB cap.
     *
     * A sender on the user's "Always download from" list
     * (`trusted-senders.ts`) is admitted whatever the contacts switch says
     * (`trusted`): the list is its own choice, person by person. The
     * metered rule and the size cap hold; a file off our own server must
     * be https and not this device's or the local network's address
     * literal; a gateway's file (`mtproto:`, `aescbc://`) waits for a tap.
     */
    #autofetchAllowed(url: string, from: string, occupantId = ''): boolean | 'trusted' | Promise<boolean | 'trusted'> {
        if (!this.#onMetered && this.#metered()) return false;
        const contact = this.#autofetch !== 'never' && (this.#ownHost(url) || this.#foreign) ? this.#fromContact(from, occupantId) : false;
        const trusted = (): boolean | 'trusted' | Promise<boolean | 'trusted'> => {
            if (from === '' || isGatewayFileUrl(url)) return false;
            const https = parseAesgcmUrl(url)?.url ?? url;
            if (!this.#ownHost(url) && (!/^https:\/\//i.test(https) || localHost(https))) return false;
            const yes = this.#isTrusted(from, occupantId);
            return yes instanceof Promise ? yes.then((y) => (y ? 'trusted' : false)) : yes ? 'trusted' : false;
        };
        if (contact instanceof Promise) return contact.then((yes) => yes || trusted());
        return contact || trusted();
    }

    /**
     * Whether an automatic sticker fetch of `url` sent by `from` is made, as
     * libtacky's `StickerRefusal` has it (stickers have an auto-download
     * choice of their own): `never` refuses all, `contacts` takes a contact's (or our
     * own, or our own server's service's: the catalogue) wherever the file
     * is -- a stranger's sticker on our own server waits for a tap too, as
     * libtacky refuses it. Whatever it says, only over https (an
     * encrypted share by its `https://` form), and never to `localhost` or
     * an address literal of this device or the user's own network; a name
     * is judged where it resolves, by the backend.
     */
    #stickerAllowed(url: string, from: string, occupantId = ''): boolean | Promise<boolean> {
        if (this.#stickers === 'never') return false;
        const https = parseAesgcmUrl(url)?.url ?? url;
        if (!/^https:\/\//i.test(https) || localHost(https)) return false;
        return this.#fromContact(from, occupantId);
    }

    /**
     * Whether `from` counts as a contact for an automatic fetch: on the
     * roster (or ourselves, as the store's test has it), or a service of
     * our own server (`ownService`: the sticker catalogue's pubsub service
     * and the pack sheets it serves), as libtacky's
     * SenderIsContact has it; a contact at subscription both,
     * an attachment's sender and a sticker's alike (mutual contacts only).
     */
    #fromContact(from: string, occupantId = ''): boolean | Promise<boolean> {
        if (from === '') return false;
        if (ownService(from, this.#ownDomain())) return true;
        return this.#isContact(from, occupantId);
    }

    /**
     * A sticker that came by itself is a picture of one of the types a
     * sticker may be, and, where its pack named a hash, that hash: else it
     * is not drawn (the fetch fails, and a tap may load it as the reader's
     * own file). An encrypted share is judged once decrypted.
     */
    async #checkSticker(plain: ArrayBuffer, sticker: StickerFetch): Promise<void> {
        if (sticker.auto && !stickerImage(new Uint8Array(plain, 0, Math.min(16, plain.byteLength)))) {
            throw new Error(t('Not a sticker picture.'));
        }
        // A SHA-256 as XEP-0300 gives it: 32 bytes in base64. Anything else
        // names no function we compute, and judges nothing (as libtacky's
        // hash_check leaves an unknown function `unknown`).
        const m = /^sha-256:([A-Za-z0-9+/]{43}=)$/i.exec(sticker.hash);
        if (!m || typeof crypto === 'undefined' || !crypto.subtle) return;
        const got = new Uint8Array(await crypto.subtle.digest('SHA-256', plain));
        let b64 = '';
        for (const x of got) b64 += String.fromCharCode(x);
        if (btoa(b64) !== m[1]) throw new Error(t('The sticker does not match its pack.'));
    }

    /**
     * Whether a URL is on our own server (`attachment_autofetch_foreign`):
     * the account's domain or a subdomain of it, where its upload service
     * and its gateways live. An encrypted share is judged by its `https://`
     * form.
     */
    #ownHost(url: string): boolean {
        return isOwnHost(parseAesgcmUrl(url)?.url ?? url, this.#ownDomain());
    }

    // -- the browser's cache, when it has one ---------------------------

    async #cached(acc: string, url: string, cache = CACHE): Promise<ArrayBuffer | null> {
        if (typeof caches === 'undefined') return null;
        await this.#written(url, cache);
        try {
            const hit = await findCached(cache, acc, url);
            return hit ? await hit.arrayBuffer() : null;
        } catch {
            // A private window, or site data blocked. Fetching still works.
            return null;
        }
    }

    /** The browser's cached answer for `url`, unread; null when there is none. */
    async #cachedResponse(acc: string, url: string, cache = CACHE): Promise<Response | null> {
        if (typeof caches === 'undefined') return null;
        await this.#written(url, cache);
        try {
            return await findCached(cache, acc, url);
        } catch {
            return null;
        }
    }

    async #store(acc: string, url: string, bytes: ArrayBuffer, cache = CACHE): Promise<void> {
        // An answer that came after the account was logged out is not kept.
        if (typeof caches === 'undefined' || this.#left.has(acc)) return;
        const key = `${cache}\n${url}`;
        const put = (async () => {
            try {
                await (await caches.open(cacheOf(cache, acc))).put(url, new Response(bytes));
                noteCached(url);
            } catch {
                // Out of quota, or no storage at all. Not worth failing a transfer
                // that has already succeeded.
            }
        })();
        this.#storing.set(key, put);
        try {
            await put;
        } finally {
            if (this.#storing.get(key) === put) this.#storing.delete(key);
        }
    }

    /**
     * Cache writes not waited for (`#writeBehind`), by cache and url: a
     * read of the same entry waits for its write first, so a write still
     * under way is never taken for a miss and fetched again.
     */
    #storing = new Map<string, Promise<void>>();

    /** Until a write of `url` into `cache` still under way has landed. */
    async #written(url: string, cache: string): Promise<void> {
        const put = this.#storing.get(`${cache}\n${url}`);
        if (put) await put;
    }

    /**
     * Put `bytes` in the cache without holding up the picture: the write
     * (tens of ms each, behind one another, for a chat of photos) goes on
     * while the bytes are decoded and drawn.
     */
    #writeBehind(acc: string, url: string, bytes: ArrayBuffer, cache = CACHE): void {
        void this.#store(acc, url, bytes, cache);
    }

    /** Drop a cached ciphertext that turned out not to be the file. */
    async #uncache(acc: string, url: string): Promise<void> {
        if (typeof caches === 'undefined') return;
        try {
            await (await caches.open(cacheOf(CACHE, acc))).delete(url);
            await (await caches.open(CACHE)).delete(url);
        } catch {
            // No storage to delete from.
        }
    }

    /** The kept plaintext of an encrypted share, only while keep-decrypted is on. */
    async #cachedPlain(acc: string, url: string): Promise<ArrayBuffer | null> {
        return this.#keepDecrypted ? this.#cached(acc, url, PLAIN_CACHE) : null;
    }

    /** Keep the plaintext of an encrypted share, only while keep-decrypted is on. */
    async #keep(acc: string, url: string, plain: ArrayBuffer): Promise<void> {
        if (this.#keepDecrypted) await this.#store(acc, url, plain, PLAIN_CACHE);
    }

    /** Keep-decrypted turned off: what was kept goes, all of it, at once. */
    async #dropPlain(): Promise<void> {
        if (typeof caches === 'undefined') return;
        try {
            for (const name of await cachesOf(PLAIN_CACHE)) await caches.delete(name);
        } catch {
            // Nothing there to drop.
        }
    }

    /**
     * A `p2p:` file, from the backend's store rather than a host: one
     * `file read`, then the same blob, thumbnail and object URL a fetched
     * file gets. Not cached in the browser -- the backend is the cache, and
     * keeps the file as `keep_attachments_decrypted` says.
     */
    async #read(url: string, mime: string): Promise<void> {
        try {
            const bytes = await this.#api.fileRead(this.#account(), url);
            trace('media', 'read: got bytes', { url, bytes: bytes.byteLength });
            await this.#finish(url, new Blob([bytes as BlobPart], { type: safeBlobType(mime) }), mime);
        } catch (err) {
            trace('media', 'read: failed', { url, error: err });
            this.#set(url, { state: 'failed', loaded: 0, total: 0, src: '', width: 0, height: 0, error: message(err) });
        }
    }

    /**
     * A Telegram secret chat's file the reader asked for: the backend has
     * the gateway hand over the ciphertext, opens it and keeps it sealed
     * (`#mtprotoBytes`), and the bytes go the way a fetched file's go.
     * Progress comes as `file <Update>` (`progress`). With `auto` (the
     * sender) the page started it by itself, which only an `aescbc://` share
     * is (`want`): the backend's gate decides (`#autoBytes`), and one it held
     * back is left `idle` for a tap, as a policy refusal is.
     */
    async #fetchMtproto(url: string, mime: string, auto: string | null = null, occupantId = ''): Promise<void> {
        try {
            const bytes = auto === null ? await this.#mtprotoBytes(url) : await this.#autoBytes(url, auto, occupantId);
            if (!bytes) {
                // An automatic download the backend's policy held back: the
                // neutral end, and a tap will start it.
                trace('media', 'fetch: held back by the backend', { url: loggable(url) });
                this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
                return;
            }
            trace('media', 'mtproto: got bytes', { url: loggable(url), bytes: bytes.byteLength });
            await this.#finish(url, new Blob([bytes as BlobPart], { type: safeBlobType(mime) }), mime);
        } catch (err) {
            // Off: what came by itself waits for the account, a tap is told.
            if (auto !== null && accountIsOff(err)) {
                this.#set(url, { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' });
                return;
            }
            trace('media', 'mtproto: failed', { url: loggable(url), error: err });
            this.#set(url, { state: 'failed', loaded: 0, total: 0, src: '', width: 0, height: 0, error: message(err) });
        }
    }

    /**
     * The plain bytes of an `mtproto:` file: `file download` (the backend's
     * own cache when it has the file, else the gateway asked for it), then
     * `file read`. The download answers no path -- the
     * file is kept encrypted at rest unless the reader keeps attachments
     * decrypted -- so the bytes always come through `file read`, which
     * decrypts what it keeps sealed.
     */
    async #mtprotoBytes(url: string, acc = this.#account()): Promise<Uint8Array> {
        await this.#api.fileDownload(acc, url);
        return this.#api.fileRead(acc, url);
    }

    /**
     * The same, started by the page itself (an `aescbc://` share from a
     * contact): `file download` with `auto` and the sender, so the
     * backend's own autofetch policy and size cap decide; one it held back
     * answers '' and keeps nothing, and that is null here.
     */
    async #autoBytes(url: string, from: string, occupantId = ''): Promise<Uint8Array | null> {
        const acc = this.#account();
        await this.#api.fileDownload(acc, url, { auto: true, from, ...(occupantId ? { occupantId } : {}) });
        try {
            return await this.#api.fileRead(acc, url);
        } catch {
            return null;
        }
    }

    /**
     * How far the backend's own download of `url` is (`file <Update>`):
     * only for a transfer this page is waiting on, and only while it runs.
     */
    progress(url: string, loaded: number, total: number): void {
        const t = this.#state.get(url);
        if (t?.state !== 'active') return;
        this.#set(url, { ...t, loaded: Math.max(0, loaded) || 0, total: Math.max(0, total) || 0 });
    }

    /**
     * The bytes of our own file from the backend's disk (`file read -path`),
     * when the url is one we sent by path; null when it is not, or when the
     * file is no longer there, and the caller fetches as for anyone's.
     */
    async #ownBytes(url: string, acc = this.#account()): Promise<Uint8Array | null> {
        const lent = this.#lent.get(url);
        if (lent) return new Uint8Array(await lent.arrayBuffer());
        const path = this.#paths.get(url);
        if (!path) return null;
        try {
            return await this.#api.fileRead(acc, url, path);
        } catch (err) {
            trace('media', 'read: our own file is not at its path', { url: loggable(url), error: err });
            this.#paths.delete(url);
            return null;
        }
    }

    /**
     * Bytes in hand: the row's scaled copy (or poster) made, and the
     * transfer `done`.
     *
     * A row holds the scaled copy, not the picture. CSS scales after the
     * decode, so `max-width: 320px` on a twelve-megapixel image costs the
     * full bitmap -- fifty of those is a tab the browser kills. The original
     * is still one re-derivation away (`full`), and the scaled copy is kept
     * (`#keepThumb`), so the next visit does not decode it again.
     */
    async #finish(url: string, blob: Blob, mime: string): Promise<void> {
        // The account may change while the picture is decoded: the copy goes to the store of the one it was fetched for.
        const acc = this.#account();
        const typed = blob.type === safeBlobType(mime) ? blob : new Blob([blob], { type: safeBlobType(mime) });
        // A picture whose header declares more pixels than any camera makes
        // is never handed to a decoder, here or in the row's <img>.
        if (mime.startsWith('image/') && (await tooManyPixels(typed))) {
            trace('media', 'finish: too many pixels to decode', { url: loggable(url), bytes: typed.size });
            this.#set(url, { state: 'failed', loaded: 0, total: 0, src: '', width: 0, height: 0, error: t('The picture is too large to show.') });
            return;
        }
        if (mime.startsWith('image/')) markMedia(url, 'decode-wait');
        const thumb = mime.startsWith('image/') ? await thumbnail(typed, undefined, () => markMedia(url, 'decode-start')) : null;
        if (mime.startsWith('image/')) markMedia(url, 'decode-done');
        const poster = mime.startsWith('video/') ? await videoPoster(typed) : null;
        if (thumb) this.#keepThumb(acc, url, thumb);
        const width = thumb?.width ?? poster?.width ?? 0;
        const height = thumb?.height ?? poster?.height ?? 0;
        // Into the media cache, so the next visit draws it from memory; one
        // too large for it (a long clip) is drawn as before, its object URL
        // revoked when the chat is left.
        const whole = (!thumb || thumb.blob instanceof Blob) && (!poster || poster.blob instanceof Blob);
        const kept = whole
            ? this.#cache.put(rowKey(url), { blob: thumb?.blob ?? typed, posterBlob: poster?.blob ?? null, width, height, size: typed.size })
            : null;
        if (kept) {
            if (thumb) URL.revokeObjectURL(thumb.src);
            if (poster) URL.revokeObjectURL(poster.src);
        }
        markMedia(url, 'done');
        this.#set(url, {
            state: 'done',
            loaded: typed.size,
            total: typed.size,
            src: kept?.src ?? thumb?.src ?? URL.createObjectURL(typed),
            width,
            height,
            poster: kept ? kept.poster : (poster?.src ?? ''),
            error: '',
        });
    }

    #set(url: string, t: Transfer): void {
        const old = this.#state.get(url);
        // A src of the media cache's is pinned while a state shows it, and
        // unpinned (not revoked) when it stops; any other is revoked.
        if (t.src && t.src !== old?.src) this.#cache.pin(t.src);
        if (old?.src && old.src !== t.src) this.#letSrcGo(old.src);
        if (old?.poster && old.poster !== t.poster) this.#letPosterGo(old.poster);
        this.#state.set(url, t);
        /*
         * A progress tick -- active before and after -- is told at most
         * every `TICK_MS`, with the newest numbers: a download reports a
         * few times a second, XHR every 50 ms, several files at once in a
         * catch-up, and each one told is a new `transfers` record and a
         * redraw of the chat. Anything else -- the start, done, failed, idle
         * -- is told at once, and stands in for a tick still waiting.
         */
        if (old?.state === 'active' && t.state === 'active') {
            this.#ticks.add(url);
            this.#tickRun.request();
            return;
        }
        this.#ticks.delete(url);
        this.#onChange(url, t);
    }

    /** The urls whose newest progress tick is still to be told (`#set`). */
    #ticks = new Set<string>();
    #tickRun = new Coalesced(
        () => {
            const urls = [...this.#ticks];
            this.#ticks.clear();
            for (const url of urls) {
                const t = this.#state.get(url);
                if (t?.state === 'active') this.#onChange(url, t);
            }
        },
        tickSchedule(),
    );
}

/** How often a running transfer's progress is told at most: ten times a second. */
const TICK_MS = 100;

/**
 * How many fetches a row starts by itself run at once (`Attachments.#pump`):
 * enough to fill a link, few enough that the pictures on screen are not
 * queued behind the rest of the page. A browser opens six connections to a
 * host; the backend's downloads share one event loop with everything else.
 */
export const FETCHES_AT_ONCE = 4;

/**
 * When the queue of automatic fetches is first looked at after rows
 * asked: in the app after the next frame is drawn (two animation frames:
 * the rows laid out, and their IntersectionObserver heard), at most
 * `QUEUE_WAIT_MS` (a hidden window draws no frames); under test the
 * schedule in force.
 */
function queueSchedule(): Schedule {
    if (batchSchedule() !== frameTimer || typeof requestAnimationFrame !== 'function') return batchSchedule();
    return (run) => {
        let ran = false;
        const go = () => {
            if (ran) return;
            ran = true;
            run();
        };
        requestAnimationFrame(() => requestAnimationFrame(go));
        setTimeout(go, QUEUE_WAIT_MS);
    };
}

/** The longest the first automatic fetch of a burst waits for the rows to be drawn. */
const QUEUE_WAIT_MS = 100;

/** The longest it waits, past that, for a row's box to measure (a loaded machine). */
const ROWS_WAIT_MS = 500;

/**
 * What progress ticks are told on (`#set` here, the store's uploads): in
 * the app a lane of its own, every file's newest numbers in one run at most
 * every `TICK_MS`; under test the schedule in force, as it is.
 */
export function tickSchedule(): Schedule {
    return batchSchedule() === frameTimer ? steadyTimer(TICK_MS) : batchSchedule();
}

const NO_TRANSFERS: Record<string, Transfer> = Object.freeze({}) as Record<string, Transfer>;

/**
 * What one message row is handed of the chat's `transfers`: the entries
 * for its own `urls`, as the same record for as long as those entries are
 * the same objects, so another file's progress is no changed property on
 * this row and it does not draw again. A row
 * with no file, or none of whose files has a transfer, gets one shared
 * empty record. `seen` holds the last record per row, by `key` (its
 * message object, so it goes with the message).
 */
export function rowTransfers(
    seen: WeakMap<object, Record<string, Transfer>>,
    key: object,
    urls: readonly string[],
    all: Record<string, Transfer>,
): Record<string, Transfer> {
    const own = urls.length < 2 ? urls.filter((u) => u && all[u]) : [...new Set(urls)].filter((u) => u && all[u]);
    if (own.length === 0) return NO_TRANSFERS;
    const prev = seen.get(key);
    if (prev && Object.keys(prev).length === own.length && own.every((u) => prev[u] === all[u])) return prev;
    const mine: Record<string, Transfer> = {};
    for (const u of own) mine[u] = all[u]!;
    seen.set(key, mine);
    return mine;
}

/**
 * Whether a URL's host is `domain` or a subdomain of it, on a label
 * boundary: `upload.another.im` is under `another.im`, `notanother.im` is
 * not. An empty domain (no account) or an unparsable URL allows nothing.
 */
export function isOwnHost(url: string, domain: string): boolean {
    const own = domain.trim().toLowerCase().replace(/\.$/, '');
    if (!own) return false;
    let host: string;
    try {
        host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
        return false;
    }
    return host === own || host.endsWith(`.${own}`);
}

/**
 * Whether a JID is a service of our own server, which counts as a contact
 * for auto-download (the sticker catalogue's pubsub
 * service and a pack sheet served from there): no localpart, no resource,
 * and the domain the account's or a subdomain of it (`pubsub.<domain>`).
 * Another server's service, and a user of ours not on the roster, are not.
 */
export function ownService(jid: string, domain: string): boolean {
    const own = domain.trim().toLowerCase().replace(/\.$/, '');
    const host = jid.trim().toLowerCase().replace(/\.$/, '');
    if (!own || !host || host.includes('@') || host.includes('/')) return false;
    return host === own || host.endsWith(`.${own}`);
}

/** A URL's host, for a log line that names where a file came from and nothing more. */
function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return '?';
    }
}

/** A failure's words for the attachment's row: the backend's, without the request's name (`errorText`). */
function message(err: unknown): string {
    return errorText(err);
}
