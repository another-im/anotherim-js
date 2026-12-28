// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { decryptMedia, parseAesgcmUrl } from '../src/protocol/media.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { drafts, holdsJpeg, holdsPicture, takeJpegs } from '../src/state/drafts.js';
import { readEntry, DRAFT_FILES } from '../src/state/draft-files.js';
import { FILE_WORDS, fileWords } from '../src/state/file-words.js';
import { messageAttachments } from '../src/protocol/model.js';
import { heldFile, heldOf, movedOut } from '../src/state/held-file.js';
import { asOriginal, jpegOf, LINE_MS, photoOut } from '../src/state/photo-out.js';
import { CLEAN_PHOTO_METADATA, FILE_NEVER_PLAIN, USE_THREADS } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import { stickers } from '../src/state/stickers.js';
import { syncStore } from '../src/state/sync.js';
import { sha256Base64 } from '../src/state/uploads.js';
import { threads } from '../src/state/threads.js';
import { cat, heic, latin, MOVING_AVIF, phoneHeic, phoneJpeg, picture, raw, rawsJpeg, sequence, tiffRaw } from './photo-files.js';
import { mendPhoto } from '../src/protocol/photo-meta.js';
import { waitUntil } from './timing.js';

/*
 * A photo goes out without the place, time, camera and author written in it
 * (issue #308), whichever way it goes: from the tray put up ahead of Send,
 * at Send, in an album, a thread, a draft for another device, straight to
 * the contact's device; as it is with the setting off, or "as a file".
 */

/** Under OMEMO: its files go up ahead of Send. In the clear: at Send. */
const PAVEL = 'pavel@another.im';
const REED = 'reed@example.net';

const puts: Array<{ url: string; body: Uint8Array }> = [];
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async (url: string, body: Blob | ArrayBuffer) => {
        puts.push({ url, body: new Uint8Array(body instanceof Blob ? await body.arrayBuffer() : body) });
    }),
}));

let running: Backend | null = null;
afterEach(async () => {
    await running?.stop();
    running = null;
    puts.length = 0;
});

const PHONE = phoneJpeg(6);
const CLEAN = cat(...(mendPhoto(PHONE) as Uint8Array[]));
const photo = (name = 'IMG_1.jpg', b: Uint8Array = PHONE) => new File([b as BlobPart], name, { type: 'image/jpeg' });
const which = (b: Uint8Array | undefined) => (!b ? 'nothing' : latin(b) === latin(CLEAN) ? 'clean' : latin(b) === latin(PHONE) ? 'original' : 'something else');

async function open(chat = PAVEL, hostUploads = true) {
    const transport = new MockTransport({ autoScript: false, hostUploads });
    transport.stageMs = 10;
    const written = new Map<string, Uint8Array>();
    for (const way of ['put', 'keep'] as const) {
        const was = transport.files[way]!.bind(transport.files);
        transport.files[way] = async (name, bytes) => {
            const path = await was(name, bytes);
            written.set(path, bytes.slice());
            return path;
        };
    }
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    store.settings.set(FILE_NEVER_PLAIN, '0');
    await store.openChat(chat);
    const sent: Array<Record<string, unknown>> = [];
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
        if (m === 'message' && (n === 'send_file' || n === 'send_album')) sent.push({ n, ...a });
        return request(m, n, a as never);
    }) as typeof backend.request;
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        if (m === 'message' && (n === 'send_file' || n === 'send_album')) sent.push({ n, ...(a as object) });
        notify(m, n, a);
    };
    const acc = store.state.activeAccount;
    const d = drafts(store);
    const up = () => waitUntil(() => store.state.staged[d.get(acc, chat).tray.at(-1)!.id]?.state === 'done');
    return { transport, backend, store, acc, d, sent, written, up };
}

