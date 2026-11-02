// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keptImage, TackyApi } from '../src/protocol/api.js';
import { Backend } from '../src/protocol/backend.js';
import { toBase64 } from '../src/protocol/bytes.js';
import { httpGet } from '../src/protocol/http.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Attachments } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { WAIT } from './timing.js';

/*
 * The user, 2026-10-15, on the 0.5.1 builds: "cached pictures after
 * restart does not show. but if you click - they shown." A picture drawn
 * once has its thumbnail kept in the account's store (`file
 * set_thumbnail`), and the next run draws the row from it (`file
 * get_thumbnail`) without reading the original. libtacky up to rc4 keeps
 * the base64 text it was sent rather than the bytes, so what came back was
 * an image of text: a blank bubble, while the viewer, which reads the
 * original from the cache, showed the picture. The mock answers as rc4
 * does.
 */

vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpGet: vi.fn(async () => {
        throw new Error('no download expected');
    }),
}));

const MIRA = 'mira@example.org';
const POND = 'https://example.org/upload/pond.jpg';
const SECRET = 'aesgcm://example.org/upload/secret.jpg#' + '00'.repeat(12) + '11'.repeat(32);
/** A PNG's signature and a little after it: what a kept thumbnail is. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

/** The blobs behind every object URL made, by url. */
const blobs = new Map<string, Blob>();
let made = 0;
beforeEach(() => {
    blobs.clear();
    vi.mocked(httpGet).mockClear();
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b: Blob | MediaSource) => {
        const u = `blob:kept-${++made}`;
        blobs.set(u, b as Blob);
        return u;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});
afterEach(() => {
    vi.restoreAllMocks();
});

async function bytesOf(src: string): Promise<Uint8Array> {
    const b = blobs.get(src);
    if (!b) throw new Error(`no blob behind ${src}`);
    return new Uint8Array(await b.arrayBuffer());
}

/** A store over `transport` with `jid` open and its page drawn, as the shell boots one. */
async function boot(transport: MockTransport, jid: string) {
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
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
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll('aim-message-row')];
    const stop = async () => {
        view.remove();
        await backend.stop();
    };
    return { backend, store, view, rows, stop };
}

describe('a picture drawn before a restart', () => {
    it('is drawn in the feed from its kept thumbnail after the restart, with nothing downloaded', async () => {
        const transport = new MockTransport({ autoScript: false });
        // The run before: the row's thumbnail kept in the store.
        const first = await boot(transport, MIRA);
        first.store.api.fileKeepThumbnail(ACCOUNT, POND, PNG, 'image/png', 640, 480);
        await new Promise((r) => setTimeout(r, 20));
        await first.stop();

        const again = await boot(transport, MIRA);
        await until(() => again.store.state.transfers[POND]?.state === 'done');
        const tr = again.store.state.transfers[POND]!;
        expect(tr).toMatchObject({ width: 640, height: 480 });
        expect([...(await bytesOf(tr.src))]).toEqual([...PNG]);

        await until(() => again.rows().some((r) => r.message?.content?.attachments?.[0]?.url === POND));
        const row = again.rows().find((r) => r.message?.content?.attachments?.[0]?.url === POND)!;
        await row.updateComplete;
        const img = [...row.shadowRoot!.querySelectorAll('img')].find((i) => i.getAttribute('src') === tr.src);
        expect(img).toBeTruthy();
        expect(httpGet).not.toHaveBeenCalled();
        await again.stop();
    });

    it('is drawn the same for an encrypted (aesgcm://) share, read from the store and not fetched', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const api = new TackyApi(backend);
        api.fileKeepThumbnail(ACCOUNT, SECRET, PNG, 'image/webp', 300, 200);
        await new Promise((r) => setTimeout(r, 20));

        // A fresh page: nothing in memory.
        const a = new Attachments(api, () => {});
        a.useAccount(() => ACCOUNT);
        a.useOwnDomain(() => 'another.im');
        a.want(SECRET, { auto: true, from: MIRA, mime: 'image/jpeg' });
        await until(() => a.get(SECRET)?.state === 'done');
        expect(a.get(SECRET)).toMatchObject({ width: 300, height: 200 });
        expect([...(await bytesOf(a.get(SECRET)!.src))]).toEqual([...PNG]);
        expect(httpGet).not.toHaveBeenCalled();
        await backend.stop();
    });
});

describe('keptImage', () => {
    it('takes an image as it is, and base64 text of one decoded', () => {
        const png = new Uint8Array(PNG);
        expect(keptImage(png)).toBe(png);
        const text = new TextEncoder().encode(toBase64(png));
        expect([...keptImage(new Uint8Array(text))]).toEqual([...PNG]);
        const other = new TextEncoder().encode('not an image');
        expect(keptImage(new Uint8Array(other))).toEqual(other);
    });
});
