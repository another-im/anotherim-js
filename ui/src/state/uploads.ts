import type { TackyApi } from '../protocol/api.js';
import type { MsgKey } from '../protocol/message-key.js';
import type { Mention } from '../protocol/generated/api.js';
import { httpPut, type Progress } from '../protocol/http.js';
import { aesgcmUrl, encryptMedia, isAesgcmUrl, TAG_BYTES, type MediaSecret } from '../protocol/media.js';
import { messageAttachments, slotHeaders, type Message, type UploadSlot } from '../protocol/model.js';
import { wireThumbnail, wireVideoThumbnail, type WireThumb } from '../protocol/thumbs.js';
import { wireBool } from '../protocol/coerce.js';
import { fileSha256 } from '../protocol/sha256.js';
import { t } from '../i18n/index.js';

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
    /** The account it goes out from: another one may have the same chat. */
    acc?: string;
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
    /** The XEP-0201 thread it goes into: drawn in that thread's pane, not on the timeline. */
    thread?: string;
    /** The picture's own size, for the box the preview is drawn in; 0 while unknown. */
    width?: number;
    height?: number;
    /**
     * The backend's row for it has arrived (its attachment quotes `url`):
     * the page's row goes as soon as that row can draw the picture too.
     */
    landed?: boolean;
    /** The server's slot is waited for: no byte can move yet, so its ring spins and never says "Stalled". */
    waiting?: boolean;
    /** The account is not connected: nothing is asked of its server till it is, and the row says so. */
    offline?: boolean;
    loaded: number;
    total: number;
    /** Set when it failed; the row then offers to dismiss it. */
    error: string;
    /** The words going under the file as its caption, drawn under the pending row too. */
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
    /** The slot is there: the bytes go up from now. */
    onSlot?: (url: string) => void;
    /** A video note's size in pixels (XEP-0446 <width/>, <height/>). */
    width?: number;
    height?: number;
    /** Sent quietly (https://ns.another.im/silent/0). */
    silent?: boolean;
    /** A GIF: sent with `send_file -animation 1` (state/gifs.ts). */
    animation?: boolean;
    /**
     * The chat is behind a gateway (`gatewayFor`): its slot may be the
     * gateway's, and a PUT there that failed is tried once more in the
     * account's own service (`upload_slot -own`).
     */
    gateway?: boolean;
    /** The chat is Saved messages, the chat with oneself: its file goes to the account's own upload service. */
    saved?: boolean;
    /**
     * A tray's file put up ahead of Send (state/staging.ts): only into a
     * slot that encrypts. A slot in the clear is not PUT into
     * (`ClearBeforeSend`): such a file waits for Send (issue #259).
     */
    sealedOnly?: boolean;
    /**
     * The chat's files are not the page's to put up, a Megolm or a secret
     * chat's: into a slot that encrypts or not at all (`NotEncrypted`).
     */
    noClear?: boolean;
    /**
     * Asked right before a PUT in the clear, of a room: whether its messages
     * go in the clear, by libtacky's word at that moment (room-word.ts). No,
     * and nothing is put up (`NotEncrypted`).
     */
    mayClear?: () => Promise<boolean>;
    /**
     * How a sealed file's link is handed to libtacky (state/link-guard.ts):
     * false where it was not, the chat not encrypted any more (`NotEncrypted`).
     */
    handOver?: (call: () => void) => Promise<boolean>;
    /** What libtacky answered the send itself, once the bytes were up. */
    onSent?: (answer: Promise<unknown> | undefined) => void;
    /** Words under the file (`send_file -caption`), and the message it answers. */
    caption?: string;
    replyTo?: MsgKey;
    mentions?: Mention[];
    /** The XEP-0201 thread it goes into (a thread pane's send), and the one that branched from. */
    thread?: string;
    threadParent?: string;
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
    const send = () => {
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
            thumbPng: thumb?.png || undefined,
            kind: hooks.kind,
            // A clip's length read off its bytes while making its poster, unless
            // the caller measured one (a voice note's recorder did).
            duration: hooks.duration || durationMs || undefined,
            width: hooks.width,
            height: hooks.height,
            silent: hooks.silent,
            animation: hooks.animation,
            thread: hooks.thread,
            threadParent: hooks.threadParent,
        }, !!hooks.onSent);
        // In the same step: a refusal finds its hearer.
        hooks.onSent?.(answer);
    };
    if (!isAesgcmUrl(url)) send();
    else if (!(await hooks.handOver?.(send))) throw new NotEncrypted();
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
): Promise<{ url: string; as: UploadedAs }> {
    const { url, sent, hash } = await uploadOnly(api, acc, chat, file, hooks);
    hooks.onUploaded?.(url, sent);
    return { url, as: { size: file.size, hash } };
}