/** What a file was sent as: read where the backend was told to, or out of the page's PUT. */
async function went(o: Awaited<ReturnType<typeof open>>, f: Record<string, unknown> = o.sent[0]!): Promise<Uint8Array> {
    let b = f.path ? o.written.get(String(f.path)) : undefined;
    if (!b) {
        const at = parseAesgcmUrl(String(f.url));
        const put = puts.at(-1)!.body;
        b = at ? new Uint8Array(await decryptMedia(put.slice().buffer, at)) : put;
    }
    // What is told of it is what went.
    expect(Number(f.size)).toBe(b.length);
    // The page's own upload always has it; a file sent by its path libtacky reads itself.
    if (f.hash || !f.path) expect(f.hash).toBe(await sha256Base64(b.slice().buffer));
    return b;
}

describe('a photo goes without what is written in it', () => {
    it('put up ahead of Send, by the backend and by the page', async () => {
        for (const host of [true, false]) {
            const o = await open(PAVEL, host);
            o.d.attach(o.acc, PAVEL, [photo()]);
            await o.up();
            o.d.send(o.acc, PAVEL);
            await waitUntil(() => o.sent.length === 1);
            expect(o.sent[0]!.url, `host ${host}`).toBeTruthy();
            // The mock's `upload_file` has a hash of its own.
            if (host) delete o.sent[0]!.hash;
            expect(which(await went(o)), `host ${host}`).toBe('clean');
            await running!.stop();
            puts.length = 0;
        }
    });

    it('at Send, by the backend and by the page', async () => {
        for (const host of [true, false]) {
            const o = await open(REED, host);
            o.d.attach(o.acc, REED, [photo()]);
            o.d.send(o.acc, REED);
            await waitUntil(() => o.sent.length === 1);
            expect(which(await went(o)), `host ${host}`).toBe('clean');
            await running!.stop();
            puts.length = 0;
        }
    });

    it('in an album, and into a thread', async () => {
        for (const host of [true, false]) {
            const o = await open(REED, host);
            o.store.sendAlbum([photo('a.jpg'), photo('b.jpg')]);
            await waitUntil(() => o.sent.length === 1);
            const files = o.sent[0]!.files as Array<Record<string, unknown>>;
            expect(files.map((f) => f.size)).toEqual([CLEAN.length, CLEAN.length]);
            expect(host ? files.map((f) => which(o.written.get(String(f.path)))) : puts.map((p) => which(p.body))).toEqual(['clean', 'clean']);
            await running!.stop();
            puts.length = 0;
        }
        const o = await open(REED);
        const th = threads(o.store);
        o.store.settings.set(USE_THREADS, '1');
        th.openPane('t-1', '', null);
        th.attach([photo()]);
        th.send();
        await waitUntil(() => o.sent.length === 1);
        expect(o.sent[0]!.thread).toBe('t-1');
        expect(which(await went(o))).toBe('clean');
    });

    it('straight to the contact\u2019s device', async () => {
        const o = await open(PAVEL, false);
        vi.spyOn(o.store.api, 'messageP2pTarget').mockResolvedValue(`${PAVEL}/phone`);
        o.store.settings.set('file_transfer_p2p', '1');
        o.store.sendFile([photo()]);
        await waitUntil(() => o.sent.length === 1);
        expect(o.sent[0]!.path).toBeTruthy();
        expect(which(await went(o))).toBe('clean');
    });

    it('straight to a device that would not take it, so by the page after all: told as it went up, the setting changed or not', async () => {
        for (const off of [false, true]) {
            const o = await open(PAVEL, false);
            await o.backend.request('omemo', 'set_enabled', { acc: o.acc, jid: PAVEL, value: 0 });
            const told: Array<Record<string, unknown>> = [];
            const notify = o.backend.notify.bind(o.backend);
            o.backend.notify = (m, n, a) => {
                if (n === 'uploaded') told.push({ ...(a as object) });
                notify(m, n, a);
            };
            vi.spyOn(o.store.api, 'messageP2pTarget').mockResolvedValue(`${PAVEL}/phone`);
            o.store.settings.set('file_transfer_p2p', '1');
            o.store.sendFile([photo()]);
            if (off) await waitUntil(() => o.sent.length === 1).then(() => o.store.settings.set(CLEAN_PHOTO_METADATA, '0'));
            await waitUntil(() => told.length === 1);
            // It went as it was at its Send.
            expect(which(await went(o, told[0]!)), `off ${off}`).toBe('clean');
            await running!.stop();
            puts.length = 0;
        }
    });

    it('into Saved messages, by the backend and by the page', async () => {
        for (const host of [true, false]) {
            const o = await open(REED, host);
            await o.store.openChat(o.acc);
            o.store.sendFile([photo()]);
            await waitUntil(() => o.sent.length === 1);
            expect(o.sent[0]!.hash, `host ${host}`).toBeTruthy();
            expect(which(await went(o)), `host ${host}`).toBe('clean');
            await running!.stop();
            puts.length = 0;
        }
    });

    it('for a draft on another device, cleaned before it is sealed: by the page and by the backend', async () => {
        for (const host of [false, true]) {
            const o = await open(REED, host);
            const paths: string[] = [];
            const request = o.backend.request.bind(o.backend);
            o.backend.request = (async (m: string, n: string, a: Record<string, unknown> = {}) => {
                if (m !== 'file' || n !== 'upload') return request(m, n, a as never);
                paths.push(String(a.path));
                return `aesgcm://up.example/1#${'ab'.repeat(44)}`;
            }) as typeof o.backend.request;
            await waitUntil(() => syncStore(o.store).synced(o.acc) && o.store.state.connState[o.acc] === 'connected');
            o.d.attach(o.acc, REED, [photo()]);
            const entry = () => readEntry(syncStore(o.store).entries(o.acc, DRAFT_FILES)[0]?.[1].value ?? '');
            await waitUntil(() => !!entry());
            await o.store.openChat(PAVEL);
            await waitUntil(() => !!entry()?.url);
            expect(entry()).toMatchObject({ size: CLEAN.length, link: false, hash: await sha256Base64(CLEAN.slice().buffer) });
            const up = host ? o.written.get(paths[0]!)! : new Uint8Array(await decryptMedia(puts.at(-1)!.body.slice().buffer, parseAesgcmUrl(entry()!.url)!));
            expect(which(up), `host ${host}`).toBe('clean');
            await running!.stop();
            puts.length = 0;
        }
    });

    it('sent, as a photo or as a file, it leaves the synced draft', async () => {
        for (const original of [false, true]) {
            for (const chat of [PAVEL, REED]) {
                const o = await open(chat);
                await waitUntil(() => syncStore(o.store).synced(o.acc) && o.store.state.connState[o.acc] === 'connected');
                const entries = () => syncStore(o.store).entries(o.acc, DRAFT_FILES).length;
                o.d.attach(o.acc, chat, [photo()]);
                await waitUntil(() => entries() === 1);
                if (chat === PAVEL) await o.up();
                o.d.send(o.acc, chat, [], original ? { original } : {});
                await waitUntil(() => o.sent.length === 1);
                expect(which(await went(o, { ...o.sent[0]!, hash: '' }))).toBe(original ? 'original' : 'clean');
                await waitUntil(() => entries() === 0);
                await running!.stop();
            }
        }
    });

    it('sent by a page that ended, its row smaller than the file picked: the draft is done with it, and with no more than went', async () => {
        const o = await open(REED);
        o.store.sendFile([photo()]);
        await waitUntil(() => o.sent.length === 1 && o.store.state.messages.some((m) => m.is_outgoing && messageAttachments(m)[0]?.name === 'IMG_1.jpg' && !!messageAttachments(m)[0]?.url));
        const { transport, acc } = o;
        const of = (entry: string, size: number) => ({ id: entry, page: 'ended', acc, jid: REED, text: '', entry, name: 'IMG_1.jpg', size, after: 0, seen: [] });
        for (const [kept, want] of [
            [[of('a', PHONE.length)], ['a true']],
            [[of('a', CLEAN.length - 1)], ['a false']],
            // Two alike and one row: which went is not known, the larger comes back.
            [[of('a', PHONE.length), of('b', CLEAN.length - 1)], ['a false', 'b false']],
        ] as const) {
            await running!.stop();
            const backend = (running = new Backend(transport, { timeoutMs: 4000 }));
            await backend.start();
            await backend.request('setting', 'set', { key: FILE_WORDS, value: JSON.stringify(kept) });
            const store = new Store(backend);
            const words = fileWords(store);
            await store.begin();
            const told: string[] = [];
            words.onEntry = (k, went) => told.push(`${k.entry} ${went}`);
            await words.start();
            await waitUntil(() => told.length === kept.length);
            expect(told.sort()).toEqual([...want]);
        }
    });

    it('as a sticker that could not be made one', async () => {
        const o = await open(REED);
        o.transport.files.stickerWebp = () => Promise.reject(new Error('no'));
        await stickers(o.store).createPack(o.acc, 'mine', '', [photo()]).catch(() => undefined);
        expect([...o.written.values()].map(which)).toEqual(['clean']);
    });

    it('with nothing in it to drop it is the very same file, and so is any other file', async () => {
        const plain = photo('a.jpg', picture('jpeg'));
        expect((await photoOut(plain, true)).file).toBe(plain);
        const text = new File([PHONE as BlobPart], 'a.txt', { type: 'text/plain' });
        const o = await open(REED);
        o.store.sendFile([text]);
        await waitUntil(() => o.sent.length === 1);
        expect(which(await went(o))).toBe('original');
    });

    it('that cannot be mended goes as it is, and the person is told', async () => {
        const o = await open(REED);
        const toast = vi.spyOn(o.store.ui, 'toast');
        const file = new File([heic() as BlobPart], 'a.heic', { type: 'image/heic' });
        o.d.attach(o.acc, REED, [file]);
        await waitUntil(() => toast.mock.calls.length > 0);
        expect(toast.mock.calls[0]![0]).toBe('a.heic may still hold its location and camera data.');
        o.d.send(o.acc, REED);
        await waitUntil(() => o.sent.length === 1);
        expect(latin(await went(o))).toBe(latin(heic()));
        expect(toast.mock.calls.length).toBe(1);
    });
});

