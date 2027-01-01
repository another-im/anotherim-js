import type { SharedBlob } from '../protocol/generated/api.js';
import { fromBase64, toBase64 } from '../protocol/bytes.js';
import { IV_BYTES, KEY_BYTES, TAG_BYTES, decryptMedia, encryptMedia } from '../protocol/media.js';
import type { TackyApi } from '../protocol/api.js';
import { publishShared } from './shared-items.js';

/**
 * A chat style's or a workspace's picture as a shared item of our own
 * (libtacky's module `shared`, sync-0.md §5), never on an HTTP upload
 * service: the owner's ruling of 2026-12-02 (issue #192 and after) took the
 * personal storage away and put these pictures in PEP. The item sits in the
 * `whitelist` audience with no members, the account alone (as sync-0 §7.1's
 * private profile style), under the key `picture.<16 hex>`; its one blob,
 * in `https://ns.another.im/shared/0/whitelist#data` under its SHA-256 (as
 * XEP-0084 keeps an avatar's), is the picture sealed with AES-256-GCM under
 * a fresh key, `application/octet-stream`: the server holds ciphertext
 * only. The key, the IV and where the item is go in the reference the
 * sealed sync store keeps (a chat style's `image.url`, a workspace's
 * `wallpaper` "image <ref>"):
 *
 *   shared:<owner's bare JID>/<item key>/<blob hash>#<IV hex><key hex>
 *
 * (the fragment as XEP-0454's aesgcm:// has it). Every device of the
 * account reads the bytes from libtacky, which fetches our own items'
 * bytes by itself and keeps them once per hash (`shared blob`, `<Blob>`
 * when they come), decrypts them here, and checks them against the
 * style's `hash` where it has one; the GCM tag and libtacky's SHA-256
 * check stand for the bytes either way.
 *
 * One blob is at most 73728 bytes (`shared put_blob`), so a picture is made
 * to fit before it goes (`fitPicture`): WebP (JPEG where the engine writes
 * no WebP), 1920 px on its long side at most, the quality stepped down and
 * then the size, until the sealed bytes fit; one that cannot is refused
 * (`PictureTooLarge`).
 */

/** `shared put_blob`'s cap, the sealed bytes'. */
export const PICTURE_BLOB_MAX = 73_728;
/** What the picture itself may weigh: the cap less the GCM tag. */
export const PICTURE_PLAIN_MAX = PICTURE_BLOB_MAX - TAG_BYTES;
/** The long side's steps, largest first. */
export const PICTURE_EDGES = [1920, 1600, 1280, 1024] as const;
/** The quality's steps at each size, best first. */
export const PICTURE_QUALITIES = [0.8, 0.68, 0.56, 0.45, 0.35] as const;
/** The audience: the account alone. */
export const PICTURE_AUDIENCE = 'whitelist';

