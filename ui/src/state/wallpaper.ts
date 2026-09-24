/**
 * What is behind a conversation, as the Qt client's `App.wallpaper` and
 * `ChatWallpaper.qml` have it: `pattern`, the wallpaper's drawing in the
 * palette's accent (the default); `plain`, the palette's own gradient; or
 * `image`, a picture of the user's own.
 *
 * Kept in this browser's localStorage beside the palette pick, and for the
 * same reason: a picture is this screen's, as the Qt client's is that
 * device's, and two browsers on one profile are two screens. The picture is
 * stored as it is shown, scaled down to `WALLPAPER_EDGE` across and encoded
 * as a JPEG data URL, so a phone's photo fits in the few megabytes a
 * browser allows.
 */

export const WALLPAPERS = ['pattern', 'plain', 'image'] as const;
export type Wallpaper = (typeof WALLPAPERS)[number];

export const WALLPAPER_KEY = 'anotherim.wallpaper';
export const WALLPAPER_IMAGE_KEY = 'anotherim.wallpaper.image';

/** The longer edge a picture is scaled down to before it is kept. */
export const WALLPAPER_EDGE = 1600;

/** Why a picture was not taken; the view says it in words. */
export type WallpaperRefusal = 'unreadable' | 'too-large';

export class WallpaperError extends Error {
    constructor(public readonly reason: WallpaperRefusal) {
        super(reason);
    }
}

const listeners = new Set<() => void>();

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        // Storage blocked (a private window, a sandboxed frame): the default.
        return null;
    }
}

/** True when kept; false when the browser would not keep it. */
function write(key: string, value: string | null): boolean {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

let kind: Wallpaper | null = null;
let image: string | null = null;
let loaded = false;

function load(): void {
    if (loaded) return;
    loaded = true;
    const k = read(WALLPAPER_KEY);
    kind = k && (WALLPAPERS as readonly string[]).includes(k) ? (k as Wallpaper) : null;
    const i = read(WALLPAPER_IMAGE_KEY);
    image = i && i.startsWith('data:image/') ? i : null;
}

function notify(): void {
    for (const fn of [...listeners]) fn();
}

/** The picture kept, as a data URL, or null while none was chosen. */
export function wallpaperImage(): string | null {
    load();
    return image;
}

/** The wallpaper in force. Never `image` without a picture. */
export function wallpaperKind(): Wallpaper {
    load();
    if (kind === 'image' && !image) return 'pattern';
    return kind ?? 'pattern';
}

/** A kind out of `WALLPAPERS`; `image` is refused while there is no picture. */
export function setWallpaperKind(k: Wallpaper): void {
    load();
    if (!WALLPAPERS.includes(k)) return;
    if (k === 'image' && !image) return;
    if (k === kind) return;
    kind = k;
    write(WALLPAPER_KEY, k === 'pattern' ? null : k);
    notify();
}

/** The picture the user's browser gives for a `<input type=file>`, kept and put in force. */
export async function chooseWallpaperImage(file: Blob, encode: (file: Blob) => Promise<string> = encodeWallpaper): Promise<void> {
    load();
    let url: string;
    try {
        url = await encode(file);
    } catch {
        throw new WallpaperError('unreadable');
    }
    if (!url.startsWith('data:image/')) throw new WallpaperError('unreadable');
    if (!write(WALLPAPER_IMAGE_KEY, url)) throw new WallpaperError('too-large');
    image = url;
    kind = 'image';
    write(WALLPAPER_KEY, 'image');
    notify();
}

/** Drop the picture; a kind of `image` goes back to the default. */
export function clearWallpaperImage(): void {
    load();
    if (!image && kind !== 'image') return;
    image = null;
    write(WALLPAPER_IMAGE_KEY, null);
    if (kind === 'image') {
        kind = null;
        write(WALLPAPER_KEY, null);
    }
    notify();
}

export function onWallpaperChange(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/**
 * `createImageBitmap` where there is one, else an <img> -- WebKitGTK 2.4x
 * has the first for blobs, but an embedding that lacks it still has the
 * second. The same pair `state/account-settings.ts` uses for the avatar.
 */
async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
    if (typeof createImageBitmap === 'function') return createImageBitmap(file);
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** The picture scaled to fit `WALLPAPER_EDGE`, as a JPEG data URL. */
export async function encodeWallpaper(file: Blob): Promise<string> {
    const source = await decode(file);
    const w = source.width;
    const h = source.height;
    if (!w || !h) throw new Error('Could not read the picture');
    const scale = Math.min(1, WALLPAPER_EDGE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not encode the picture');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    if ('close' in source) source.close();
    const url = canvas.toDataURL('image/jpeg', 0.85);
    if (!url.startsWith('data:image/')) throw new Error('Could not encode the picture');
    return url;
}