describe('a photo the browser gave no type', () => {
    const HEIC = phoneHeic();
    const HEIC_CLEAN = latin(cat(...(mendPhoto(HEIC) as Uint8Array[])));
    const untyped = (b: Uint8Array, name = 'IMG_1.heic', type = '') => new File([b as BlobPart], name, { type });

    it('goes clean all the same, by its first bytes: from the tray, at Send, in an album; under any name', async () => {
        for (const [name, type] of [
            ['IMG_1.heic', ''],
            ['photo', 'application/octet-stream'],
        ] as const) {
            for (const [chat, host] of [
                [PAVEL, true],
                [REED, true],
                [REED, false],
            ] as const) {
                const o = await open(chat, host);
                o.d.attach(o.acc, chat, [untyped(HEIC, name, type)]);
                if (chat === PAVEL) await o.up();
                o.d.send(o.acc, chat);
                await waitUntil(() => o.sent.length === 1);
                if (host) delete o.sent[0]!.hash;
                expect(latin(await went(o)) === HEIC_CLEAN, `${name} ${chat} ${host}`).toBe(true);
                await running!.stop();
                puts.length = 0;
            }
        }
        const o = await open(REED);
        o.store.sendAlbum([untyped(HEIC), untyped(PHONE, 'photo')]);
        await waitUntil(() => o.sent.length === 1);
        const album = (o.sent[0]!.files as Array<Record<string, unknown>>).map((f) => latin(o.written.get(String(f.path))!));
        expect([album[0] === HEIC_CLEAN, album[1] === latin(CLEAN)]).toEqual([true, true]);
    });

    it('goes as it is with a word where it cannot be cleaned: a raw, a sequence that tells when it was made', async () => {
        for (const [name, b] of [
            ['a.cr3', cat([0, 0, 0, 24], 'ftypcrx ', [0, 0, 0, 1], 'crx isom')],
            ['b.x3f', cat('FOVb', [0, 0, 2, 0])],
            ['c.avif', sequence(3_800_000_000)],
        ] as const) {
            const o = await open(REED);
            const toast = vi.spyOn(o.store.ui, 'toast');
            o.store.sendFile([untyped(b, name)]);
            await waitUntil(() => o.sent.length === 1);
            expect(latin(await went(o))).toBe(latin(b));
            expect(toast.mock.calls.map((c) => c[0])).toEqual([`${name} may still hold its location and camera data.`]);
            await running!.stop();
        }
    });

    it('as a file it goes as it was picked, and the menu offers that', async () => {
        for (const name of ['IMG_1.heic', 'photo']) {
            const o = await open(PAVEL);
            o.d.attach(o.acc, PAVEL, [untyped(HEIC, name)]);
            await o.up();
            expect(holdsPicture(o.d.get(o.acc, PAVEL).tray), name).toBe(true);
            o.d.send(o.acc, PAVEL, [], { original: true });
            await waitUntil(() => o.sent.length === 1);
            expect(latin(await went(o)) === latin(HEIC), name).toBe(true);
            await running!.stop();
        }
    });

    it('anything else is looked at and no more: not read whole, not waiting for the photos before it, the very same file', async () => {
        const zip = Object.assign(untyped(cat('PK\x03\x04', new Uint8Array(5000)), 'a.heic'), { arrayBuffer: () => Promise.reject(new Error('read whole')) });
        let read = (_: ArrayBuffer): void => undefined;
        const before = photoOut(Object.assign(photo(), { arrayBuffer: () => new Promise<ArrayBuffer>((go) => (read = go)) }), true);
        expect(await photoOut(zip, true)).toEqual({ file: zip, unread: false });
        read(PHONE.slice().buffer as ArrayBuffer);
        await before;
        const o = await open(PAVEL);
        o.d.attach(o.acc, PAVEL, [untyped(cat('PK\x03\x04'), 'a.bin')]);
        await o.up();
        expect(holdsPicture(o.d.get(o.acc, PAVEL).tray)).toBe(false);
    });
});

