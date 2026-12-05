// @vitest-environment happy-dom
import { transferOf } from '../src/state/direct-transfers.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { inRing, ringText } from './ring-helper.js';
import { WAIT } from './timing.js';

/*
 * Our own picture on its way out (2026-10-02, the user: "the uploads are
 * strange. first of all they need to be downloaded (?) but why if we have it
 * locally.. okay. but the canvas is strange", over a screenshot of a pasted
 * picture of ours drawn as "Tap to load", and under it the same picture in a
 * bubble far wider than itself, dimmed in a grey frame with a bar under it,
 * "Uploading 100% Cancel" staying there instead of turning into the sent
 * picture).
 *
 * - However it got into the chat -- pasted, pasted from the host's
 *   clipboard, dropped, picked -- our own picture is the one the page holds:
 *   the sent row draws it with no download and no read of it back.
 * - The page's row while it goes up is the box the sent picture will have,
 *   the scaled copy at the picture's own shape, with the progress over it.
 * - A picture the page uploads itself is replaced by its message as soon as
 *   libtacky's row has the url, which comes as `<Edited>`: its `<New>`
 *   quotes no url yet, and matching that alone left "Uploading 100%" up.
 * - A failed one stays, failed, with Retry.
 */

const PAVEL = 'pavel@another.im';

// -- the scaled copy: what a browser's decoder would make -----------------

let shots = 0;
vi.mock('../src/protocol/thumbs.js', async (load) => {
    const real = await load<typeof import('../src/protocol/thumbs.js')>();
    return {
        ...real,
        // Each call its own object URL, so the test can tell which copy a
        // row draws; the picture is 640x480.
        thumbnail: vi.fn(async () => ({ src: `blob:shot-${++shots}`, width: 640, height: 480, original: false })),
    };
});

let revoked: string[] = [];
const savedCreate = URL.createObjectURL;
const savedRevoke = URL.revokeObjectURL;
let blobs = 0;
beforeEach(() => {
    shots = 0;
    blobs = 0;
    revoked = [];
    URL.createObjectURL = () => `blob:file-${++blobs}`;
    URL.revokeObjectURL = (u: string) => void revoked.push(u);
});
afterEach(() => {
    URL.createObjectURL = savedCreate;
    URL.revokeObjectURL = savedRevoke;
    document.body.innerHTML = '';
});

// -- a stand-in for XMLHttpRequest: the page's own PUT, and any GET -------

interface Call {
    method: string;
    url: string;
}
let calls: Call[] = [];
let answer: (x: FakeXhr) => void = (x) => x.finish(201);

class FakeXhr {
    status = 0;
    statusText = '';
    response: ArrayBuffer | null = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    #target = new EventTarget();
    #call: Call = { method: '', url: '' };
    open(method: string, url: string) {
        this.#call = { method, url };
    }
    setRequestHeader() {}
    addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...args);
    }
    removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...args);
    }
    send() {
        calls.push(this.#call);
        queueMicrotask(() => answer(this));
    }
    abort() {
        this.#target.dispatchEvent(new Event('abort'));
    }
    progress(loaded: number, total: number) {
        this.upload.dispatchEvent(Object.assign(new Event('progress'), { loaded, total, lengthComputable: true }));
    }
    finish(status: number) {
        this.status = status;
        this.#target.dispatchEvent(new Event('load'));
    }
}

const savedXhr = globalThis.XMLHttpRequest;
beforeEach(() => {
    calls = [];
    answer = (x) => x.finish(201);
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
});
afterEach(() => {
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = savedXhr;
});

// -- the page -----------------------------------------------------------

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

async function boot(transport: MockTransport) {
    // Every frame the page sends, to see that nothing reads our file back.
    const frames: OutboundFrame[] = [];
    const send = transport.send.bind(transport);
    transport.send = (f) => {
        frames.push(f);
        send(f);
    };
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.direct = s.direct;
        view.goneFiles = s.goneFiles;
        view.localShots = s.localShots;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
    const drawn = async () => {
        await view.updateComplete;
        await Promise.all(rows().map((r) => r.updateComplete));
    };
    const composer = () => view.shadowRoot!.querySelector<AimComposer>('aim-composer')!;
    const reads = () => frames.filter((f) => f[0] === 'file' && f[1] === 'read');
    return { backend, store, view, rows, drawn, composer, reads };
}

