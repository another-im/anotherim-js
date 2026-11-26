import type { TackyApi } from '../protocol/api.js';
import type { MsgKey } from '../protocol/message-key.js';
import type { Mention } from '../protocol/generated/api.js';
import { httpPut, type Progress } from '../protocol/http.js';
import { aesgcmUrl, encryptMedia, type MediaSecret } from '../protocol/media.js';
import { slotHeaders, type UploadSlot } from '../protocol/model.js';
import { wireThumbnail, wireVideoThumbnail, type WireThumb } from '../protocol/thumbs.js';

/**
 * One file on its way out, while the page is the thing carrying it.
 *
 * It exists only until `message send_file` is called: from that moment the
 * backend has a row for it and the chat shows the real message. Before that
 * there is nothing in the history to attach progress to, so the view draws
 * these instead -- which is also what keeps a send feeling immediate, since
 * the upload is now the slow part and it happens before the message exists.
 */
export interface PendingUpload {
    /** Ours, not the backend's: this file has no timestamp yet. */
    id: string;
    /**
     * The public url, once the bytes are up.
     *
     * What lets the real message row take over from this one without a gap:
     * the `message <New>` that replaces it is the one whose attachment quotes
     * this url, and until that arrives there is still nothing else to draw.
     */
    url: string;
    /**
     * The path the bytes were handed to the backend under, when the backend
     * carries them (a direct transfer, JINGLE-FT.md §3.2): the row that
     * replaces this one is the `message <New>` whose attachment names it.
     * Absent or '' for an upload the page makes itself.
     */
    path?: string;
    chat: string;
    name: string;
    size: number;
    mime: string;
    /**
     * An object URL for an image, so the bubble shows the picture at once:
     * the same scaled copy (`thumbnail`) the sent row will draw, so the two
     * bubbles are one size and the hand-over does not move anything. ''
     * until it is made, and for anything that is not a picture.
     */
    preview: string;
    /** The picture's own size, for the box the preview is drawn in; 0 while unknown. */
    width?: number;
    height?: number;
    /**
     * The backend's row for it has arrived (its attachment quotes `url`):
     * the page's row goes as soon as that row can draw the picture too.
     */
    landed?: boolean;
    loaded: number;
    total: number;
    /** Set when it failed; the row then offers to dismiss it. */
    error: string;
    /** The words going under the file as its caption (libtacky 1.1.5), drawn under the pending row too. */
    caption?: string;
}

/**
 * Our own picture as the page drew it while it was going up: the scaled copy
 * of `thumbnail` and the original's size. Handed from the page's row to the
 * backend's (by the path it was sent from) and then to the attachment once
 * its url lands, so the one picture is drawn throughout and never fetched.
 */
export interface LocalShot {
    src: string;
    width: number;
    height: number;
}

export interface UploadHooks {
    onProgress?: (p: Progress) => void;
    signal?: AbortSignal;
    /** A recorded note: sent as one, with its length (ms). */
    kind?: 'voice' | 'video_note';
    duration?: number;
    /**
     * The bytes are up, before the message is sent: `sent` is what went up
     * (the ciphertext of an encrypted share), so the page can draw our own
     * row from what it already holds rather than download it again.
     */
    onUploaded?: (url: string, sent: Blob | ArrayBuffer) => void;
    /** A video note's size in pixels (XEP-0446 <width/>, <height/>). */
    width?: number;
    height?: number;
    /** Sent quietly (https://ns.another.im/silent/0). */
    silent?: boolean;
    /** Scheduled for then, microseconds (https://ns.another.im/schedule/0). */
    at?: number;
    /** A GIF: sent with `send_file -animation 1` (state/gifs.ts). */
    animation?: boolean;
    /**
     * The chat is behind a gateway (`gatewayFor`): its slot may be the
     * gateway's, and a PUT there that failed is tried once more in the
     * account's own service (`upload_slot -own`, libtacky 1.2.14).
     */
    gateway?: boolean;
    /** Words under the file (`send_file -caption`, libtacky 1.1.5), and the message it answers. */
    caption?: string;
    replyTo?: MsgKey;
    mentions?: Mention[];
}

/** How a recorded note is marked on its way out, and again on a retry. */
export interface NoteMark {
    kind: 'voice' | 'video_note';
    duration: number;
    width?: number;
    height?: number;
}