describe('a camera\u2019s raw', () => {
    const RAW = tiffRaw(rawsJpeg(), { turn: 6 });
    const JPEG = latin(cat(...(mendPhoto(rawsJpeg(6)) as Uint8Array[])));
    const shot = (type = '', name = 'IMG_1.DNG') => new File([RAW as BlobPart], name, { type });
    const TOLD = 'IMG_1.DNG may still hold its location and camera data. The Send menu has a clean JPEG.';

    it('goes as it is by a plain Send; its clean JPEG in its place where that was picked', async () => {
        for (const [chat, type, host] of [
            [PAVEL, '', true],
            [REED, 'image/x-adobe-dng', true],
            [REED, '', false],
        ] as const) {
            for (const jpeg of [false, true]) {
                const o = await open(chat, host);
                const toast = vi.spyOn(o.store.ui, 'toast');
                const file = shot(type);
                o.d.attach(o.acc, chat, [photo(), file]);
                const tray = () => o.d.get(o.acc, chat).tray;
                await waitUntil(() => toast.mock.calls.length === 1);
                expect(toast.mock.calls[0]![0]).toBe(TOLD);
                expect(holdsJpeg(tray())).toBe(true);
                if (jpeg) {
                    takeJpegs(o.d, tray());
                    expect(tray().map((q) => [q.name, q.mime])).toEqual([['IMG_1.jpg', 'image/jpeg'], ['IMG_1.jpg', 'image/jpeg']]);
                    expect(holdsJpeg(tray())).toBe(false);
                }
                o.d.send(o.acc, chat);
                await waitUntil(() => o.sent.length === 1);
                const [, sent] = o.sent[0]!.files as Array<Record<string, unknown>>;
                if (host) delete sent!.hash;
                expect(sent!.name).toBe(jpeg ? 'IMG_1.jpg' : 'IMG_1.DNG');
                expect(latin(await went(o, sent)) === (jpeg ? JPEG : latin(RAW)), `${chat} ${host} ${jpeg}`).toBe(true);
                expect(toast.mock.calls.length).toBe(1);
                expect(latin(new Uint8Array(await file.arrayBuffer())) === latin(RAW)).toBe(true);
                await running!.stop();
                puts.length = 0;
            }
        }
    });

    it('in a thread too', async () => {
        const o = await open(REED);
        const th = threads(o.store);
        o.store.settings.set(USE_THREADS, '1');
        th.openPane('t-1', '', null);
        th.attach([shot()]);
        await waitUntil(() => holdsJpeg(th.tray));
        takeJpegs(th, th.tray);
        th.send();
        await waitUntil(() => o.sent.length === 1);
        expect(latin(await went(o)) === JPEG).toBe(true);
    });

    it('with cleaning off, or sent at once, no JPEG is spoken of', async () => {
        const o = await open(REED);
        const toast = vi.spyOn(o.store.ui, 'toast');
        o.store.sendFile([shot()]);
        await waitUntil(() => o.sent.length === 1);
        expect(toast.mock.calls.map((c) => c[0])).toEqual(['IMG_1.DNG may still hold its location and camera data.']);
        o.store.settings.set(CLEAN_PHOTO_METADATA, '0');
        const file = shot();
        o.d.attach(o.acc, REED, [file]);
        await new Promise((r) => setTimeout(r, 30));
        expect(jpegOf(file)).toBeUndefined();
        expect(toast.mock.calls.length).toBe(1);
    });

    it('that the shell holds: the shell finds the JPEG, told of once', async () => {
        const o = await open(PAVEL);
        const toast = vi.spyOn(o.store.ui, 'toast');
        const asked: string[] = [];
        o.transport.files.photoJpeg = async (path) => (asked.push(path), await new Promise((r) => setTimeout(r, 30)), path.endsWith('/0') ? cat(...(mendPhoto(rawsJpeg(6)) as Uint8Array[])) : new Uint8Array(0));
        o.transport.files.adopt = async (_p, name) => o.transport.files.keep!(name, RAW);
        o.transport.files.adoptPhoto = async (_p, name) => ({ path: await o.transport.files.keep!(name, RAW), size: RAW.length, unread: true });
        const held = (n: number, name: string) => heldFile(name, '', { path: `/cache/incoming/s1/${n}`, share: 's1', size: RAW.length, durationMs: 0 });
        o.d.attach(o.acc, PAVEL, [held(0, 'IMG_1.DNG'), held(1, 'b.jxl')]);
        const tray = () => o.d.get(o.acc, PAVEL).tray;
        await waitUntil(() => holdsJpeg(tray()) && toast.mock.calls.length === 2);
        expect(asked).toEqual(['/cache/incoming/s1/0', '/cache/incoming/s1/1']);
        expect(toast.mock.calls.map((c) => c[0]).sort()).toEqual([TOLD, 'b.jxl may still hold its location and camera data.']);
        o.d.unattach(o.acc, PAVEL, tray()[1]!.id);
        takeJpegs(o.d, tray());
        o.d.send(o.acc, PAVEL);
        await waitUntil(() => o.sent.length === 1);
        delete o.sent[0]!.hash;
        expect(latin(await went(o)) === JPEG).toBe(true);
    });

    it('an animated AVIF is cleaned, nothing said', async () => {
        const o = await open(REED);
        const toast = vi.spyOn(o.store.ui, 'toast');
        o.store.sendFile([new File([raw(MOVING_AVIF) as BlobPart], 'a.avif', { type: 'image/avif' })]);
        await waitUntil(() => o.sent.length === 1);
        expect(latin(await went(o)) === latin(cat(...(mendPhoto(raw(MOVING_AVIF)) as Uint8Array[])))).toBe(true);
        expect(toast).not.toHaveBeenCalled();
    });
});

