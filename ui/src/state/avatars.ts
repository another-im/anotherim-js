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
 * few kilobytes that live as long as the page does.
 *
 * `visible` is never withdrawn, for the reason the Qt side gives: a mark left
 * standing only means tacky keeps that JID's avatar current.
 */
export class Avatars {
    #api: TackyApi;
    /** "acc\njid" -> hash */
    #hash = new Map<string, string>();
    /** hash -> data URL, or a promise while the bytes are on their way */
    #bytes = new Map<string, string | Promise<string>>();
    #visible = new Set<string>();
    #listeners = new Set<Listener>();

    constructor(backend: Backend, api: TackyApi) {
        this.#api = api;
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
     * makes the answer arrive; subscribe to hear when it does.
     */
    src(acc: string, jid: string): string {
        if (!acc || !jid) return '';
        const bare = roomOf(jid);
        const k = key(acc, bare);
        if (!this.#visible.has(k)) {
            this.#visible.add(k);
            this.#api.avatarVisible(acc, bare);
        }
        const hash = this.#hash.get(k);
        if (!hash) return '';
        const got = this.#bytes.get(hash);
        return typeof got === 'string' ? got : '';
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
            if (url) this.#bytes.set(hash, url);
            else this.#bytes.delete(hash);
        } catch {
            this.#bytes.delete(hash);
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
     * of 2000 chats made five million avatar redraws as its 1300 pictures came in
     * (tools/perf/bench-lists-webkit.py, the user, 2026-11-02: "please all
     * the attention on optimization and speed").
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