/** What went up for a row, before any encryption: a photo cleaned since the row was written is another file than it says. */
export interface UploadedAs {
    size: number;
    hash: string;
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
            thumb: frame ? { dataUrl: frame.dataUrl, width: frame.width, height: frame.height, png: frame.png } : null,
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
    // Saved messages' as any chat's, from the account's own upload service (#192):
    // one question that also says whether the file is encrypted.
    const slot = await api.messageUploadSlot(acc, chat, { name: file.name, size: file.size, mime }, hooks.saved ? { own: true } : {});
    if (hooks.sealedOnly && !slot.encrypt) throw new ClearBeforeSend();
    // Stopped while the slot was waited for (up to a minute, in a room that has not said how it is encrypted).
    if (hooks.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    hooks.onSlot?.(slot.get_url);

    /*
     * The XEP-0264 thumbnail, made whether the slot encrypts or not, as for
     * a file the backend uploads itself (`shareExtras`): which of it goes
     * where is libtacky's call. Inside an OMEMO 2 envelope the whole
     * thumbnail rides sealed; in a chat in the clear the share is plain and
     * carries it; beside an OMEMO 0.3 ciphertext none does.
     */
    let thumb: WireThumb | null = null;
    let durationMs = 0;
    if (mime.startsWith('image/')) {
        thumb = await wireThumbnail(file);
    } else if (mime.startsWith('video/')) {
        // A video's poster frame goes as its thumbnail, like a picture's,
        // with its length.
        const frame = await wireVideoThumbnail(file);
        durationMs = frame?.durationMs ?? 0;
        if (frame) thumb = { dataUrl: frame.dataUrl, width: frame.width, height: frame.height, png: frame.png };
    }

    // The file's SHA-256 (XEP-0300), which libtacky puts in the
    // share's metadata: anotherim-desktop takes a share, and shows an album,
    // only with a hash, and a file given by its url is not one libtacky can
    // read to hash itself. Of the plaintext, as the hash describes the file,
    // and of `file` as it goes, a photo cleaned by now (state/photo-out.ts).
    const hash = await fileSha256(file, hooks.signal);

    let used = slot;
    let up = await putInto(slot, file, mime, hooks, acc);
    if (!up.ok) {
        /*
         * A PUT into a gateway's slot that failed (a front that refused the
         * body, the gateway down), not the user's cancel: once more in the
         * account's own service, encrypted as the chat's rules say, as
         * libtacky's own `file upload` falls back.
         */
        if (!hooks.gateway || hooks.signal?.aborted) throw up.error;
        used = await api.messageUploadSlot(acc, chat, { name: file.name, size: file.size, mime }, { own: true });
        hooks.onSlot?.(used.get_url);
        up = await putInto(used, file, mime, hooks, acc);
        if (!up.ok) throw up.error;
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

/**
 * A file put up sealed for nobody in particular (a draft's,
 * state/draft-files.ts): the page's own slot and PUT, for a browser, whose
 * worker moves no file itself. Always encrypted, whatever any chat is; the
 * slot is the account's own service's, under a random name, and names no
 * chat. `onSlot` is told where the bytes go. Its `aesgcm://` link and the
 * file's SHA-256.
 */
export async function uploadSealed(api: TackyApi, acc: string, file: File, signal: AbortSignal, onSlot?: (url: string) => void): Promise<{ url: string; hash: string }> {
    const hash = await fileSha256(file, signal);
    const sealed = 'application/octet-stream';
    const slot = await api.wire.file.slot<UploadSlot>({ acc, name: hiddenSlotName(''), size: file.size + TAG_BYTES, mime: sealed });
    if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
    onSlot?.(slot.get_url);
    // Sealed by our word, never the slot's.
    const up = await putInto({ ...slot, encrypt: true, content_type: sealed }, file, sealed, { signal, sealedOnly: true, noClear: true }, acc);
    if (!up.ok) throw up.error;
    if (!up.secret) throw new NotEncrypted();
    return { url: aesgcmUrl(slot.get_url, up.secret), hash };
}

/** How long the page's PUT may move no byte before it is given up (libtacky's TIMEOUT_MS). */
export const PUT_STALL_MS = 60_000;
let putStallMs = PUT_STALL_MS;
/** The tests' seam: a stall counted in `ms` (PUT_STALL_MS again with none). */
export function putStallForTest(ms = PUT_STALL_MS): void {
    putStallMs = ms;
}

type Put = { ok: true; body: Blob | ArrayBuffer; secret: MediaSecret | null } | { ok: false; error: unknown };

/**
 * A file put up ahead of Send whose chat's files go in the clear now: it is
 * not put up before Send, and its question if one is asked there (issue #259).
 */
export class ClearBeforeSend extends Error {
    override name = 'ClearBeforeSend';
    constructor() {
        super('the file goes up in the clear: it waits for Send');
    }
}

/** A file of an encrypted chat the server would have got in the clear: nothing was put up. */
export class NotEncrypted extends Error {
    override name = 'NotEncrypted';
    constructor() {
        super(t('Could not encrypt'));
    }
}

/** Encrypt into `slot` if it says so, and PUT there: the file itself in pieces, or its ciphertext. */
async function putInto(slot: UploadSlot, file: File, mime: string, hooks: UploadHooks, acc: string): Promise<Put> {
    // Thrown, not a failed PUT: a gateway's slot in the clear is not tried again in our own.
    if (hooks.sealedOnly && !slot.encrypt) throw new ClearBeforeSend();
    if (!slot.encrypt && (hooks.noClear || (hooks.mayClear && !(await hooks.mayClear())))) throw new NotEncrypted();
    let body: Blob | ArrayBuffer = file;
    let secret: MediaSecret | null = null;
    if (slot.encrypt) {
        // Read here and let go: only its ciphertext stays while it goes up.
        const encrypted = await encryptMedia(await file.arrayBuffer());
        body = encrypted.bytes;
        secret = encrypted;
    }
    /*
     * A PUT that moves no byte for PUT_STALL_MS is given up as libtacky
     * gives up its own (file.tcl's watch, `timeout`): a front that holds
     * the body unread (the gateway's queue of PUTs, a proxy that buffers)
     * would otherwise leave the row at 0% for as long as the tab is open.
     * Not the user's cancel: a gateway's slot that stalled goes to the
     * account's own service once, as any failed PUT there does.
     */
    const stall = new AbortController();
    const onAbort = () => stall.abort(hooks.signal?.reason);
    hooks.signal?.addEventListener('abort', onAbort, { once: true });
    if (hooks.signal?.aborted) stall.abort(hooks.signal.reason);
    let stalled = false;
    let watch: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
        clearTimeout(watch);
        watch = setTimeout(() => {
            stalled = true;
            stall.abort();
        }, putStallMs);
    };
    arm();
    try {
        await httpPut(slot.put_url, body, {
            // The slot's own headers first: a server that asked for an
            // Authorization must get the one it named, and the content type is
            // ours to state either way.
            headers: {
                ...slotHeaders(slot),
                // The type libtacky asked the slot for (`content_type`)
                // -- a server may refuse a PUT whose type is not the
                // slot's: application/octet-stream for a file encrypted for a
                // chat OMEMO seals, whose slot hides its name and type
                // (the real ones ride inside
                // the envelope), the file's own type otherwise. An older
                // libtacky's slot was always the file's type.
                'Content-Type': slot.content_type || mime,
            },
            onProgress: (p) => {
                arm();
                hooks.onProgress?.(p);
            },
            signal: stall.signal,
            // The account's certificate answers, where the backend makes the PUT.
            acc,
        });
    } catch (error) {
        // libtacky's word for it, which the row says as "The upload stalled".
        return { ok: false, error: stalled ? new Error('timeout') : error };
    } finally {
        clearTimeout(watch);
        hooks.signal?.removeEventListener('abort', onAbort);
    }
    return { ok: true, body, secret };
}

/*
 * Saved messages' files go to the upload service, the normal HTTP upload,
 * as any chat's do (issue #192; the owner, 2026-12-02: "we don't have
 * personal storage for now, so it's the normal HTTP upload"). libtacky
 * 1.3.0 has no personal storage at all: the page takes a slot
 * as for any chat (`uploadOnly`); for the backend's upload it asks the
 * account's service itself (`file upload`) and sends by the url.
 * A style's or a wallpaper's picture is a shared item (shared-picture.ts).
 */

/**
 * The name an encrypted file's slot asks for: 16 random hex digits and the
 * file's extension, as libtacky's `upload_hidden_slot name` makes it, so
 * the server learns neither the name nor, on the PUT, more than the type
 * (libtacky hides the type too for a chat sealed in OMEMO 2 alone, which
 * the wire does not say; the extension keeps the file readable for an
 * OMEMO 0.3 device, which has only the url).
 */
export function hiddenSlotName(name: string): string {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const ext = /\.[a-z0-9]{1,10}$/.exec(name.toLowerCase())?.[0] ?? '';
    return hex + ext;
}

/**
 * `message upload_file` for Saved messages: the backend's upload of `path`
 * to the account's upload service (`file upload`) under the
 * host's `id`, encrypted as the chat's files are; its url and whether it
 * went up encrypted.
 */
export async function savedUpload(
    api: TackyApi,
    acc: string,
    chat: string,
    path: string,
    name: string,
    id: number,
    sealedOnly = false,
): Promise<{ url: string; encrypt: boolean }> {
    const encrypt = wireBool(await api.messageUploadEncrypt(acc, chat));
    // Ahead of Send (state/staging.ts): only encrypted, else at Send (issue #259).
    if (sealedOnly && !encrypt) throw new ClearBeforeSend();
    const url = String(
        (await api.wire.file.upload<string>({ acc, id: String(id), path, ...(name ? { name } : {}), encrypt, hide: encrypt ? 'name' : '0' })) ?? '',
    );
    if (!url) throw new Error('the upload failed');
    return { url, encrypt };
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

/**
 * Whether a pending upload of the page's stands for this row: the row the
 * backend stored for it, quoting its url, or -- the moment between taco
 * storing the share and the url landing on it -- with no url yet, the same
 * name and size, and no path (a page upload names none).
 */
export function standsFor(uploading: readonly PendingUpload[], m: Message): boolean {
    if (!m.is_outgoing) return false;
    const a = messageAttachments(m)[0];
    if (!a) return false;
    return uploading.some((u) => u.url && (a.url ? a.url === u.url : !a.path && a.name === u.name && Number(a.size) === u.size));
}