describe('"Send as a file"', () => {
    it('sends the original, whatever went up of it before', async () => {
        for (const chat of [PAVEL, REED]) {
            const o = await open(chat);
            o.d.attach(o.acc, chat, [photo()]);
            if (chat === PAVEL) await o.up();
            o.d.send(o.acc, chat, [], { original: true });
            await waitUntil(() => o.sent.length === 1);
            expect(o.sent[0]).not.toHaveProperty('original');
            expect(which(await went(o)), chat).toBe('original');
            await running!.stop();
        }
    });

    it('in an album and a thread', async () => {
        const o = await open(REED);
        o.d.attach(o.acc, REED, [photo('a.jpg'), photo('b.jpg')]);
        o.d.send(o.acc, REED, [], { original: true });
        await waitUntil(() => o.sent.length === 1);
        expect((o.sent[0]!.files as Array<Record<string, unknown>>).map((f) => which(o.written.get(String(f.path))))).toEqual(['original', 'original']);
        const th = threads(o.store);
        o.store.settings.set(USE_THREADS, '1');
        th.openPane('t-1', '', null);
        th.attach([photo()]);
        th.send([], undefined, undefined, true);
        await waitUntil(() => o.sent.length === 2);
        expect(which(await went(o, o.sent[1]))).toBe('original');
    });
});

