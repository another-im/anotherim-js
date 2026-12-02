// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { chatStyles } from '../src/state/chat-style.js';
import {
    PICTURE_BLOB_MAX,
    PICTURE_EDGES,
    PICTURE_PLAIN_MAX,
    PICTURE_QUALITIES,
    PictureTooLarge,
    fitPicture,
    isSharedPicture,
    parseSharedPicture,
    putSharedPicture,
    readSharedPicture,
    sharedPictureRef,
} from '../src/state/shared-picture.js';
import { fetchStylePicture, pictureHash } from '../src/state/style-picture.js';
import { appearanceKeys, appearanceOf, workspaceAppearance } from '../src/state/workspace-appearance.js';
import { workspaces } from '../src/state/workspaces.js';
import { tags } from '../src/state/tags.js';
import { waitUntil } from './timing.js';

/*
 * A chat style's and a workspace's picture as a sealed shared item of the
 * account alone (state/shared-picture.ts; the owner's ruling of 2026-12-02:
 * the personal storage gone, the pictures in PEP through libtacky's `shared`
 * module): made to fit one blob, sealed with a fresh AES-256-GCM key, the
 * blob and its item in the `whitelist` audience, the key in the reference;
 * read back and opened, an older aesgcm:// picture still read, and the item
 * taken away when nothing names the picture any more.
 */

/** A JPEG's first bytes and some more: what the mock's encoder "makes". */
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 300 }, (_, i) => i & 0xff)]);
const JPEG = `data:image/jpeg;base64,${btoa(String.fromCharCode(...JPEG_BYTES))}`;

let running: Backend | null = null;
afterEach(async () => {
    await running?.stop();
    running = null;
});

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => store.state.connState[store.state.activeAccount] === 'connected');
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const styles = chatStyles(store);
    styles.setEncoder(async () => JPEG);
    return { backend, store, frames, styles, acc: store.state.activeAccount };
}

describe('a picture made to fit one shared blob', () => {
    it('takes the best quality, then the biggest size, whose bytes fit; the GCM tag left room for', async () => {
        const tried: Array<[number, number]> = [];
        // Bytes that grow with the size and the quality: fit at 1600 px, 0.56.
        const made = await fitPicture(async (edge, q) => {
            tried.push([edge, q]);
            const n = edge >= 1920 ? PICTURE_PLAIN_MAX + 1 : q > 0.6 ? PICTURE_PLAIN_MAX + 1 : PICTURE_PLAIN_MAX;
            return { bytes: new Uint8Array(n), type: 'image/webp', width: edge, height: edge / 2 };
        });
        expect(made.width).toBe(1600);
        expect(made.bytes.length).toBe(PICTURE_PLAIN_MAX);
        expect(PICTURE_PLAIN_MAX + 16).toBe(PICTURE_BLOB_MAX);
        expect(tried).toEqual([...PICTURE_QUALITIES.map((q) => [1920, q]), [1600, 0.8], [1600, 0.68], [1600, 0.56]]);
    });

    it('refuses one no step brings under the cap', async () => {
        let n = 0;
        await expect(
            fitPicture(async () => {
                n++;
                return { bytes: new Uint8Array(PICTURE_BLOB_MAX), type: 'image/webp', width: 1, height: 1 };
            }),
        ).rejects.toBeInstanceOf(PictureTooLarge);
        expect(n).toBe(PICTURE_EDGES.length * PICTURE_QUALITIES.length);
    });
});

