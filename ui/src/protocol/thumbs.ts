/**
 * Thumbnails, the browser's way, in the two sizes they are wanted in.
 *
 * There are two unrelated jobs here and it is worth being clear which is
 * which, because taco conflates them and a browser must not.
 *
 * **The wire thumbnail** ({@link wireThumbnail}) is the one that matters: a
 * small image sent *inside the message* as XEP-0264, so a recipient draws the
 * picture before any HTTP request exists. That is what makes the autofetch
 * policy stop meaning a grey box for anyone outside the roster, and it is why
 * rendering a message need not tell the sender's chosen host our address.
 *
 * **The local thumbnail** ({@link thumbnail}) is memory. A scrollback holding
 * fifty *decoded* twelve-megapixel images is gigabytes of bitmap, and
 * `max-width: 320px` does not change that by a byte, because CSS scales after
 * the decode. So a row holds the small one and the full image is re-derived
 * from the cached ciphertext when someone opens it.
 *
 * **Nothing derived is written to disk.** `state/attachments.ts` caches the
 * ciphertext exactly as the server served it, for the reason given there; a
 * scaled-down version of a private photograph is still the photograph.
 */

/** The long side of a thumbnail a row draws. `taco_file`'s `THUMB_MAX`. */
export const THUMB_MAX = 320;

/**
 * The long side of one we *send*. Smaller on purpose: it is inline in a stanza
 * that lands in every recipient's message store for ever, and XEP-0264's own
 * examples are this size. At 160px a WebP is a few kilobytes; at 320 it is
 * four times that for a picture nobody looks at closely until they open it.
 */
export const WIRE_MAX = 160;

/** What `file.tcl`'s `thumb_max_bytes` will accept from us. */
export const WIRE_MAX_BYTES = 65536;

/**
 * The long side of the tiny PNG beside the wire thumbnail: Telegram's
 * stripped-thumbnail size, which a receiver draws blurred at the bubble's
 * size before the picture is in. libtacky takes up to 64 px and 8 KiB
 * (`thumb_png_parts`), but sends one in the clear beside a `file_never_plain`
 * share only at 32 px and 2 KiB at most (`thumb_tiny_parts`), so one tiny PNG
 * serves Dino (interop #66) and that share alike.
 */
export const PNG_MAX = 32;

/** The most bytes that PNG may be: about a kilobyte, well under libtacky's 2 KiB. */
export const PNG_MAX_BYTES = 1536;

/**
 * An attachment's inline thumbnail as a row may draw it, or '' for none:
 * only a `data:image/…` URI, which is all Tacky ever hands over (the `cid:`
 * of the same stanza, never a remote address, `message.tcl`). Anything else
 * -- an `http(s):` address from the mock or an older backend, a `javascript:`
 * from nowhere good -- is dropped before it reaches an `<img src>` or a
 * `poster`.
 */
export function inlineThumb(thumb: string | undefined): string {
    return thumb && /^data:image\//i.test(thumb) ? thumb : '';
}

export interface Thumb {
    /** An object URL for the image a row should draw. */
    src: string;
    /** The image `src` points at: the scaled one, or the original itself. */
    blob: Blob;
    /** The **original's** size, so a row reserves the right box before paint. */
    width: number;
    height: number;
    /** True when `src` is the original: small enough already, or animated. */
    original: boolean;
}

export interface WireThumb {
    /** `data:image/jpeg;base64,...` (PNG when the picture has transparency), ready for `message send_file -thumb`. */
    dataUrl: string;
    /** The **thumbnail's** own size, which is what XEP-0264's attributes mean. */
    width: number;
    height: number;
    /**
     * A second, tiny `data:image/png;base64,...` of the same picture (32 px,
     * about a kilobyte), for `send_file -thumb-png`, or '' for none. libtacky
     * names it first in the share (Dino 0.5 draws only a PNG `data:`
     * thumbnail, interop #66), and it is the only thumbnail a
     * `file_never_plain` share in the clear carries.
     */
    png?: string;
}

/**
 * Scale to fit a box without growing anything. The same arithmetic as
 * `file.tcl`'s `fit_within`, including its refusal to upscale.
 */