describe('"Clean photo metadata"', () => {
    it('off sends every byte; unset, as before it is read, cleans', async () => {
        const o = await open(REED);
        expect(o.store.settings.get(CLEAN_PHOTO_METADATA)).toBe('');
        o.store.settings.set(CLEAN_PHOTO_METADATA, '0');
        const toast = vi.spyOn(o.store.ui, 'toast');
        o.store.sendFile([photo()]);
        await waitUntil(() => o.sent.length === 1);
        expect(which(await went(o))).toBe('original');
        o.d.attach(o.acc, REED, [new File([heic() as BlobPart], 'a.heic', { type: 'image/heic' })]);
        await new Promise((r) => setTimeout(r, 30));
        expect(toast).not.toHaveBeenCalled();
    });

    it('changed while the photo lies in the tray: what goes is by the switch at Send, up anew', async () => {
        for (const [before, after, want] of [
            ['1', '0', 'original'],
            ['0', '1', 'clean'],
        ] as const) {
            const o = await open(PAVEL);
            o.store.settings.set(CLEAN_PHOTO_METADATA, before);
            o.d.attach(o.acc, PAVEL, [photo()]);
            await o.up();
            const early = String(o.transport.stagedCalls[0]!.path);
            expect(which(o.written.get(early))).toBe(before === '1' ? 'clean' : 'original');
            o.store.settings.set(CLEAN_PHOTO_METADATA, after);
            o.d.send(o.acc, PAVEL);
            // Changed after Send: nothing to this one.
            o.store.settings.set(CLEAN_PHOTO_METADATA, before);
            await waitUntil(() => o.sent.length === 1);
            expect(o.sent[0]!.path).not.toBe(early);
            expect(which(await went(o)), `${before} to ${after}`).toBe(want);
            await running!.stop();
        }
    });

    it('changed with nothing to drop: what went up goes', async () => {
        const o = await open(PAVEL);
        o.d.attach(o.acc, PAVEL, [photo('a.jpg', picture('jpeg'))]);
        await o.up();
        o.store.settings.set(CLEAN_PHOTO_METADATA, '0');
        o.d.send(o.acc, PAVEL);
        await waitUntil(() => o.sent.length === 1);
        expect(o.sent[0]!.path).toBe(o.transport.stagedCalls[0]!.path);
        expect(o.sent[0]!.url).toBeTruthy();
    });
});