type Page = Awaited<ReturnType<typeof boot>>;

const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])], 'shot.png', { type: 'image/png' });

/** The newest row of ours carrying a file. */
const fileRow = (messages: Message[]) => messages.filter((m) => m.is_outgoing && m.content?.attachments?.length).at(-1);
const urlOf = (m: Message | undefined) => m?.content?.attachments?.[0]?.url ?? '';

// The four ways a picture gets into the composer, each ending in Send.

async function viaPaste(page: Page, file: File) {
    const area = page.composer().shadowRoot!.querySelector('textarea')!;
    const e = new Event('paste', { bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(e, 'clipboardData', { value: { files: [file], items: [], types: ['Files'], getData: () => '' } });
    area.dispatchEvent(e);
}

async function viaHostClipboard(page: Page, file: File) {
    // WebKitGTK hands a copied screenshot to the page as an empty paste; the
    // desktop shell's `clipboard_image` has it.
    const bytes = new Uint8Array(await file.arrayBuffer());
    page.composer().clipboardImage = async () => bytes;
    await page.composer().updateComplete;
    const area = page.composer().shadowRoot!.querySelector('textarea')!;
    const e = new Event('paste', { bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(e, 'clipboardData', { value: { files: [], items: [], types: [], getData: () => '' } });
    area.dispatchEvent(e);
}

async function viaDrop(page: Page, file: File) {
    const form = page.composer().shadowRoot!.querySelector('form')!;
    const e = new Event('drop', { bubbles: true, cancelable: true, composed: true });
    Object.defineProperty(e, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
    form.dispatchEvent(e);
}

async function viaPicker(page: Page, file: File) {
    const input = page.composer().shadowRoot!.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function sendFrom(page: Page, route: (page: Page, file: File) => Promise<void>) {
    await route(page, png());
    await until(() => page.composer().tray.length === 1);
    await page.composer().updateComplete;
    page.composer().shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
}

describe('our own picture, however it came into the chat', () => {
    const routes = { paste: viaPaste, 'paste from the host clipboard': viaHostClipboard, drop: viaDrop, 'file picker': viaPicker };

    for (const [name, route] of Object.entries(routes)) {
        it(`by ${name}, where the backend uploads: drawn from the page's copy throughout, never read back or downloaded`, async () => {
            const transport = new MockTransport({ autoScript: false, hostUploads: true });
            const page = await boot(transport);
            await sendFrom(page, route);

            // The page's row first, with the picture scaled as the sent one will be.
            await until(() => page.store.state.uploads[0]?.preview !== undefined && page.store.state.uploads.length > 0);
            await until(() => !!fileRow(page.store.state.messages));
            const sent = fileRow(page.store.state.messages)!;
            const path = sent.content!.attachments![0]!.path!;
            expect(path).toMatch(/^\/outbox\//);
            // Handed on to the backend's row by its path.
            await until(() => !!page.store.state.localShots[path] || !!urlOf(fileRow(page.store.state.messages)));
            await until(() => !!urlOf(fileRow(page.store.state.messages)));
            const url = urlOf(fileRow(page.store.state.messages));
            await until(() => page.store.state.transfers[url]?.state === 'done');

            const shot = page.store.state.transfers[url]!;
            // The very copy the page made when the file was sent: no second
            // decode, no `file read`, no GET.
            expect(shot.src).toBe('blob:shot-1');
            expect(shot.width).toBe(640);
            expect(shot.height).toBe(480);
            expect(page.reads()).toEqual([]);
            expect(calls).toEqual([]);
            expect(revoked).not.toContain('blob:shot-1');
            expect(page.store.state.uploads).toEqual([]);
            expect(page.store.state.localShots).toEqual({});

            await page.drawn();
            const row = page.rows().find((r) => r.message?.timestamp === sent.timestamp)!;
            const img = row.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!;
            expect(img.getAttribute('src')).toBe('blob:shot-1');
            expect(row.shadowRoot!.textContent).not.toContain('Tap to load');
            await page.backend.stop();
        });
    }

    it('by paste, where the page uploads itself: drawn from the page\'s copy, no GET of our own upload', async () => {
        const page = await boot(new MockTransport({ autoScript: false }));
        await sendFrom(page, viaPaste);
        await until(() => !!urlOf(fileRow(page.store.state.messages)));
        const url = urlOf(fileRow(page.store.state.messages));
        await until(() => page.store.state.transfers[url]?.state === 'done');
        expect(calls.map((c) => c.method)).toEqual(['PUT']);
        expect(page.reads()).toEqual([]);
        await page.drawn();
        const row = page.rows().find((r) => r.message?.timestamp === fileRow(page.store.state.messages)!.timestamp)!;
        expect(row.shadowRoot!.querySelector('img.shot')).toBeTruthy();
        expect(row.shadowRoot!.textContent).not.toContain('Tap to load');
        await page.backend.stop();
    });
});

describe('the bubble of a picture going up', () => {
    it('is the box the sent picture will have: the picture\'s shape, the progress over it, and no bar or frame under it', async () => {
        const page = await boot(new MockTransport({ autoScript: false }));
        let finish = () => {};
        answer = (x) => {
            x.progress(2, 8);
            finish = () => {
                x.progress(8, 8);
                x.finish(201);
            };
        };
        page.store.sendFile([png()]);
        await until(() => (page.store.state.uploads[0]?.loaded ?? 0) > 0 && !!page.store.state.uploads[0]?.preview);
        await page.drawn();

        const pending = page.rows().find((r) => r.upload)!;
        const img = pending.shadowRoot!.querySelector<HTMLImageElement>('.shot-frame > img.shot')!;
        // The scaled copy, at the picture's own shape: the same box the sent
        // row reserves from the same numbers.
        expect(img.getAttribute('src')).toBe('blob:shot-1');
        expect(img.getAttribute('style')).toContain('width: 320px; height: auto; aspect-ratio: 160 / 120');
        // The progress is over the picture, the cancel in its middle.
        const veil = pending.shadowRoot!.querySelector('.shot-frame .veil')!;
        const ring = (await inRing(veil, '[role=progressbar]'))!;
        expect(ring.getAttribute('aria-valuenow')).toBe('25');
        expect(ring.querySelector('button[title=Cancel]')).toBeTruthy();
        // Its numbers under the ring (2026-12-05), no "Uploading 25%" footer.
        expect(await ringText(veil)).toBe('2 B / 8 B · 25%');
        // No bar under it, and no second Cancel in the footer.
        expect(pending.shadowRoot!.querySelector('.bubble > progress')).toBeNull();
        expect(pending.shadowRoot!.querySelector('.meta')).toBeNull();
        const gutter = !!pending.shadowRoot!.querySelector('.row--own > .gutter');

        finish();
        await until(() => page.store.state.uploads.length === 0);
        const sent = fileRow(page.store.state.messages)!;
        await until(() => page.store.state.transfers[urlOf(sent)]?.state === 'done');
        await page.drawn();
        const row = page.rows().find((r) => r.message?.timestamp === sent.timestamp)!;
        const final = row.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!;
        // Same box: the same shape, from a copy scaled the same way.
        expect(final.getAttribute('style')).toBe(img.getAttribute('style'));
        // The sender's gutter as the sent row has it, so nothing moves sideways.
        expect(!!row.shadowRoot!.querySelector('.row--own > .gutter')).toBe(gutter);
        await page.backend.stop();
    });

    it('a picture sent by path keeps that box on the backend\'s row while it goes up, with the progress over it', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true, latencyMs: 40 });
        const page = await boot(transport);
        page.store.sendFile([png()]);
        await until(() => {
            const m = fileRow(page.store.state.messages);
            return !!m && transferOf(page.store.state.direct, m)?.state === 'active';
        });
        await page.drawn();
        const m = fileRow(page.store.state.messages)!;
        const row = page.rows().find((r) => r.message?.timestamp === m.timestamp)!;
        const img = row.shadowRoot!.querySelector<HTMLImageElement>('.shot-frame > img.shot')!;
        expect(img.getAttribute('src')).toBe('blob:shot-1');
        expect(img.getAttribute('style')).toContain('width: 320px; height: auto; aspect-ratio: 160 / 120');
        expect(await inRing(row.shadowRoot!.querySelector('.shot-frame'), '[role=progressbar] button[title=Cancel]')).toBeTruthy();
        // Not the file card it used to turn into while it went up.
        expect(row.shadowRoot!.querySelector('.attachment--direct')).toBeNull();
        await until(() => page.store.state.transfers[urlOf(fileRow(page.store.state.messages))]?.state === 'done');
        await page.drawn();
        expect(row.shadowRoot!.querySelector('img.shot')!.getAttribute('style')).toBe(img.getAttribute('style'));
        expect(row.shadowRoot!.querySelector('img.shot')!.getAttribute('src')).toBe('blob:shot-1');
        await page.backend.stop();
    });
});

describe('the gutter beside a picture going up', () => {
    it('is the sent row\'s: our picture at the foot of our run, the row before it no longer the foot', async () => {
        const page = await boot(new MockTransport({ autoScript: false }));
        answer = () => {}; // held: the row stays pending
        page.store.sendFile([png()]);
        await until(() => !!page.store.state.uploads[0]?.preview);
        const me = 'me@another.im';
        const own = { timestamp: 1, is_outgoing: true, from_jid: me, body: 'hi', content: { type: 'text', body: 'hi' } } as unknown as Message;
        page.view.messages = [own];
        await page.drawn();
        const [sent, pending] = page.rows();
        expect(sent!.avatarJid).toBe(me);
        expect(sent!.showAvatar).toBe(false);
        expect(pending!.upload).toBeTruthy();
        expect(pending!.avatarJid).toBe(me);
        expect(pending!.showAvatar).toBe(true);
        expect(pending!.shadowRoot!.querySelector('.row--own > .gutter aim-avatar')).toBeTruthy();
        await page.backend.stop();
    });
});

describe('a picture the page uploads itself, at 100%', () => {
    it('gives way to its message as soon as libtacky has stored it with the url, and only one bubble shows meanwhile', async () => {
        const page = await boot(new MockTransport({ autoScript: false }));
        const t0 = Date.now();
        page.store.sendFile([png()]);
        await until(() => page.store.state.uploads.length === 0);
        // Not the ten-second guard: the `<Edited>` quoting the url ended it.
        expect(Date.now() - t0).toBeLessThan(2000);
        const sent = fileRow(page.store.state.messages)!;
        expect(urlOf(sent)).toContain('/mock-upload/shot.png');
        await page.drawn();
        expect(page.rows().filter((r) => r.upload)).toEqual([]);
        // One bubble for the file, drawing the picture.
        const mine = page.rows().filter((r) => r.message && fileRow([r.message]));
        expect(mine).toHaveLength(1);
        expect(mine[0]!.shadowRoot!.textContent).not.toContain('Uploading');
        await until(() => page.store.state.transfers[urlOf(sent)]?.state === 'done');
        await page.backend.stop();
    });

    it('while it is landing, the page\'s row is the only bubble for it', async () => {
        const page = await boot(new MockTransport({ autoScript: false }));
        const view = page.view;
        const url = 'https://example.org/upload/shot.png';
        // The page's row, uploaded (its url known), and the backend's row
        // for it first as `<New>` brings it -- url still empty -- then with
        // the url, before the page's row has gone.
        view.uploads = [
            { id: 'up-9', chat: PAVEL, name: 'shot.png', size: 8, mime: 'image/png', preview: 'blob:p', width: 640, height: 480, url, path: '', loaded: 8, total: 8, error: '' },
        ];
        const twin = (u: string) =>
            ({
                timestamp: 7_000_000,
                is_outgoing: true,
                from_jid: '',
                server_status: u ? 'pending' : 'uploading',
                content: { type: 'media', caption: '', attachments: [{ type: 'image', url: u, path: '', name: 'shot.png', size: 8, mime: 'image/png' }] },
            }) as unknown as Message;
        for (const u of ['', url]) {
            view.messages = [...page.store.state.messages, twin(u)];
            await page.drawn();
            expect(page.rows().filter((r) => r.message?.timestamp === 7_000_000)).toEqual([]);
            expect(page.rows().filter((r) => r.upload)).toHaveLength(1);
        }
        // Another picture of ours, of another name, is not hidden.
        const other = twin('');
        other.content!.attachments![0]!.name = 'other.png';
        view.messages = [...page.store.state.messages, other];
        await page.drawn();
        expect(page.rows().filter((r) => r.message?.timestamp === 7_000_000)).toHaveLength(1);
        await page.backend.stop();
    });

    it('a failed upload stays, failed, with Retry over the picture and in the footer; Retry sends it', async () => {
        const page = await boot(new MockTransport({ autoScript: false }));
        answer = (x) => {
            x.progress(8, 8);
            x.finish(500);
        };
        page.store.sendFile([png()]);
        await until(() => !!page.store.state.uploads[0]?.error);
        await page.drawn();
        const pending = page.rows().find((r) => r.upload)!;
        // Why, under the bubble, with Remove and Retry.
        expect(pending.shadowRoot!.querySelector('.upload-failed .why')!.textContent).toBe(page.store.state.uploads[0]!.error);
        const retryOver = (await inRing(pending.shadowRoot!.querySelector('.shot-frame'), '.ring--failed'))!;
        expect(retryOver.title).toBe('Retry');
        const footer = [...pending.shadowRoot!.querySelectorAll('.upload-failed button')].map((b) => b.textContent?.trim());
        expect(footer).toEqual(['Remove', 'Retry']);
        // The picture is still the same box.
        expect(pending.shadowRoot!.querySelector('img.shot')!.getAttribute('style')).toContain('width: 320px; height: auto; aspect-ratio: 160 / 120');

        answer = (x) => x.finish(201);
        retryOver.click();
        await until(() => page.store.state.uploads.length === 0 && !!urlOf(fileRow(page.store.state.messages)));
        expect(calls.map((c) => c.method)).toEqual(['PUT', 'PUT']);
        await page.backend.stop();
    });
});

/*
 * Two different pictures sent together show two pictures while they go up
 * (2026-10-21, the user: "when we uploading multiple images - in previews
 * there are SAME images shown"). The backend's album row, where the backend
 * uploads, was handed one page copy for the whole row -- the one lent under
 * its first file's path -- and every tile drew it until the urls landed.
 */
describe('two different pictures going up', () => {
    const photo = (name: string, byte: number) =>
        new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, byte, byte, byte, byte])], name, { type: 'image/png' });
    const pair = () => [photo('beach.png', 1), photo('forest.png', 2)];
    /** The picture each bubble of ours going up draws, in order. */
    const drawnShots = (page: Page) =>
        page
            .rows()
            .flatMap((r) => [...r.shadowRoot!.querySelectorAll<HTMLImageElement>('img.shot')])
            .map((img) => img.getAttribute('src'));

    it('as an album the backend uploads: each tile its own picture while the album row is going up', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true, latencyMs: 40 });
        const page = await boot(transport);
        page.store.sendAlbum(pair());
        await until(() => {
            const m = fileRow(page.store.state.messages);
            return !!m && m.content!.attachments!.length === 2 && transferOf(page.store.state.direct, m)?.state === 'active';
        });
        await page.drawn();
        const m = fileRow(page.store.state.messages)!;
        expect(m.content!.attachments!.map((a) => a.url)).toEqual(['', '']);
        const row = page.rows().find((r) => r.message?.timestamp === m.timestamp)!;
        const tiles = [...row.shadowRoot!.querySelectorAll<HTMLImageElement>('.album img.shot')].map((img) => img.getAttribute('src'));
        expect(tiles).toEqual(['blob:shot-1', 'blob:shot-2']);
        // Up: each tile keeps the copy it had.
        await until(() =>
            fileRow(page.store.state.messages)!.content!.attachments!.every((a) => !!a.url && page.store.state.transfers[a.url]?.state === 'done'),
        );
        await page.drawn();
        const sent = [...page.rows().find((r) => r.message?.timestamp === m.timestamp)!.shadowRoot!.querySelectorAll<HTMLImageElement>('.album img.shot')].map((img) => img.getAttribute('src'));
        expect(sent).toEqual(['blob:shot-1', 'blob:shot-2']);
        await page.backend.stop();
    });

    it('as two files the backend uploads: each row its own picture while they go up', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true, latencyMs: 40 });
        const page = await boot(transport);
        page.store.sendFile(pair());
        await until(() => {
            const own = page.store.state.messages.filter((m) => m.is_outgoing && m.content?.attachments?.length);
            return own.length === 2 && own.every((m) => transferOf(page.store.state.direct, m)?.state === 'active');
        });
        await page.drawn();
        expect(drawnShots(page)).toEqual(['blob:shot-1', 'blob:shot-2']);
        await page.backend.stop();
    });

    for (const album of [false, true]) {
        it(`as ${album ? 'an album' : 'two files'} the page uploads itself: each pending row its own picture`, async () => {
            const page = await boot(new MockTransport({ autoScript: false }));
            answer = () => {}; // held: the rows stay pending
            if (album) page.store.sendAlbum(pair());
            else page.store.sendFile(pair());
            await until(() => page.store.state.uploads.length === 2 && page.store.state.uploads.every((u) => !!u.preview));
            await page.drawn();
            const previews = page.store.state.uploads.map((u) => u.preview);
            expect(new Set(previews).size).toBe(2);
            expect(drawnShots(page)).toEqual(previews);
            await page.backend.stop();
        });
    }
});