/**
 * Ask for a slot, encrypt if the chat says so, PUT, and hand the URL back to
 * the backend to send.
 *
 * The division of labour is the whole design (see `messageUploadSlot`): every
 * step that is XMPP belongs to taco and every step that is HTTP or crypto
 * belongs here, because a browser has both and the backend would have to
 * carry an implementation of each into a wasm heap to do it instead.
 *
 * Nothing about the *message* is decided here. What kind of stanza a share is,
 * whether its URL rides in an OOB element or inside an OMEMO body, what the
 * stored row looks like and every status after it are the backend's, exactly
 * as they are for a desktop client that passed a path.
 *
 * @returns the url the message will quote, which is how the caller recognises
 *   the row that replaces its own.
 */
export async function uploadAndSend(
    api: TackyApi,
    acc: string,
    chat: string,
    file: File,
    hooks: UploadHooks = {},
): Promise<string> {
    const { url, thumb, mime, durationMs, sent, hash } = await uploadOnly(api, acc, chat, file, hooks);
    hooks.onUploaded?.(url, sent);
    // A scheduled one answers: its refusal rejects this (the audit of 2026-10-26, finding 8).
    const answer = api.messageSendFile(acc, chat, {
        url,
        hash,
        caption: hooks.caption,
        replyTo: hooks.replyTo,
        mentions: hooks.mentions,
        name: file.name,
        size: file.size,
        mime,
        thumb: thumb?.dataUrl,
        thumbWidth: thumb?.width,
        thumbHeight: thumb?.height,
        kind: hooks.kind,
        // A clip's length read off its bytes while making its poster, unless
        // the caller measured one (a voice note's recorder did).
        duration: hooks.duration || durationMs || undefined,
        width: hooks.width,
        height: hooks.height,
        silent: hooks.silent,
        at: hooks.at,
        animation: hooks.animation,
    });
    if (answer) await answer;
    return url;
}

/**
 * The upload alone, for a row the backend already holds (JINGLE-FT.md,
 * "Stream J"): a direct transfer that failed comes back as `message
 * <UploadNeeded>`, the bytes go up exactly as a fresh send's would, and the
 * url is handed back with `message uploaded` rather than as a new message.
 * The thumbnail is left out: the row's attachment already carries what the
 * sender chose to show.
 */
export async function uploadForRow(
    api: TackyApi,
    acc: string,
    chat: string,
    file: File,
    hooks: UploadHooks = {},
): Promise<string> {
    const { url, sent } = await uploadOnly(api, acc, chat, file, hooks);
    hooks.onUploaded?.(url, sent);
    return url;
}

/**
 * The thumbnail and length of a file the backend will upload itself, from a
 * path (`Transport.hostUploads`): made here as for the page's own upload,
 * since thumbnails are the host's job. Whether it goes out is the backend's
 * call -- an OMEMO share carries no SIMS, so the picture stays on our row.
 */
export async function shareExtras(file: File): Promise<{ thumb: WireThumb | null; durationMs: number }> {
    const mime = file.type || '';
    if (mime.startsWith('image/')) return { thumb: await wireThumbnail(file), durationMs: 0 };
    if (mime.startsWith('video/')) {
        const frame = await wireVideoThumbnail(file);
        return {
            thumb: frame ? { dataUrl: frame.dataUrl, width: frame.width, height: frame.height } : null,
            durationMs: frame?.durationMs ?? 0,
        };
    }
    return { thumb: null, durationMs: 0 };
}