describe('a photo the shell holds by its path', () => {
    /** The shell's `file_adopt_photo`: a copy, clean or not, the picture left. */
    async function shell(chat: string) {
        const o = await open(chat);
        const asked: boolean[] = [];
        o.transport.files.adopt = async (_p, name) => o.transport.files.keep!(name, bytesOf('moved'));
        o.transport.files.adoptPhoto = async (_p, name, clean) => {
            asked.push(clean);
            const b = clean ? CLEAN : PHONE;
            return { path: await o.transport.files.keep!(name, b), size: b.length, unread: false };
        };
        const file = heldFile('IMG_1.jpg', 'image/jpeg', { path: '/cache/incoming/s1/0', share: 's1', size: PHONE.length, durationMs: 0 });
        return { ...o, asked, file };
    }
    const bytesOf = (s: string) => new TextEncoder().encode(s);

    it('goes clean, its size told as it went, and stays with the shell until it is off the page', async () => {
        const o = await shell(REED);
        o.d.attach(o.acc, REED, [o.file]);
        o.d.send(o.acc, REED);
        await waitUntil(() => o.sent.length === 1);
        expect(which(await went(o))).toBe('clean');
        expect(movedOut(heldOf(o.file)!)).toBe(false);
    });

    it('goes as it is as a file, and with the setting off; the page asks for the other copy where one is up', async () => {
        const o = await shell(PAVEL);
        o.d.attach(o.acc, PAVEL, [o.file]);
        await o.up();
        o.d.send(o.acc, PAVEL, [], { original: true });
        // The row's file is the tray's for whoever waits to let the shell go of it.
        expect(o.store.holdsUpload(o.file)).toBe(true);
        await waitUntil(() => o.sent.length === 1);
        expect(o.asked).toEqual([true, false]);
        expect(which(await went(o))).toBe('original');
        o.store.settings.set(CLEAN_PHOTO_METADATA, '0');
        o.store.sendFile([o.file]);
        await waitUntil(() => o.sent.length === 2);
        expect(which(await went(o, o.sent[1]))).toBe('original');
    });

    it('of no told type: the shell looks, and says whether it was a picture', async () => {
        for (const is of [true, false]) {
            const o = await shell(PAVEL);
            const ways: Array<[boolean, boolean | undefined]> = [];
            const was = o.transport.files.adoptPhoto!;
            o.transport.files.adoptPhoto = async (p, name, clean, unsure) => {
                ways.push([clean, unsure]);
                return is ? was(p, name, clean) : { path: await o.transport.files.keep!(name, bytesOf('moved')), size: 5, unread: false, moved: true };
            };
            const file = heldFile('photo', '', { path: '/cache/incoming/s1/2', share: 's1', size: PHONE.length, durationMs: 0 });
            o.d.attach(o.acc, PAVEL, [file]);
            await o.up();
            expect(holdsPicture(o.d.get(o.acc, PAVEL).tray)).toBe(is);
            expect(movedOut(heldOf(file)!)).toBe(!is);
            // As a file: the picture anew from the shell, the other from where it was moved.
            o.d.send(o.acc, PAVEL, [], { original: true });
            await waitUntil(() => o.sent.length === 1);
            expect(ways).toEqual(is ? [[true, true], [false, false]] : [[true, true]]);
            expect(which(await went(o))).toBe(is ? 'original' : 'something else');
            await running!.stop();
        }
        // Sent as a file before anyone looked: asked for once, as it is.
        const o = await shell(REED);
        const file = heldFile('photo', '', { path: '/cache/incoming/s1/3', share: 's1', size: PHONE.length, durationMs: 0 });
        o.store.sendFile([asOriginal(file)]);
        await waitUntil(() => o.sent.length === 1);
        expect(o.asked).toEqual([false]);
        expect(which(await went(o))).toBe('original');
    });

    it('a video is moved as ever', async () => {
        const o = await shell(REED);
        const film = heldFile('a.mp4', 'video/mp4', { path: '/cache/incoming/s1/1', share: 's1', size: 5, durationMs: 0 });
        o.store.sendFile([film]);
        await waitUntil(() => o.sent.length === 1);
        expect(o.asked).toEqual([]);
        expect(movedOut(heldOf(film)!)).toBe(true);
    });
});