export function fitWithin(width: number, height: number, max: number): [number, number] {
    const longest = Math.max(width, height);
    if (longest <= max || longest === 0) return [width, height];
    const scale = max / longest;
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/**
 * Whether an image moves, from its header alone.
 *
 * It decides only whether the *local* thumbnail may be a still: a chat client
 * that quietly stops playing GIFs is a bug nobody reports and everybody
 * notices. A wire thumbnail is a preview and is always a still, so this does
 * not apply to it.
 */
export async function isAnimated(blob: Blob): Promise<boolean> {
    if (blob.type === 'image/gif' || blob.type === 'image/apng') return true;
    if (blob.type !== 'image/webp') return false;
    // RIFF....WEBPVP8X then chunks; an animated file says so in the VP8X
    // flags (bit 1 of byte 20) and carries an `ANIM` chunk, which an ICC
    // profile (`ICCP`, before it) can push past the first few dozen bytes:
    // read by the flag, the chunk only for a header too short to have one.
    const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    const text = String.fromCharCode(...head);
    if (!text.startsWith('RIFF') || text.slice(8, 12) !== 'WEBP') return false;
    if (text.slice(12, 16) === 'VP8X' && head.length > 20) return (head[20]! & 0x02) !== 0 || text.includes('ANIM');
    return text.includes('ANIM');
}

/**
 * The most pixels a picture may have to be decoded at all: a small file
 * can declare a huge canvas (a decompression bomb) whose decode the
 * engine pays in full before anything is scaled. 50 megapixels is past
 * any camera a phone carries.
 */
export const MAX_PIXELS = 50_000_000;

/** How much of a file is read for a JPEG's frame header (its EXIF and other segments come first). */
const HEADER_BYTES = 1 << 20;

/**
 * A picture's size from its header alone, or null when the format is not
 * one read here (PNG, JPEG, WebP, GIF) or the header is not found.
 */
export async function imageSize(blob: Blob): Promise<{ width: number; height: number } | null> {
    return imageSizeOf(new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer()));
}

/** `imageSize` over bytes already at hand (a `data:` URI's, decoded). */
export function imageSizeOf(b: Uint8Array): { width: number; height: number } | null {
    const at = (i: number) => b[i] ?? 0;
    const be16 = (i: number) => (at(i) << 8) | at(i + 1);
    const le16 = (i: number) => at(i) | (at(i + 1) << 8);
    const le24 = (i: number) => at(i) | (at(i + 1) << 8) | (at(i + 2) << 16);
    const be32 = (i: number) => ((at(i) << 24) >>> 0) + (at(i + 1) << 16) + (at(i + 2) << 8) + at(i + 3);
    const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
    // PNG: the signature, then IHDR first.
    if (at(0) === 0x89 && ascii(1, 3) === 'PNG' && ascii(12, 4) === 'IHDR') return { width: be32(16), height: be32(20) };
    // GIF: the logical screen.
    if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return { width: le16(6), height: le16(8) };
    // WebP: the first chunk.
    if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
        const chunk = ascii(12, 4);
        if (chunk === 'VP8X') return { width: le24(24) + 1, height: le24(27) + 1 };
        if (chunk === 'VP8L' && at(20) === 0x2f) {
            return { width: 1 + (((at(22) & 0x3f) << 8) | at(21)), height: 1 + (((at(24) & 0x0f) << 10) | (at(23) << 2) | ((at(22) & 0xc0) >> 6)) };
        }
        if (chunk === 'VP8 ' && at(23) === 0x9d && at(24) === 0x01 && at(25) === 0x2a) return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
        return null;
    }
    // JPEG: the segments up to the first start of frame.
    if (at(0) === 0xff && at(1) === 0xd8) {
        let i = 2;
        while (i + 3 < b.length) {
            if (at(i) !== 0xff) return null;
            const m = at(i + 1);
            if (m === 0xff) {
                i += 1;
                continue;
            }
            // Markers without a length: TEM, RST0-7.
            if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
                i += 2;
                continue;
            }
            if (m === 0xd9 || m === 0xda) return null;
            // SOF0-15 but DHT (C4), JPG (C8) and DAC (CC).
            if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
                if (i + 8 >= b.length) return null;
                return { width: be16(i + 7), height: be16(i + 5) };
            }
            i += 2 + be16(i + 2);
        }
        return null;
    }
    return null;
}

/** Whether a picture's header declares more than `MAX_PIXELS`; an unread header is not refused here. */
export async function tooManyPixels(blob: Blob, max = MAX_PIXELS): Promise<boolean> {
    try {
        const size = await imageSize(blob);
        return !!size && size.width * size.height > max;
    } catch {
        return false;
    }
}

