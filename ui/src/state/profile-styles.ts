import { fromBase64 } from '../protocol/bytes.js';
import type { SharedItem } from '../protocol/generated/api.js';
import { roomOf } from '../protocol/model.js';
import { MAX_PIXELS, imageSizeOf } from '../protocol/thumbs.js';
import { sniff } from './avatars.js';
import { Observable } from './observable.js';
import { PROFILE_STYLES, showsDecorOf } from './preferences.js';
import { isBlobHash, itemJson, sharedMarks } from './shared-items.js';
import type { Store } from './store.js';

/**
 * Profile styles: what a person shows beside the
 * avatar and the cover -- a background and an accent -- published as the
 * shared item `profile-style` (libtacky's module `shared`, sync-0.md §5;
 * state/shared-items.ts), the picture a blob of it. Read here and drawn on
 * the person's profile page (contact-info.ts) and in their chat. Our own is
 * only ever the public copy of an account's appearance, published by
 * state/account-appearance.ts while its "Publish appearance" is on;
 * nothing here publishes.
 *
 * A JID's style is asked once (`shared get`) the first time it is looked
 * at, and taken from every `shared <Update>` of the key. The wallpaper's
 * bytes come by hash (`shared blob`) and are kept as a data: URL;
 * `wallpaper` marks a JID whose wallpaper the host draws (`shared
 * visible`), which makes libtacky fetch it and tell it by `<Blob>`.
 *
 * Someone else's picture is drawn only as a still PNG, JPEG, WebP or GIF of
 * at most MAX_PIXELS (`stillPicture`); anything else (SVG, an animated
 * GIF, WebP or PNG) is not drawn and the chat keeps its pattern. A JID whose
 * look keeps changing is repainted at most once per REPAINT_GAP_MS, with
 * the latest look.
 */

/** The least time between two repaints for one JID's changed look. */
export const REPAINT_GAP_MS = 10_000;

/** A GIF with more than one image (frames), read by its blocks. */
function gifFrames(b: Uint8Array): number {
    const at = (i: number) => b[i] ?? 0;
    let i = 13;
    if (at(10) & 0x80) i += 3 << ((at(10) & 7) + 1);
    let frames = 0;
    const skipBlocks = () => {
        while (i < b.length && at(i) !== 0) i += at(i) + 1;
        i++;
    };
    while (i < b.length) {
        const kind = at(i);
        if (kind === 0x3b) break;
        if (kind === 0x21) {
            i += 2;
            skipBlocks();
        } else if (kind === 0x2c) {
            if (++frames > 1) return frames;
            const flags = at(i + 9);
            i += 10;
            if (flags & 0x80) i += 3 << ((flags & 7) + 1);
            i++; // LZW minimum code size
            skipBlocks();
        } else break;
    }
    return frames;
}

/** Whether a PNG carries an animation control chunk (APNG) before its image data. */
function apng(b: Uint8Array): boolean {
    let i = 8;
    while (i + 8 <= b.length) {
        const len = ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
        const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
        if (type === 'acTL') return true;
        if (type === 'IDAT' || type === 'IEND') return false;
        i += 12 + len;
    }
    return false;
}

/** Whether a WebP says it is animated (VP8X flag, or an ANIM chunk). */
function webpAnimated(b: Uint8Array): boolean {
    const text = String.fromCharCode(...b.subarray(0, 64));
    if (text.slice(12, 16) === 'VP8X' && ((b[20] ?? 0) & 0x02) !== 0) return true;
    return text.includes('ANIM');
}

/** Someone else's picture as a data URL to draw, '' when it is not a still image of an allowed type and size. */
export function stillPicture(b64: string): string {
    const type = sniff(b64);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) return '';
    let b: Uint8Array;
    try {
        b = fromBase64(b64);
    } catch {
        return '';
    }
    // sniff's fallback is PNG: the signature must be there too.
    if (type === 'image/png' && (String.fromCharCode(...b.subarray(1, 4)) !== 'PNG' || apng(b))) return '';
    if (type === 'image/gif' && gifFrames(b) !== 1) return '';
    if (type === 'image/webp' && webpAnimated(b)) return '';
    const size = imageSizeOf(b);
    if (!size || size.width < 1 || size.height < 1 || size.width * size.height > MAX_PIXELS) return '';
    return `data:${type};base64,${b64}`;
}

