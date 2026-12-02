import { errorText } from './observable.js';
import { toBase64 } from '../protocol/bytes.js';
import { domainOf, sameJid } from '../protocol/jid.js';
import type { ChatStyleImage } from '../protocol/model.js';
import { imageSizeOf } from '../protocol/thumbs.js';
import type { Store } from './store.js';
import { PICTURE_PLAIN_MAX, PictureTooLarge, isSharedPicture, parseSharedPicture, putSharedPicture, readSharedPicture } from './shared-picture.js';

/**
 * A chat style's picture (chatstyle-0.md §4), the reference on the style
 * kept in the sync store (state/chat-style.ts). What libtacky's chatsync
 * did up to 1.3.0-rc7, done here now that libtacky never reads a style:
 *
 * - up: a JPEG, PNG or WebP (told by its bytes, never its name) made to
 *   fit one shared blob (state/shared-picture.ts `fitPicture`, at most
 *   `PICTURE_PLAIN_MAX`), sealed and put in PEP as a shared item of the
 *   account's alone (`putSharedPicture`): the owner's ruling of 2026-12-02,
 *   the personal storage gone (issue #192). Its reference is a `shared:`
 *   one.
 * - down: a `shared:` reference of the account's own from libtacky's
 *   shared bytes (`readSharedPicture`); an `aesgcm://` one (0.9.0 release
 *   candidates' pictures on the personal storage, read only) from a host
 *   that is the account's domain or under it (chatsync's KeepHostOk rule),
 *   read from the file store by url (`file read`) or fetched first (`file
 *   download`). Either is checked against the style's `hash`.
 */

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

/** A picture over what one shared blob holds even at the smallest step (`PictureTooLarge`), or the server's own refusal of its size. */
export function tooLarge(err: unknown): boolean {
    return err instanceof PictureTooLarge || /TOO_LARGE|too large|exceeds server limit/i.test(errorText(err));
}

/**
 * Put `bytes` (a picture made to fit, `fitPicture`) in PEP for `acc`,
 * sealed: the image reference a style keeps. Throws a PictureError (not a
 * JPEG, PNG or WebP), PictureTooLarge (over `PICTURE_PLAIN_MAX`), or the
 * backend's refusal.
 */
export async function uploadStylePicture(store: Store, acc: string, bytes: Uint8Array): Promise<ChatStyleImage> {
    const type = pictureType(bytes);
    if (!type || !bytes.length) throw new PictureError('the picture is not a JPEG, PNG or WebP image');
    if (bytes.length > PICTURE_PLAIN_MAX) throw new PictureTooLarge(`the picture is ${bytes.length} bytes, at most ${PICTURE_PLAIN_MAX}`);
    const size = imageSizeOf(bytes);
    const hash = await pictureHash(bytes);
    const url = await putSharedPicture(store.api, acc, bytes);
    return { url, type, size: bytes.length, width: size?.width ?? 0, height: size?.height ?? 0, hash };
}

/**
 * The plain bytes of a style's picture, checked against `hash`: a `shared:`
 * one of the account's from libtacky's shared bytes, an `aesgcm://` one
 * (read only) from the file store by its url, fetched there first when it
 * is not. Throws a PictureError for a picture never to be read (neither
 * kind, another account's, a host not the account's, bytes not the
 * hash's), else the backend's error (worth asking again later: our own
 * shared bytes not here yet).
 */
export async function fetchStylePicture(store: Store, acc: string, image: ChatStyleImage): Promise<Uint8Array> {
    const url = String(image.url ?? '');
    const want = String(image.hash ?? '');
    if (!/^sha-256:[A-Za-z0-9+/]{43}=$/.test(want)) throw new PictureError('no sha-256 hash');
    if (isSharedPicture(url)) {
        if (!sameJid(parseSharedPicture(url)!.owner, acc.toLowerCase())) throw new PictureError("another account's picture");
        let bytes: Uint8Array;
        try {
            bytes = await readSharedPicture(store.api, url);
        } catch (err) {
            // Bytes that do not open with the key are no picture of ours.
            if (err instanceof Error && err.name === 'MediaDecryptError') throw new PictureError('does not open');
            throw err;
        }
        if ((await pictureHash(bytes)) !== want) throw new PictureError('hash mismatch');
        return bytes;
    }
    if (!isAesgcm(url)) throw new PictureError('not an encrypted url');
    if (!pictureHostOk(acc, url)) throw new PictureError("a host not the account's");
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