/*
 * Two pictures pasted in a row on Android (r14, tester og9jcr2gy, app
 * 0.8.11: "a message with two pictures inserted by a long tap was not sent
 * correctly; only one message with the LAST photo went; and Retry does not
 * work"). Android's WebView hands a pasted picture over as a reference to
 * the clipboard's content:// item, readable only while that item is on the
 * clipboard: copying the second picture took the first one's bytes away,
 * the first failed "Could not read" and the second went as a file of its
 * own; Retry read the same dead reference and failed the same way.
 */
describe('two pictures pasted in a row (r14)', () => {
    /** The clipboard's loan: a file readable only while `on.held`. */
    function lent(name: string, byte: number, on: { held: boolean }): File {
        const gone = () => Promise.reject(new DOMException('The clipboard item is gone', 'NotReadableError'));
        const f = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, byte, byte, byte, byte])], name, { type: 'image/png' });
        const arrayBuffer = f.arrayBuffer.bind(f);
        const slice = f.slice.bind(f);
        return Object.assign(f, {
            arrayBuffer: () => (on.held ? arrayBuffer() : gone()),
            text: () => (on.held ? f.text() : gone()),
            slice: (...a: Parameters<File['slice']>) => {
                if (on.held) return slice(...a);
                return Object.assign(new Blob([]), { arrayBuffer: gone, text: gone, size: f.size });
            },
        });
    }

    async function paste(page: Page, file: File) {
        const area = page.composer().shadowRoot!.querySelector('textarea')!;
        const e = new Event('paste', { bubbles: true, cancelable: true, composed: true });
        Object.defineProperty(e, 'clipboardData', { value: { files: [file], items: [], types: ['Files', 'image/png'], getData: () => '' } });
        area.dispatchEvent(e);
    }

    it('both go, as one album, though the clipboard took the first one back', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        const first = { held: true };
        await paste(page, lent('Screenshot_1.png', 1, first));
        await until(() => page.composer().tray.length === 1);
        // The second picture copied: the first one's loan ends.
        first.held = false;
        await paste(page, lent('Screenshot_2.png', 2, { held: true }));
        await until(() => page.composer().tray.length === 2);
        expect(page.composer().tray.map((q) => q.name)).toEqual(['Screenshot_1.png', 'Screenshot_2.png']);
        await page.composer().updateComplete;
        page.composer().shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => fileRow(page.store.state.messages)?.content?.attachments?.length === 2);
        const atts = fileRow(page.store.state.messages)!.content!.attachments!;
        expect(atts.map((a) => a.name)).toEqual(['Screenshot_1.png', 'Screenshot_2.png']);
        expect(page.store.state.uploads.filter((u) => u.error)).toEqual([]);
        await page.backend.stop();
    });

    it('Retry of a file whose bytes are gone keeps its row and says so, rather than failing the same way again', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        const dead = lent('Screenshot_1.png', 1, { held: false });
        page.store.sendFile([dead]);
        await until(() => !!page.store.state.uploads[0]?.error);
        const id = page.store.state.uploads[0]!.id;
        expect(page.store.state.uploads[0]!.error).toBe('Could not read Screenshot_1.png');
        page.store.retryUpload(id);
        await until(() => page.store.state.uploads[0]?.error === 'Screenshot_1.png can no longer be read. Attach it again.');
        // The same row, not a new one failing as the first did.
        expect(page.store.state.uploads.map((u) => u.id)).toEqual([id]);
        expect(fileRow(page.store.state.messages)).toBeUndefined();
        await page.backend.stop();
    });
});