const REF = /^shared:([^/\s#]+@[^/\s#]+|[^/\s#@]+)\/(picture\.[0-9a-f]{16})\/([0-9a-f]{64})#([0-9a-f]+)$/;

/** A picture's reference, parsed. */
export interface SharedPictureRef {
    owner: string;
    item: string;
    blob: string;
    iv: Uint8Array<ArrayBuffer>;
    key: Uint8Array<ArrayBuffer>;
}

/** A picture that no step brings under the blob's cap. */
export class PictureTooLarge extends Error {}

/** Whether `url` is a shared picture's reference. */
export function isSharedPicture(url: unknown): url is string {
    return typeof url === 'string' && parseSharedPicture(url) !== null;
}

export function parseSharedPicture(url: string): SharedPictureRef | null {
    const m = REF.exec(url);
    if (!m) return null;
    const frag = m[4]!;
    if (frag.length !== (IV_BYTES + KEY_BYTES) * 2) return null;
    return { owner: m[1]!.toLowerCase(), item: m[2]!, blob: m[3]!, iv: unhex(frag.slice(0, IV_BYTES * 2)), key: unhex(frag.slice(IV_BYTES * 2)) };
}

export function sharedPictureRef(r: SharedPictureRef): string {
    return `shared:${r.owner}/${r.item}/${r.blob}#${hex(r.iv)}${hex(r.key)}`;
}

/** A picture made at one size and quality: its bytes and type, and its size in pixels. */
export interface MadePicture {
    bytes: Uint8Array;
    type: string;
    width: number;
    height: number;
}

/**
 * The first make of the picture whose bytes fit `PICTURE_PLAIN_MAX`, trying
 * each quality at each edge, best first; `make(edge, quality)` draws it.
 * Throws PictureTooLarge when none does.
 */
export async function fitPicture(make: (edge: number, quality: number) => Promise<MadePicture>, max = PICTURE_PLAIN_MAX): Promise<MadePicture> {
    for (const edge of PICTURE_EDGES) {
        for (const q of PICTURE_QUALITIES) {
            const made = await make(edge, q);
            if (made.bytes.length > 0 && made.bytes.length <= max) return made;
        }
    }
    throw new PictureTooLarge('the picture does not fit');
}

/** A canvas `make` for `fitPicture`: the picture scaled to `edge` on its long side (never up), WebP or else JPEG. */
export async function canvasPicture(file: Blob): Promise<(edge: number, quality: number) => Promise<MadePicture>> {
    const source = typeof createImageBitmap === 'function' ? await createImageBitmap(file) : await imageOf(file);
    const w = source.width;
    const h = source.height;
    if (!w || !h) throw new Error('unreadable');
    return async (edge, quality) => {
        const scale = Math.min(1, edge / Math.max(w, h));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('unreadable');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        // An engine that writes no WebP answers PNG for it: JPEG then.
        let url = canvas.toDataURL('image/webp', quality);
        if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', quality);
        if (!url.startsWith('data:image/')) throw new Error('unreadable');
        const type = url.slice(5, url.indexOf(';'));
        return { bytes: fromBase64(url.slice(url.indexOf(',') + 1)), type, width: canvas.width, height: canvas.height };
    };
}

async function imageOf(file: Blob): Promise<HTMLImageElement> {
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

/**
 * Seal `bytes` (a made picture, at most `PICTURE_PLAIN_MAX`) and put them
 * up as a shared item of `acc`'s in the `whitelist` audience: the blob,
 * then the item naming it. Answers the reference.
 */
export async function putSharedPicture(api: TackyApi, acc: string, bytes: Uint8Array): Promise<string> {
    if (bytes.length > PICTURE_PLAIN_MAX) throw new PictureTooLarge('the picture does not fit');
    const sealed = await encryptMedia(bytes as Uint8Array<ArrayBuffer>);
    const shared = api.wire.shared;
    const blob = await shared.put_blob<SharedBlob>({ acc, audience: PICTURE_AUDIENCE, data: toBase64(new Uint8Array(sealed.bytes)), type: 'application/octet-stream' });
    const hash = String(blob?.hash ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('the server kept no picture');
    const item = `picture.${hash.slice(0, 16)}`;
    await publishShared(api, { acc, key: item, audience: PICTURE_AUDIENCE, value: '{}', blobs: [hash] });
    return sharedPictureRef({ owner: acc.toLowerCase(), item, blob: hash, iv: sealed.iv, key: sealed.key });
}

/**
 * The plain bytes behind a reference: the blob as libtacky holds it,
 * decrypted. Throws when the bytes are not here yet (libtacky fetches our
 * own and tells `shared <Blob>`) or do not open.
 */
export async function readSharedPicture(api: TackyApi, url: string): Promise<Uint8Array> {
    const ref = parseSharedPicture(url);
    if (!ref) throw new Error('not a shared picture');
    const data = String((await api.wire.shared.blob<string>({ acc: ref.owner, hash: ref.blob })) ?? '').replace(/\s+/g, '');
    if (!data) throw new Error('the picture is not here yet');
    return new Uint8Array(await decryptMedia(fromBase64(data), ref));
}

/** Take a picture's item away, its bytes with it (`shared retract`); a reference of no shared picture is let be. */
export async function dropSharedPicture(api: TackyApi, url: string): Promise<void> {
    const ref = parseSharedPicture(url);
    if (!ref) return;
    await api.wire.shared.retract({ acc: ref.owner, key: ref.item });
}

function hex(b: Uint8Array): string {
    return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function unhex(s: string): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
}
