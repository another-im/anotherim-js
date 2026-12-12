// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { APPS_MAX, APPS_MAX_BYTES, apps } from '../src/state/apps.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { memoryShelfCache, sha256Hex } from '../src/state/synced-shelf.js';
import { waitUntil } from './timing.js';

/*
 * The saved apps (DESIGN §5 of webapps-1212): per account on the synced
 * shelf as the saved GIFs are (`app/<sha256>` {name, size, added, url}),
 * named and drawn by libtacky's `webxdc inspect` on the bytes, sent again
 * by `webxdc send_app`; bounds refused as "Storage full", never evicting.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const KEY = 'ab'.repeat(44);
const POLL = { name: 'Poll', source_code_url: 'https://codeberg.org/webxdc/poll', icon: 'iVBO', icon_mime: 'image/png', files: [], size: 9 };

function fakeTransfer() {
    const server = new Map<string, Uint8Array>();
    let n = 0;
    return {
        server,
        upload: vi.fn(async (_acc: string, blob: Blob) => {
            const url = `aesgcm://upload.another.im/u/${++n}/f#${KEY}`;
            server.set(url, new Uint8Array(await blob.arrayBuffer()));
            return url;
        }),
        download: vi.fn(async (_acc: string, url: string) => server.get(url)!),
        keep: vi.fn(async () => {}),
    };
}

async function onMock(opts: { files?: boolean; kind?: string } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await syncStore(store).ready();
    const toast = vi.spyOn(store.ui, 'toast');
    vi.spyOn(store, 'attachmentBytes').mockImplementation(async (url: string) => new TextEncoder().encode(`bytes of ${url}`));
    let n = 0;
    if (opts.files === false) vi.spyOn(store.backend, 'files', 'get').mockReturnValue(undefined);
    else vi.spyOn(store.backend, 'files', 'get').mockReturnValue({ put: vi.fn(async (name: string) => `/xfer/${++n}-${name}`) } as never);
    const inspect = vi.spyOn(store.api.wire.webxdc, 'inspect').mockResolvedValue(POLL as never);
    const sendApp = vi.spyOn(store.api.wire.webxdc, 'send_app').mockResolvedValue('app-id' as never);
    if (opts.kind) {
        const real = store.state;
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, chats: [{ acc: ACC, jid: PAVEL, kind: opts.kind }] } as never);
    }
    const transfer = fakeTransfer();
    const a = apps(store, { cache: memoryShelfCache(), transfer });
    return { backend, store, toast, inspect, sendApp, transfer, a };
}

afterEach(() => vi.restoreAllMocks());

describe('the saved apps', () => {
    it('keeps an app from a message in the account’s list as app/<sha256>, named and drawn by libtacky’s reader, once per bytes', async () => {
        const { backend, store, toast, inspect, transfer, a } = await onMock();
        await a.saveFromMessage(ACC, { url: 'https://x/poll.xdc', name: 'poll.xdc' });
        expect(toast).toHaveBeenLastCalledWith('App saved');
        expect(inspect).toHaveBeenCalledOnce();
        expect(inspect.mock.calls[0]![0]).toEqual({ acc: ACC, path: '/xfer/1-poll.xdc' });
        expect(a.list(ACC)).toMatchObject([{ name: 'Poll', file: 'poll.xdc', icon: 'data:image/png;base64,iVBO', source: 'https://codeberg.org/webxdc/poll', state: 'ready' }]);
        const id = await sha256Hex(new TextEncoder().encode('bytes of https://x/poll.xdc'));
        const entry = JSON.parse(syncStore(store).get(ACC, `app/${id}`)!.value) as Record<string, unknown>;
        expect(Object.keys(entry)).toEqual(['name', 'size', 'added', 'url']);
        expect(entry).toMatchObject({ name: 'poll.xdc', url: `aesgcm://upload.another.im/u/1/f#${KEY}` });
        expect(a.list('other@another.im')).toEqual([]);
        await a.saveFromMessage(ACC, { url: 'https://x/poll.xdc', name: 'poll.xdc' });
        expect(a.list(ACC)).toHaveLength(1);
        expect(transfer.upload).toHaveBeenCalledOnce();
        await a.saveFromMessage(ACC, { url: 'https://x/other.xdc', name: 'other' });
        expect(a.list(ACC).map((x) => x.file).sort()).toEqual(['other.xdc', 'poll.xdc']);
        await a.remove(ACC, id);
        expect(a.list(ACC).map((x) => x.file)).toEqual(['other.xdc']);
        await backend.stop();
    });

    it("an app another device saved: fetched, then named by this device's reader", async () => {
        const { backend, inspect, transfer, a } = await onMock();
        const bytes = new TextEncoder().encode('zip from the phone');
        const id = await sha256Hex(bytes);
        const url = `aesgcm://upload.another.im/u/9/p#${KEY}`;
        transfer.server.set(url, bytes);
        await backend.request('mock', 'syncRemote', { acc: ACC, key: `app/${id}`, value: JSON.stringify({ name: 'poll.xdc', size: bytes.length, added: 5, url }) });
        await waitUntil(() => a.list(ACC).length === 1);
        expect(a.list(ACC)[0]).toMatchObject({ name: 'poll', state: 'loading' });
        await waitUntil(() => a.list(ACC)[0]!.state === 'ready');
        expect(a.list(ACC)[0]).toMatchObject({ name: 'Poll', icon: 'data:image/png;base64,iVBO' });
        expect(inspect).toHaveBeenCalledOnce();
        await backend.stop();
    });

    it('an app card of a message we sent: its file kept where it is, no copy', async () => {
        const { backend, transfer, a } = await onMock();
        const url = `aesgcm://upload.another.im/u/4/mine#${KEY}`;
        await a.saveFromMessage(ACC, { url, name: 'poll.xdc', own: true });
        expect(transfer.keep).toHaveBeenCalledWith(ACC, url, true);
        expect(transfer.upload).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('hands the archive over whole where the backend has no files', async () => {
        const { backend, inspect, a } = await onMock({ files: false });
        await a.saveFromMessage(ACC, { url: 'https://x/a.xdc', name: 'a.xdc' });
        expect(inspect.mock.calls[0]![0]).toEqual({ acc: ACC, data: btoa('bytes of https://x/a.xdc') });
        await backend.stop();
    });

    it(`past ${APPS_MAX} apps, or ${APPS_MAX_BYTES} bytes of them, "Storage full": nothing is removed`, async () => {
        const { backend, toast, a } = await onMock();
        for (let i = 0; i < APPS_MAX; i++) await a.saveFromMessage(ACC, { url: `https://x/${i}.xdc`, name: `${i}.xdc` });
        expect(a.list(ACC)).toHaveLength(APPS_MAX);
        await a.saveFromMessage(ACC, { url: 'https://x/more.xdc', name: 'more.xdc' });
        expect(toast).toHaveBeenLastCalledWith('Storage full', 5000);
        expect(a.list(ACC)).toHaveLength(APPS_MAX);
        expect(a.list(ACC).some((x) => x.file === '0.xdc')).toBe(true);
        await backend.stop();
    });

    it('refuses a file that is no .xdc', async () => {
        const { backend, toast, a } = await onMock();
        await a.addFile(ACC, new File(['x'], 'cat.gif'));
        expect(toast).toHaveBeenLastCalledWith('Could not save the app: An app is a .xdc file.', 5000);
        await backend.stop();
    });

    it('sends a saved app into the chat as an app, never into a secret chat', async () => {
        const { backend, sendApp, a } = await onMock();
        await a.addFile(ACC, new File(['zip'], 'poll.xdc'));
        await a.sendSaved(ACC, PAVEL, a.list(ACC)[0]!.id);
        expect(sendApp).toHaveBeenCalledWith({ acc: ACC, jid: PAVEL, path: '/xfer/2-poll.xdc' });
        await backend.stop();
        const secret = await onMock({ kind: 'secret' });
        await secret.a.sendFile(ACC, PAVEL, new File(['zip'], 'poll.xdc'));
        expect(secret.sendApp).not.toHaveBeenCalled();
        expect(secret.toast).toHaveBeenLastCalledWith('A secret chat carries text only.', 5000);
        await secret.backend.stop();
    });

    it('says why libtacky refused an app', async () => {
        const { backend, sendApp, toast, a } = await onMock();
        sendApp.mockRejectedValueOnce(new Error('WEBXDC ENCRYPTED the chat reads OMEMO 0.3 alone'));
        await a.sendFile(ACC, PAVEL, new File(['zip'], 'poll.xdc'));
        expect(toast).toHaveBeenLastCalledWith('Could not send the app: Apps cannot run in this encrypted chat.', 5000);
        await backend.stop();
    });
});