/*
 * A pasted picture that came out empty (issue #193, 0.9.0-rc6: "the message
 * shows the file name and a progress bar, then disappears"; the toast
 * "send_file: the file is empty: image-497.png"; the picture and its caption
 * lost, no Retry). The webview handed the page a 0-byte "image.png"; it went
 * into the tray, was written out as nothing, and libtacky refused it before
 * any row -- a notify's error, so the page's row went with its timer.
 */
describe('a pasted picture with no bytes (issue #193)', () => {
    const empty = () => new File([], 'image.png', { type: 'image/png' });

    async function paste(page: Page, files: File[], items: File[] = []) {
        const area = page.composer().shadowRoot!.querySelector('textarea')!;
        const e = new Event('paste', { bubbles: true, cancelable: true, composed: true });
        Object.defineProperty(e, 'clipboardData', {
            value: { files, items: items.map((f) => ({ kind: 'file', getAsFile: () => f })), types: ['Files', 'image/png'], getData: () => '' },
        });
        area.dispatchEvent(e);
    }

    it('never reaches the tray; the reader is told to copy it again', async () => {
        const page = await boot(new MockTransport({ autoScript: false, hostUploads: true }));
        await paste(page, [empty()]);
        await until(() => page.store.ui.state.toast !== '');
        expect(page.store.ui.state.toast).toBe('The pasted file could not be read. Copy it again.');
        expect(page.composer().tray).toEqual([]);
        await page.backend.stop();
    });

    it('takes the host clipboard\'s picture instead, where the shell has one', async () => {
        const page = await boot(new MockTransport({ autoScript: false, hostUploads: true }));
        const bytes = new Uint8Array(await png().arrayBuffer());
        page.composer().clipboardImage = async () => bytes;
        await page.composer().updateComplete;
        await paste(page, [empty()]);
        await until(() => page.composer().tray.length === 1);
        expect(page.composer().tray[0]!.size).toBe(bytes.byteLength);
        expect(page.store.ui.state.toast).toBe('');
        await page.backend.stop();
    });

    it('takes the item that has the bytes when `files` lists only an empty one', async () => {
        const page = await boot(new MockTransport({ autoScript: false, hostUploads: true }));
        await paste(page, [empty()], [png()]);
        await until(() => page.composer().tray.length === 1);
        expect(page.composer().tray[0]!.size).toBe(8);
        await page.backend.stop();
    });

    it('a file sent with no bytes keeps its row, its caption, the reason and Retry; nothing goes to the backend', async () => {
        const page = await boot(new MockTransport({ autoScript: false, hostUploads: true }));
        page.store.sendFile([empty()], { caption: 'Meet at the entrance' });
        await until(() => !!page.store.state.uploads[0]?.error);
        const row = page.store.state.uploads[0]!;
        expect(row.error).toBe('Could not read image.png');
        expect(row.caption).toBe('Meet at the entrance');
        expect(fileRow(page.store.state.messages)).toBeUndefined();
        await page.drawn();
        const pending = page.rows().find((r) => r.upload)!;
        expect(pending.shadowRoot!.textContent).toContain('Meet at the entrance');
        expect([...pending.shadowRoot!.querySelectorAll('.upload-failed button')].map((b) => b.textContent?.trim())).toContain('Retry');
        // Retry would only fail the same way: the row stays and says so.
        page.store.retryUpload(row.id);
        await until(() => page.store.state.uploads[0]?.error === 'image.png can no longer be read. Attach it again.');
        expect(page.store.state.uploads.map((u) => u.id)).toEqual([row.id]);
        await page.backend.stop();
    });

    it('a send the backend refuses before any row stays on the page\'s row with the reason, past its timer', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const page = await boot(new MockTransport({ autoScript: false, hostUploads: true }));
            // It says 8 bytes and reads as none: the copy the backend gets is empty.
            const hollow = Object.assign(png(), { arrayBuffer: async () => new ArrayBuffer(0) });
            page.store.sendFile([hollow], { caption: 'Meet at the entrance' });
            await until(() => !!page.store.state.uploads[0]?.error);
            expect(page.store.state.uploads[0]!.error).toMatch(/^the file is empty: \S*shot\.png$/);
            expect(page.store.state.uploads[0]!.caption).toBe('Meet at the entrance');
            // The timer that retires a row handed over leaves a failed one be.
            vi.advanceTimersByTime(11_000);
            expect(page.store.state.uploads).toHaveLength(1);
            expect(fileRow(page.store.state.messages)).toBeUndefined();
            await page.backend.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});