export type StyleAccess = 'public' | 'private';

export interface ProfileLook {
    /** '#rrggbb', 'auto' or '' (the app's own). */
    accent: string;
    access: StyleAccess | '';
    /** The wallpaper's hash, '' for none. */
    wallpaper: string;
    wallpaperType: string;
    /** What is behind it (profile-style-0 `background`): pattern | plain | image | none, '' when not said. */
    background?: ProfileBackground | '';
}

export type ProfileBackground = 'pattern' | 'plain' | 'image' | 'none';

const BACKGROUNDS: readonly string[] = ['pattern', 'plain', 'image', 'none'];

/**
 * A shared `profile-style` item as a look; null for none. The value is
 * {"accent", "background", "wallpaper": the SHA-256 of a blob of the item};
 * the audience tells `access`: `open` public, `whitelist` (the owner's own
 * devices) private.
 */
export function lookOf(item: SharedItem | null | undefined): ProfileLook | null {
    const o = itemJson(item);
    if (!o) return null;
    const hash = isBlobHash(o.wallpaper) ? o.wallpaper : '';
    const blob = hash ? item!.blobs?.find((b) => b.hash === hash) : undefined;
    const look: ProfileLook = {
        accent: typeof o.accent === 'string' ? o.accent : '',
        access: item!.audience === 'open' ? 'public' : item!.audience === 'whitelist' ? 'private' : '',
        // A hash the item names no bytes for is no picture.
        wallpaper: blob ? hash : '',
        wallpaperType: blob?.type ?? '',
    };
    // Out of the set, or `image` without a picture: not said. A picture without it is `image` (older publishers).
    const bg = typeof o.background === 'string' && BACKGROUNDS.includes(o.background) ? (o.background as ProfileBackground) : '';
    if (bg && !(bg === 'image' && !look.wallpaper)) look.background = bg;
    if (!look.accent && !look.wallpaper && !look.background) return null;
    return look;
}

/** The shared item's key a profile style is published under. */
export const PROFILE_STYLE_KEY = 'profile-style';