describe('a file that cannot be read', () => {
    const like = (read: () => Promise<ArrayBuffer>) => Object.assign(photo(), { arrayBuffer: read });

    it('whose read never ends holds up the next for a while alone', async () => {
        vi.useFakeTimers();
        try {
            let ended = false;
            void photoOut(like(() => new Promise(() => {})), true).then(() => (ended = true));
            let next = '';
            void photoOut(photo(), true).then(async (o) => (next = which(new Uint8Array(await o.file.arrayBuffer()))));
            await vi.advanceTimersByTimeAsync(LINE_MS - 100);
            expect(next).toBe('');
            await vi.advanceTimersByTimeAsync(200);
            vi.useRealTimers();
            await waitUntil(() => next === 'clean');
            expect(ended).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('is said to hold its data still, and is read again the next time', async () => {
        let reads = 0;
        const file = like(() => (++reads === 1 ? Promise.reject(new Error('no')) : Promise.resolve(PHONE.slice().buffer as ArrayBuffer)));
        expect(await photoOut(file, true)).toEqual({ file, unread: true });
        expect((await photoOut(file, true)).file.size).toBe(CLEAN.length);
    });
});

it('an original is a file object of its own', () => {
    const f = photo();
    expect(asOriginal(f)).not.toBe(f);
    expect(asOriginal(f)).toMatchObject({ name: f.name, size: f.size, type: f.type });
});