/**
 * How many full-size decodes run at once, page-wide. Each holds the whole
 * bitmap (a 12-megapixel photo is 48 MB) until it is scaled and closed, and
 * a chat opened on a page of photos would start one per row together: on
 * an iPhone, whose tab shares one memory budget with the backend's worker,
 * that peak gets the tab killed. The rest wait their turn; a row shows its box meanwhile.
 */
export const DECODES_AT_ONCE = 2;

let decoding = 0;
const waiting: Array<() => void> = [];

/** Run `fn` as one of at most DECODES_AT_ONCE full decodes. */
async function decodeSlot<T>(fn: () => Promise<T>, onSlot?: () => void): Promise<T> {
    if (decoding >= DECODES_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
    else decoding++;
    onSlot?.();
    try {
        return await fn();
    } finally {
        // The slot passes straight to the next waiter, or is given back.
        const next = waiting.shift();
        if (next) next();
        else decoding--;
    }
}

interface Scaled {
    blob: Blob;
    /** The scaled size. */
    width: number;
    height: number;
    /** The size it was decoded at. */
    naturalWidth: number;
    naturalHeight: number;
    /** True when `blob` is the input untouched. */
    original: boolean;
}

/**
 * Decode once, scale, re-encode. `null` when the browser has not got the two
 * APIs this needs, or the bytes are not an image it will read.
 *
 * The full decode is transient by design: it exists to produce the small one
 * and is closed before this returns, which is the whole point of doing it.
 */
async function scaleImage(blob: Blob, max: number, keepOriginal: boolean, wire = false, onSlot?: () => void): Promise<Scaled | null> {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
    // Never decoded past the pixel budget.
    if (await tooManyPixels(blob)) return null;
    return decodeSlot(() => scaleDecoded(blob, max, keepOriginal, wire), onSlot);
}

async function scaleDecoded(blob: Blob, max: number, keepOriginal: boolean, wire: boolean): Promise<Scaled | null> {
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(blob);
    } catch {
        return null;
    }
    const naturalWidth = bitmap.width;
    const naturalHeight = bitmap.height;
    const base = { naturalWidth, naturalHeight };
    const untouched = { blob, width: naturalWidth, height: naturalHeight, original: true, ...base };
    try {
        const [width, height] = fitWithin(naturalWidth, naturalHeight, max);
        if (keepOriginal && (width === naturalWidth || (await isAnimated(blob)))) return untouched;
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return untouched;
        ctx.drawImage(bitmap, 0, 0, width, height);
        // WebP at this size is a fraction of the PNG taco writes, and every
        // browser with OffscreenCanvas can encode it: the one a row draws.
        // The one on the wire is what every receiver decodes (wireType).
        const small = await canvas.convertToBlob(wire ? wireType(ctx, width, height) : { type: 'image/webp', quality: 0.82 });
        return { blob: small, width, height, original: false, ...base };
    } catch {
        return untouched;
    } finally {
        bitmap.close();
    }
}

/**
 * The format of a thumbnail that goes in a stanza: JPEG, or PNG when the
 * picture has any transparency (JPEG would paint it black). Not WebP: Dino
 * 0.5 refuses a WebP `data:` thumbnail as an unsupported type and draws a
 * bare download button; JPEG and PNG are what
 * gdk-pixbuf, Android's BitmapFactory, Pillow and every browser read.
 * Receivers here still take WebP. A context that cannot read its pixels
 * back is taken as opaque.
 */
export function wireType(ctx: unknown, width: number, height: number): { type: string; quality?: number } {
    const read = (ctx as { getImageData?: (x: number, y: number, w: number, h: number) => { data: ArrayLike<number> } }).getImageData;
    if (typeof read === 'function') {
        try {
            const px = read.call(ctx, 0, 0, width, height).data;
            for (let i = 3; i < px.length; i += 4) {
                if (px[i]! < 255) return { type: 'image/png' };
            }
        } catch {
            /* a tainted or lost canvas: opaque */
        }
    }
    return { type: 'image/jpeg', quality: 0.8 };
}

/**
 * A thumbnail for a row to draw, or `null` if one cannot be made.
 *
 * `null` is not a failure to report: it means "draw the original", which is
 * what every path here falls back to -- an image already small enough, an
 * animation, a browser without `OffscreenCanvas`, or bytes the decoder will
 * not read (in which case the row shows a broken image, exactly as it would
 * have without this).
 */