export async function uploadOnly(
    api: TackyApi,
    acc: string,
    chat: string,
    file: File,
    hooks: UploadHooks,
): Promise<{ url: string; mime: string; thumb: WireThumb | null; durationMs: number; sent: Blob | ArrayBuffer; hash: string }> {
    const mime = file.type || 'application/octet-stream';
    // A scheduled file's slot is the account's own service, never a gateway's,
    // which would hold it in memory until it goes (libtacky 1.2.11).
    const slot = await api.messageUploadSlot(acc, chat, { name: file.name, size: file.size, mime }, { at: hooks.at });

    /*
     * The XEP-0264 thumbnail, and only when the share is going out in the
     * clear. For an encrypted one the backend emits no SIMS at all, because
     * every part of that envelope would sit outside the encryption -- and a
     * thumbnail in the clear is a preview of the picture the reader asked us
     * to encrypt. Not made at all here, rather than made and dropped there.
     */
    let thumb: WireThumb | null = null;
    let durationMs = 0;
    if (!slot.encrypt && mime.startsWith('image/')) {
        thumb = await wireThumbnail(file);
    } else if (mime.startsWith('video/')) {
        // A video's poster frame goes as its thumbnail, in the clear only,
        // like a picture's; its length goes either way, since a number is
        // not a preview of the content.
        const frame = await wireVideoThumbnail(file);
        durationMs = frame?.durationMs ?? 0;
        if (!slot.encrypt && frame) thumb = { dataUrl: frame.dataUrl, width: frame.width, height: frame.height };
    }

    // The file's SHA-256 (XEP-0300), which libtacky 1.1.5 puts in the
    // share's metadata: anotherim-desktop takes a share, and shows an album,
    // only with a hash, and a file given by its url is not one libtacky can
    // read to hash itself. Of the plaintext, as the hash describes the file.
    const plain = await file.arrayBuffer();
    const hash = await sha256Base64(plain);

    let used = slot;
    let up = await putInto(slot, file, plain, mime, hooks, acc);
    if (!up.ok) {
        /*
         * A PUT into a gateway's slot that failed (a front that refused the
         * body, the gateway down), not the user's cancel: once more in the
         * account's own service, encrypted as the chat's rules say, as
         * libtacky's own `file upload` falls back. A scheduled file's slot
         * was the account's already.
         */
        if (!hooks.gateway || hooks.at || hooks.signal?.aborted) throw up.error;
        used = await api.messageUploadSlot(acc, chat, { name: file.name, size: file.size, mime }, { own: true });
        up = await putInto(used, file, plain, mime, hooks, acc);
        if (!up.ok) throw up.error;
        // A thumbnail is a preview in the clear: none for a share now encrypted.
        if (used.encrypt) thumb = null;
    }
    const { body, secret } = up;

    /*
     * The fragment carrying the key never leaves this page except inside the
     * OMEMO body the backend is about to build, because a fragment is not sent
     * to a server -- which is what makes an `aesgcm://` URL safe to treat as
     * an address at all.
     *
     * `size` stays the plaintext size: it is what the reader is told the file
     * is, and the 16 bytes of GCM tag are not part of the file.
     */
    const url = secret ? aesgcmUrl(used.get_url, secret) : used.get_url;
    return { url, mime, thumb, durationMs, sent: body, hash };
}

type Put = { ok: true; body: Blob | ArrayBuffer; secret: MediaSecret | null } | { ok: false; error: unknown };

/** Encrypt into `slot` if it says so, and PUT there: the file itself in pieces, or its ciphertext. */
async function putInto(slot: UploadSlot, file: File, plain: ArrayBuffer, mime: string, hooks: UploadHooks, acc: string): Promise<Put> {
    let body: Blob | ArrayBuffer = file;
    let secret: MediaSecret | null = null;
    if (slot.encrypt) {
        const encrypted = await encryptMedia(plain);
        body = encrypted.bytes;
        secret = encrypted;
    }
    try {
        await httpPut(slot.put_url, body, {
            // The slot's own headers first: a server that asked for an
            // Authorization must get the one it named, and the content type is
            // ours to state either way.
            headers: {
                ...slotHeaders(slot),
                // The type libtacky asked the slot for (`content_type`, libtacky
                // 1.3.0) -- a server may refuse a PUT whose type is not the
                // slot's: application/octet-stream for a file encrypted for a
                // chat OMEMO or MLS seals, whose slot hides its name and type
                // (the user's ruling of 2026-11-27; the real ones ride inside
                // the envelope), the file's own type otherwise. An older
                // libtacky's slot was always the file's type.
                'Content-Type': slot.content_type || mime,
            },
            onProgress: hooks.onProgress,
            signal: hooks.signal,
            // The account's certificate answers, where the backend makes the PUT.
            acc,
        });
    } catch (error) {
        return { ok: false, error };
    }
    return { ok: true, body, secret };
}

/** SHA-256 of `bytes`, base64, as XEP-0300 writes a hash; '' where WebCrypto is not to be had (a page not served securely). */
export async function sha256Base64(bytes: ArrayBuffer): Promise<string> {
    try {
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        let bin = '';
        for (const b of digest) bin += String.fromCharCode(b);
        return btoa(bin);
    } catch {
        return '';
    }
}
