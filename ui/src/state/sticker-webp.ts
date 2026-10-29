import type { TransportFiles } from '../protocol/transport.js';
import { fitWithin, imageSizeOf } from '../protocol/thumbs.js';

/**
 * A picture added as a sticker goes up as lossless WebP of at most 512 px
 * on its longer side (the user, 2026-10-29: "I guess stickers should go to
 * webP when we save it"): the shell's `sticker_webp` where there is one
 * (`src-tauri/src/sticker_webp.rs`, desktop and Android), else a canvas.
 * Only PNG, JPEG, GIF and WebP by their magic bytes, never past
 * `STICKER_MAX_INPUT` bytes or `STICKER_MAX_SIDE` pixels a side; an
 * animation gives its first frame. Whatever fails, the original is kept:
 * a sticker is never lost to its conversion.
 */

/** The most bytes a picture may have to be converted. */
export const STICKER_MAX_INPUT = 10 * 1024 * 1024;
/** The widest and the tallest picture decoded. */
export const STICKER_MAX_SIDE = 8192;
/** The longer side of a sticker. */
export const STICKER_SIDE = 512;
/** How long a conversion may take before the original is kept. */
export const STICKER_TIMEOUT_MS = 30_000;

/** A picture as it goes to `stickers add_files` / `create_pack`. */
export interface StickerPicture {
    name: string;
    bytes: Uint8Array;
}

/** Whether `b` begins as a PNG, a JPEG, a GIF or a WebP does. */
export function stickerSource(b: Uint8Array): boolean {
    const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
    if (b.length >= 8 && b[0] === 0x89 && ascii(1, 7) === 'PNG\r\n\x1a\n') return true;
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;
    if (b.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return true;
    return isWebp(b);
}

/** Whether `b` is a WebP file (RIFF....WEBP). */
export function isWebp(b: Uint8Array): boolean {
    if (b.length < 12) return false;
    return String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP';
}

/** `name` with `.webp` for its extension; "sticker.webp" for none. */
export function webpName(name: string): string {
    const stem = name.replace(/\.[^./\\]*$/, '');
    return `${stem || 'sticker'}.webp`;
}

/**
 * `file` as a sticker: its WebP when one could be made, else the file
 * itself, unchanged.
 */
export async function stickerPicture(file: File, files: Pick<TransportFiles, 'stickerWebp'>): Promise<StickerPicture> {
    const name = file.name || 'sticker';
    const bytes = new Uint8Array(await file.arrayBuffer());
    const original = { name, bytes };
    if (!bytes.length || bytes.length > STICKER_MAX_INPUT || !stickerSource(bytes)) return original;
    let webp: Uint8Array | null = null;
    try {
        webp = await within(files.stickerWebp ? files.stickerWebp(bytes) : canvasWebp(bytes), STICKER_TIMEOUT_MS);
    } catch {
        webp = null;
    }
    return webp && webp.length && isWebp(webp) ? { name: webpName(name), bytes: webp } : original;
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out')), ms);
        p.then(
            (v) => {
                clearTimeout(timer);
                resolve(v);
            },
            (err: unknown) => {
                clearTimeout(timer);
                reject(err instanceof Error ? err : new Error(String(err)));
            },
        );
    });
}

/**
 * The web build's way, no shell to ask: decoded by the browser
 * (`createImageBitmap`, EXIF orientation applied), drawn at the sticker's
 * size and encoded as WebP at quality 1, which Chromium writes lossless.
 * Null when the browser cannot: no `createImageBitmap`, no canvas, or an
 * encoder that answered another type (Safari's `toBlob` gives PNG for a
 * WebP it cannot write).
 */
export async function canvasWebp(bytes: Uint8Array): Promise<Uint8Array | null> {
    if (typeof createImageBitmap !== 'function') return null;
    // The header first: nothing past the side limit is decoded.
    const size = imageSizeOf(bytes);
    if (!size || !size.width || !size.height || size.width > STICKER_MAX_SIDE || size.height > STICKER_MAX_SIDE) return null;
    const bitmap = await createImageBitmap(new Blob([bytes.slice().buffer]));
    try {
        const [width, height] = fitWithin(bitmap.width, bitmap.height, STICKER_SIDE);
        let blob: Blob | null;
        if (typeof OffscreenCanvas === 'function') {
            const canvas = new OffscreenCanvas(width, height);
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bitmap, 0, 0, width, height);
            blob = await canvas.convertToBlob({ type: 'image/webp', quality: 1 });
        } else {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bitmap, 0, 0, width, height);
            blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 1));
        }
        if (!blob || blob.type !== 'image/webp') return null;
        return new Uint8Array(await blob.arrayBuffer());
    } finally {
        bitmap.close();
    }
}