describe('a shared picture', () => {
    it('is sealed, put in the whitelist audience, and read back and opened by its reference', async () => {
        const { store, frames, acc } = await onMock();
        const url = await putSharedPicture(store.api, acc, JPEG_BYTES);
        expect(isSharedPicture(url)).toBe(true);
        const ref = parseSharedPicture(url)!;
        expect(ref.owner).toBe(acc);
        expect(sharedPictureRef(ref)).toBe(url);
        const [blob] = frames('shared', 'put_blob');
        expect(blob).toMatchObject({ acc, audience: 'whitelist', type: 'application/octet-stream' });
        // The server holds the ciphertext, the tag's 16 bytes over the picture.
        expect(atob(String(blob!.data)).length).toBe(JPEG_BYTES.length + 16);
        expect(atob(String(blob!.data))).not.toContain(String.fromCharCode(...JPEG_BYTES.slice(0, 40)));
        expect(frames('shared', 'publish')).toEqual([{ acc, key: ref.item, audience: 'whitelist', value: '{}', blobs: [ref.blob] }]);
        expect([...(await readSharedPicture(store.api, url))]).toEqual([...JPEG_BYTES]);
        // Another key opens nothing.
        const wrong = sharedPictureRef({ ...ref, key: new Uint8Array(32).fill(9) });
        await expect(readSharedPicture(store.api, wrong)).rejects.toThrow();
    });

    it('refuses bytes over the cap before anything goes up', async () => {
        const { store, frames, acc } = await onMock();
        await expect(putSharedPicture(store.api, acc, new Uint8Array(PICTURE_PLAIN_MAX + 1))).rejects.toBeInstanceOf(PictureTooLarge);
        expect(frames('shared', 'put_blob')).toEqual([]);
    });

    it("a style's is read and checked against its hash; an older aesgcm:// one is still read", async () => {
        const { backend, store, styles, acc } = await onMock();
        const image = await styles.uploadBytes(acc, JPEG_BYTES);
        expect(isSharedPicture(image.url)).toBe(true);
        expect([...(await fetchStylePicture(store, acc, image))]).toEqual([...JPEG_BYTES]);
        await expect(fetchStylePicture(store, acc, { ...image, hash: await pictureHash(new Uint8Array([1])) })).rejects.toThrow('hash mismatch');
        // Another account's reference is never read for this one.
        await expect(fetchStylePicture(store, acc, { ...image, url: String(image.url).replace(acc, 'bob@example.org') })).rejects.toThrow("another account's picture");
        // A 0.9.0 release candidate's picture on the personal storage: read as before.
        await backend.request('mock', 'chatStyleRemote', { jid: 'pavel@another.im', picture: 1 });
        await waitUntil(() => String(styles.own(acc, 'pavel@another.im')?.image?.url ?? '').startsWith('aesgcm://'));
        const old = styles.own(acc, 'pavel@another.im')!.image!;
        expect((await fetchStylePicture(store, acc, old)).length).toBeGreaterThan(0);
    });

    it("goes when a chat's style takes another picture or drops it, not while another style names it", async () => {
        const { frames, styles, acc } = await onMock();
        const first = await styles.uploadBytes(acc, JPEG_BYTES);
        await styles.write(acc, 'pavel@another.im', { wallpaper: 'image', image: first });
        await styles.write(acc, 'nadia@example.org', { wallpaper: 'image', image: first });
        const second = await styles.uploadBytes(acc, JPEG_BYTES);
        await styles.write(acc, 'pavel@another.im', { wallpaper: 'image', image: second });
        // Nadia's still names the first.
        await new Promise((r) => setTimeout(r, 20));
        expect(frames('shared', 'retract')).toEqual([]);
        await styles.write(acc, 'nadia@example.org', { wallpaper: 'plain' });
        await waitUntil(() => frames('shared', 'retract').length === 1);
        expect(frames('shared', 'retract')[0]).toEqual({ acc, key: parseSharedPicture(String(first.url))!.item });
        await styles.write(acc, 'pavel@another.im', null);
        await waitUntil(() => frames('shared', 'retract').length === 2);
        expect(frames('shared', 'retract')[1]).toEqual({ acc, key: parseSharedPicture(String(second.url))!.item });
    });
});

describe("a workspace's picture", () => {
    it('is a shared picture in its record, read as its wallpaper, and goes with its workspace', async () => {
        const { store, frames, acc } = await onMock();
        const picture = await workspaceAppearance(store).upload(acc, JPEG_BYTES);
        const keys = appearanceKeys({ theme: '', accent: '', shape: '', wallpaper: 'image', picture });
        expect(keys.wallpaper).toBe(`image ${picture}`);
        expect(appearanceOf(keys).picture).toBe(picture);
        const w = await tags(store).save({ name: 'Studio', filter: { symbol: '✎', ...keys } });
        await workspaces(store).remove(w.id);
        await waitUntil(() => frames('shared', 'retract').length === 1);
        expect(frames('shared', 'retract')[0]).toEqual({ acc, key: parseSharedPicture(picture)!.item });
    });
});
