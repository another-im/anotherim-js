import { errorText } from './observable.js';
import { toBase64 } from '../protocol/bytes.js';
import { domainOf } from '../protocol/jid.js';
import type { ChatStyleImage } from '../protocol/model.js';
import { imageSizeOf } from '../protocol/thumbs.js';
import type { Store } from './store.js';

/**
 * A chat style's picture (chatstyle-0.md §4): the bytes on the account's
 * personal storage, encrypted with a fresh key (XEP-0454 `aesgcm://`), the
 * reference on the style kept in the sync store (state/chat-style.ts). What
 * libtacky's chatsync did up to 1.3.0-rc7, done here now that libtacky
 * never reads a style:
 *
 * - up: a JPEG, PNG or WebP of at most 4 MiB (told by its bytes, never its
 *   name), `file upload -encrypt 1 -personal 1`; with no encrypted URL in
 *   the answer, the upload service and `file keep` into the storage. A
 *   server without a storage refuses the keep ("no personal storage").
 * - down: only from a host that is the account's domain or under it (the
 *   storage and upload services are its subdomains in practice; chatsync's
 *   KeepHostOk rule), read from the file store by url (`file read`, which
 *   decrypts a file kept encrypted at rest) or fetched first
 *   (`file download`), its plaintext checked against the style's `hash`.
 */

/** The largest picture a style takes (chatstyle-0.md §6). */
export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;

const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** A picture's type read off its first bytes: JPEG, PNG or WebP; '' for anything else. */
export function pictureType(b: Uint8Array): string {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    const text = String.fromCharCode(...b.subarray(0, 12));
    if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
    return '';
}

/** `sha-256:BASE64` of `bytes`, as a style's `hash` names them. */
export async function pictureHash(bytes: Uint8Array): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
    return `sha-256:${toBase64(digest)}`;
}

/** Whether `url` is an XEP-0454 `aesgcm://` URL (the key in its fragment). */
export function isAesgcm(url: unknown): url is string {
    return typeof url === 'string' && /^aesgcm:\/\/[^/?#\s]+\/\S*#[0-9a-f]+$/i.test(url);
}

/** Whether a picture at `url` may be fetched for `acc`: its host the account's domain or under it. */
export function pictureHostOk(acc: string, url: string): boolean {
    const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:@\s]+)(?::\d+)?[/?#]/i.exec(url);
    const domain = domainOf(acc).toLowerCase();
    if (!m || !domain) return false;
    const host = m[1]!.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
}

/** Why a picture was not taken, in libtacky's words (state/chat-style.ts `refusal` puts them in one line). */
export class PictureError extends Error {}

/**
 * Put `bytes` on `acc`'s personal storage, encrypted: the image reference a
 * style keeps. Throws a PictureError (an unreadable picture: not a JPEG,
 * PNG or WebP, over 4 MiB, or no way to hand it to the backend) or the
 * backend's refusal ("no personal storage advertised by server", a failed
 * upload).
 */
export async function uploadStylePicture(store: Store, acc: string, bytes: Uint8Array): Promise<ChatStyleImage> {
    const type = pictureType(bytes);
    if (!type) throw new PictureError('the picture is not a JPEG, PNG or WebP image');
    if (!bytes.length || bytes.length > MAX_PICTURE_BYTES) throw new PictureError(`the picture is ${bytes.length} bytes, at most ${MAX_PICTURE_BYTES} (4 MiB)`);
    const files = store.backend.files;
    if (!files) throw new PictureError('no file store to hand the picture over');
    const size = imageSizeOf(bytes);
    const hash = await pictureHash(bytes);
    const name = `wallpaper.${TYPES[type]}`;
    const path = await files.put(name, bytes);
    const file = store.api.wire.file;
    const id = `chatstyle-${Date.now().toString(36)}`;
    let url = '';
    try {
        try {
            url = String((await file.upload<string>({ acc, id, path, name, encrypt: true, personal: true })) ?? '');
        } catch (err) {
            // The server has no storage service ({TACKY FILE NO_PERSONAL_STORAGE}): no transient copy to keep either.
            if (/NO_PERSONAL_STORAGE|no personal storage/i.test(errorText(err))) throw new Error('no personal storage');
            url = '';
        }
        if (!isAesgcm(url)) {
            const transient = String((await file.upload<string>({ acc, id: `${id}-t`, path, name, encrypt: true, personal: false })) ?? '');
            if (!transient) throw new Error('upload failed');
            url = String((await file.keep<string>({ acc, url: transient })) ?? '');
        }
    } finally {
        await files.drop?.(path).catch(() => undefined);
    }
    if (!isAesgcm(url)) throw new Error('the storage answered no encrypted url');
    return { url, type, size: bytes.length, width: size?.width ?? 0, height: size?.height ?? 0, hash };
}

/**
 * The plain bytes of a style's picture: read from the file store by its
 * url, fetched there first when it is not; checked against `hash`. Throws
 * a PictureError for a picture never to be fetched (not an `aesgcm://` URL,
 * a host not the account's, bytes not the hash's), else the backend's error
 * (worth asking again later).
 */
export async function fetchStylePicture(store: Store, acc: string, image: ChatStyleImage): Promise<Uint8Array> {
    const url = String(image.url ?? '');
    if (!isAesgcm(url)) throw new PictureError('not an encrypted url');
    if (!pictureHostOk(acc, url)) throw new PictureError("a host not the account's");
    const want = String(image.hash ?? '');
    if (!/^sha-256:[A-Za-z0-9+/]{43}=$/.test(want)) throw new PictureError('no sha-256 hash');
    let bytes: Uint8Array;
    try {
        bytes = await store.api.fileRead(acc, url);
        if (!bytes.length) throw new Error('empty');
    } catch {
        await store.api.fileDownload(acc, url);
        bytes = await store.api.fileRead(acc, url);
    }
    if ((await pictureHash(bytes)) !== want) throw new PictureError('hash mismatch');
    return bytes;
}
