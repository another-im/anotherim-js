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
 * An attachment's inline thumbnail as a row may draw it, or '' for none:
 * only a `data:image/…` URI, which is all Tacky ever hands over (the `cid:`
 * of the same stanza, never a remote address, `message.tcl`). Anything else
 * -- an `http(s):` address from the mock or an older backend, a `javascript:`
 * from nowhere good -- is dropped before it reaches an `<img src>` or a
 * `poster` (review 2026-09-28, L1).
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
    /** `data:image/webp;base64,...`, ready for `message send_file -thumb`. */
    dataUrl: string;
    /** The **thumbnail's** own size, which is what XEP-0264's attributes mean. */
    width: number;
    height: number;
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
    // RIFF....WEBPVP8X then chunks; an animated file carries an `ANIM` one,
    // always within the first few dozen bytes.
    const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    const text = String.fromCharCode(...head);
    return text.startsWith('RIFF') && text.includes('WEBP') && text.includes('ANIM');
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
async function scaleImage(blob: Blob, max: number, keepOriginal: boolean): Promise<Scaled | null> {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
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
        // browser with OffscreenCanvas can encode it.
        const small = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
        return { blob: small, width, height, original: false, ...base };
    } catch {
        return untouched;
    } finally {
        bitmap.close();
    }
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
export async function thumbnail(blob: Blob, max = THUMB_MAX): Promise<Thumb | null> {
    const scaled = await scaleImage(blob, max, true);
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
    const scaled = await scaleImage(blob, max, false);
    if (!scaled) return null;
    const bytes = new Uint8Array(await scaled.blob.arrayBuffer());
    // Refused rather than sent and dropped at the far end: `file.tcl` caps
    // what it will take, and a thumbnail past that cap is a wasted round trip
    // for every recipient.
    if (bytes.byteLength > WIRE_MAX_BYTES) return null;
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return {
        dataUrl: `data:${scaled.blob.type};base64,${btoa(binary)}`,
        width: scaled.width,
        height: scaled.height,
    };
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

/**
 * Decode a video far enough to draw one frame, scaled. Needs a document: a
 * `<video>` element is the only decoder a page has, so this runs on the
 * page, not in a worker. `null` when there is no document, the bytes are not
 * a video the browser plays, or the decode takes too long.
 *
 * The frame is taken a little way in rather than at zero: the first frame
 * of a recording is often black, or a fade.
 */
async function videoFrame(blob: Blob, max: number): Promise<Frame | null> {
    if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') return null;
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
        if (video.duration > 0.6) {
            await new Promise<void>((resolve, reject) => {
                abandon = () => reject(new Error('the frame took too long'));
                video.onseeked = () => resolve();
                video.currentTime = Math.min(0.5, video.duration / 3);
            });
        }
        const naturalWidth = video.videoWidth;
        const naturalHeight = video.videoHeight;
        if (!naturalWidth || !naturalHeight) return null;
        const [width, height] = fitWithin(naturalWidth, naturalHeight, max);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, width, height);
        const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
        if (!small) return null;
        return { blob: small, width, height, naturalWidth, naturalHeight, durationMs };
    })();
    // The catch sits on the decode itself, not on the race: when the timeout
    // wins, `work` is still pending, and the rejection `abandon` gives it
    // (or a late `error` from the element) would otherwise have nobody
    // listening -- an unhandled rejection in the page (review 2026-09-28, M2).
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
    const frame = await videoFrame(blob, max);
    if (!frame) return null;
    const bytes = new Uint8Array(await frame.blob.arrayBuffer());
    if (bytes.byteLength > WIRE_MAX_BYTES) return null;
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return {
        dataUrl: `data:${frame.blob.type};base64,${btoa(binary)}`,
        width: frame.width,
        height: frame.height,
        durationMs: frame.durationMs,
    };
}