export class ProfileStyles extends Observable {
    #store: Store;
    /** "acc\njid" -> look (null: none), absent: not asked yet. */
    #looks = new Map<string, ProfileLook | null>();
    #asked = new Set<string>();
    /** hash -> data URL, '' while on its way. */
    #bytes = new Map<string, string>();
    /** Hashes whose picture is not drawn (not a still image of an allowed type). */
    #refused = new Set<string>();
    /** "acc\njid" -> when its look was last changed here. */
    #shownAt = new Map<string, number>();
    /** "acc\njid" -> the latest look waiting for its repaint. */
    #waiting = new Map<string, { look: ProfileLook | null; timer: ReturnType<typeof setTimeout> }>();
    #gap = REPAINT_GAP_MS;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.settings?.subscribe((k) => {
            if (k === PROFILE_STYLES) this.changed();
        });
        store.backend.on('shared', 'Update', (args) => {
            const a = args as { acc?: string; jid?: string; key?: string; item?: SharedItem; deleted?: boolean };
            if (!a.acc || !a.jid || a.key !== PROFILE_STYLE_KEY) return;
            const jid = roomOf(a.jid);
            this.#asked.add(key(a.acc, jid));
            this.#set(a.acc, jid, a.deleted ? null : lookOf(a.item));
        });
        store.backend.on('shared', 'Blob', (args) => {
            const a = args as { acc?: string; hash?: string };
            // A wallpaper not in yet: this may be it coming in.
            if (!a.acc || !a.hash || this.#bytes.get(a.hash) !== '') return;
            this.#bytes.delete(a.hash);
            this.changed();
        });
    }

    /** Tests shorten the least time between two repaints. */
    setRepaintGap(ms: number | null): void {
        this.#gap = ms ?? REPAINT_GAP_MS;
    }

    /** The look of `jid` as `acc` sees it; null while none is known. */
    look(acc: string, jid: string): ProfileLook | null {
        if (!acc || !jid) return null;
        const bare = roomOf(jid);
        // "Show profile styles" off: no one's style but our own, and none asked for.
        if (!showsDecorOf(this.#store.settings, acc, bare)) return null;
        const k = key(acc, bare);
        if (!this.#asked.has(k)) {
            this.#asked.add(k);
            void this.#ask(acc, bare);
        }
        return this.#looks.get(k) ?? null;
    }

    /** The wallpaper of `jid` as a URL, '' while there is none; marks the JID shown. */
    wallpaper(acc: string, jid: string): string {
        if (!showsDecorOf(this.#store.settings, acc, jid)) return '';
        const look = this.look(acc, jid);
        sharedMarks(this.#store).show(acc, jid, 'profile-style');
        if (!look?.wallpaper || this.#refused.has(look.wallpaper)) return '';
        const url = this.#bytes.get(look.wallpaper);
        if (url === undefined) void this.#fetch(acc, look.wallpaper);
        return url ?? '';
    }

    /** `jid`'s wallpaper is no longer drawn (its chat closed): libtacky stops keeping it fresh. */
    hide(acc: string, jid: string): void {
        if (!acc || !jid) return;
        sharedMarks(this.#store).hide(acc, jid, 'profile-style');
    }

    async #ask(acc: string, jid: string): Promise<void> {
        let look: ProfileLook | null = null;
        try {
            look = lookOf(await this.#store.api.wire.shared.get<SharedItem>({ acc, jid, key: PROFILE_STYLE_KEY }));
        } catch {
            // No backend, or one without the module: drawn without.
        }
        this.#set(acc, jid, look);
    }
    #set(acc: string, jid: string, look: ProfileLook | null): void {
        const k = key(acc, jid);
        const waiting = this.#waiting.get(k);
        if (waiting) {
            // Its repaint is due already: it takes the latest look.
            waiting.look = look;
            return;
        }
        const had = this.#looks.get(k) ?? null;
        if (JSON.stringify(had) === JSON.stringify(look)) {
            this.#looks.set(k, look);
            return;
        }
        const wait = this.#looks.has(k) ? (this.#shownAt.get(k) ?? -Infinity) + this.#gap - Date.now() : 0;
        if (wait > 0) {
            const timer = setTimeout(() => {
                const w = this.#waiting.get(k);
                this.#waiting.delete(k);
                if (w) this.#set(acc, jid, w.look);
            }, wait);
            this.#waiting.set(k, { look, timer });
            return;
        }
        this.#looks.set(k, look);
        this.#shownAt.set(k, Date.now());
        this.changed();
    }

    async #fetch(acc: string, hash: string): Promise<void> {
        if (this.#bytes.has(hash)) return;
        this.#bytes.set(hash, '');
        try {
            const b64 = await this.#store.api.wire.shared.blob<string>({ acc, hash });
            const clean = typeof b64 === 'string' ? b64.replace(/\s+/g, '') : '';
            // None yet (libtacky fetches it): '' stays until its <Blob>.
            if (!clean) return;
            const url = stillPicture(clean);
            if (!url) {
                this.#bytes.delete(hash);
                this.#refused.add(hash);
                return;
            }
            this.#bytes.set(hash, url);
        } catch {
            return;
        }
        this.changed();
    }
}

function key(acc: string, jid: string): string {
    return `${acc.toLowerCase()}\n${jid.toLowerCase()}`;
}

export function profileStyles(store: Store): ProfileStyles {
    return store.feature('profile-styles', (s) => new ProfileStyles(s));
}