export async function thumbnail(blob: Blob, max = THUMB_MAX, onSlot?: () => void): Promise<Thumb | null> {
    const scaled = await scaleImage(blob, max, true, false, onSlot);
    if (!scaled) return null;
    return {
        src: URL.createObjectURL(scaled.blob),
        blob: scaled.blob,
        width: scaled.naturalWidth,
        height: scaled.naturalHeight,
        original: scaled.original,
    };
}

/**
 * The XEP-0264 thumbnail to send with a share, or `null` for no thumbnail.
 *
 * Always a still and always re-encoded, even for an image already small: what
 * goes on the wire should be the one size and one format the recipient was
 * promised, not whatever the sender happened to pick.
 */
export async function wireThumbnail(blob: Blob, max = WIRE_MAX): Promise<WireThumb | null> {
    const scaled = await scaleImage(blob, max, false, true);
    if (!scaled) return null;
    const bytes = new Uint8Array(await scaled.blob.arrayBuffer());
    // Refused rather than sent and dropped at the far end: `file.tcl` caps
    // what it will take, and a thumbnail past that cap is a wasted round trip
    // for every recipient.
    if (bytes.byteLength > WIRE_MAX_BYTES) return null;
    return {
        dataUrl: `data:${scaled.blob.type};base64,${base64(bytes)}`,
        width: scaled.width,
        height: scaled.height,
        png: await smallPng(scaled.blob),
    };
}

function base64(bytes: Uint8Array): string {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary);
}

/**
 * The tiny PNG of a wire thumbnail, as a `data:` URI, or '' when it cannot be
 * made within `PNG_MAX_BYTES`. Decoded from the small thumbnail, never the
 * original, and posterised to 16 levels a channel so a photo's noise does not
 * defeat the PNG's compression (it is drawn blurred, which hides the bands);
 * a smaller side is tried when it is still too big.
 */
export async function smallPng(thumb: Blob): Promise<string> {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return '';
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(thumb);
    } catch {
        return '';
    }
    try {
        for (const max of [PNG_MAX, 24, 20, 16]) {
            const [width, height] = fitWithin(bitmap.width, bitmap.height, max);
            const canvas = new OffscreenCanvas(width, height);
            const ctx = canvas.getContext('2d');
            if (!ctx) return '';
            ctx.drawImage(bitmap, 0, 0, width, height);
            try {
                const img = ctx.getImageData(0, 0, width, height);
                const px = img.data;
                for (let i = 0; i < px.length; i += 4) {
                    px[i] = px[i]! & 0xf0;
                    px[i + 1] = px[i + 1]! & 0xf0;
                    px[i + 2] = px[i + 2]! & 0xf0;
                }
                ctx.putImageData(img, 0, 0);
            } catch {
                /* a canvas that cannot be read back: encoded as drawn */
            }
            const png = await canvas.convertToBlob({ type: 'image/png' });
            if (png.type !== 'image/png') return '';
            const bytes = new Uint8Array(await png.arrayBuffer());
            if (bytes.byteLength <= PNG_MAX_BYTES) return `data:image/png;base64,${base64(bytes)}`;
        }
        return '';
    } catch {
        return '';
    } finally {
        bitmap.close();
    }
}

/** One frame of a video, drawn through a `<video>` and a canvas. */
interface Frame {
    blob: Blob;
    /** The frame's scaled size. */
    width: number;
    height: number;
    /** The video's own size. */
    naturalWidth: number;
    naturalHeight: number;
    /** The video's length, in milliseconds; 0 when the browser did not say. */
    durationMs: number;
}

/** How long a poster may take before the row goes on without one. */
const FRAME_TIMEOUT_MS = 8000;

/** How long the poster waits for its seek a little way in before it keeps the first frame. */
const SEEK_WAIT_MS = 1500;

/**
 * Decode a video far enough to draw one frame, scaled. Needs a document: a
 * `<video>` element is the only decoder a page has, so this runs on the
 * page, not in a worker. `null` when there is no document, the bytes are not
 * a video the browser plays, or the decode takes too long.
 *
 * The frame is taken a little way in rather than at zero: the first frame
 * of a recording is often black, or a fade.
 */
async function videoFrame(blob: Blob, max: number, type = 'image/webp'): Promise<Frame | null> {
    if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') return null;
    return decodeSlot(() => decodeFrame(blob, max, type));
}

async function decodeFrame(blob: Blob, max: number, type: string): Promise<Frame | null> {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), FRAME_TIMEOUT_MS);
    });
    /**
     * Settles whichever wait the decode is in, for the teardown: a decode
     * the timeout outran is not left pending with its element gone, nor is
     * a late `error` from the emptied `src` its only way out.
     */
    let abandon: () => void = () => {};
    const work = (async (): Promise<Frame | null> => {
        await new Promise<void>((resolve, reject) => {
            abandon = () => reject(new Error('the frame took too long'));
            video.onloadeddata = () => resolve();
            video.onerror = () => reject(new Error('not a video the browser plays'));
            video.src = url;
        });
        const durationMs = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0;
        const naturalWidth = video.videoWidth;
        const naturalHeight = video.videoHeight;
        if (!naturalWidth || !naturalHeight) return null;
        const [width, height] = fitWithin(naturalWidth, naturalHeight, max);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        // The frame in hand first: a seek that fails leaves the poster at it.
        ctx.drawImage(video, 0, 0, width, height);
        if (video.duration > 0.6) {
            /*
             * The seek may fail, and fails for good: WebKitGTK over
             * GStreamer's faad or NVDEC answers it with a decode error on
             * an ordinary 720p phone clip, after `loadeddata`. Waited for
             * only until then (or SEEK_WAIT_MS), so the row turns into its
             * player as soon as the bytes are in, not after the 8 s
             * timeout with its button greyed out.
             */
            const seeked = await new Promise<boolean>((resolve) => {
                const stop = setTimeout(() => resolve(false), SEEK_WAIT_MS);
                const end = (ok: boolean) => {
                    clearTimeout(stop);
                    resolve(ok);
                };
                abandon = () => end(false);
                video.onseeked = () => end(true);
                video.onerror = () => end(false);
                video.currentTime = Math.min(0.5, video.duration / 3);
            });
            if (seeked && !video.error) ctx.drawImage(video, 0, 0, width, height);
        }
        const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, type === 'image/jpeg' ? 0.8 : 0.82));
        if (!small) return null;
        return { blob: small, width, height, naturalWidth, naturalHeight, durationMs };
    })();
    // The catch sits on the decode itself, not on the race: when the timeout
    // wins, `work` is still pending, and the rejection `abandon` gives it
    // (or a late `error` from the element) would otherwise have nobody
    // listening -- an unhandled rejection in the page.
    const settled = work.catch(() => null);
    try {
        return await Promise.race([settled, timeout]);
    } finally {
        clearTimeout(timer);
        // The decode ends here whether it did or not: its wait is rejected
        // (a no-op once resolved) and the handlers go, so nothing the torn
        // down element fires later reaches a closure.
        abandon();
        video.onloadeddata = null;
        video.onerror = null;
        video.onseeked = null;
        video.removeAttribute('src');
        try {
            video.load();
        } catch {
            /* a video that never loaded */
        }
        URL.revokeObjectURL(url);
    }
}

/**
 * The poster a row draws for a downloaded video, or `null` for none: a frame
 * scaled like an image's thumbnail, with the video's own size beside it so
 * the row reserves the right box.
 */
export async function videoPoster(blob: Blob, max = THUMB_MAX): Promise<Thumb | null> {
    const frame = await videoFrame(blob, max);
    if (!frame) return null;
    return {
        src: URL.createObjectURL(frame.blob),
        blob: frame.blob,
        width: frame.naturalWidth,
        height: frame.naturalHeight,
        original: false,
    };
}

/** A wire thumbnail with the clip's length beside it. */
export interface WireVideoThumb extends WireThumb {
    durationMs: number;
}

/**
 * The XEP-0264 thumbnail to send with a video, and its length for the
 * XEP-0446 <length/>: one frame, as `wireThumbnail` makes one of a picture.
 * `null` for no thumbnail, in which case the recipient draws a play glyph.
 */
export async function wireVideoThumbnail(blob: Blob, max = WIRE_MAX): Promise<WireVideoThumb | null> {
    const frame = await videoFrame(blob, max, 'image/jpeg');
    if (!frame) return null;
    const bytes = new Uint8Array(await frame.blob.arrayBuffer());
    if (bytes.byteLength > WIRE_MAX_BYTES) return null;
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return {
        dataUrl: `data:${frame.blob.type};base64,${btoa(binary)}`,
        width: frame.width,
        height: frame.height,
        png: await smallPng(frame.blob),
        durationMs: frame.durationMs,
    };
}
