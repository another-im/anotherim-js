// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { APP_ACCEPT, APP_ACCEPT_ANDROID, APP_MAX_BYTES, APPS_MAX, appAccept, apps } from '../src/state/apps.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { memoryShelfCache, sha256Hex } from '../src/state/synced-shelf.js';
import { waitUntil } from './timing.js';
import { fakeTransfer } from './shelf-fakes.js';

/*
 * The saved apps (DESIGN §5 of webapps-1212): per account on the synced
 * shelf as the saved GIFs are (`app/<sha256>` {name, size, added, key, iv,
 * parts}, the bytes in the account's PEP),
 * named and drawn by libtacky's `webxdc inspect` on the bytes, sent again
 * by `webxdc send_app`; the count refused as "Storage full", never
 * evicting, one past 4 MiB as "Too large to save".
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const POLL = { name: 'Poll', source_code_url: 'https://codeberg.org/webxdc/poll', icon: 'iVBO', icon_mime: 'image/png', files: [], size: 9 };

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
        expect(Object.keys(entry)).toEqual(['name', 'size', 'added', 'key', 'iv', 'parts']);
        expect(entry).toMatchObject({ name: 'poll.xdc', key: 'a'.repeat(64), iv: 'b'.repeat(24), parts: [expect.stringMatching(/^[0-9a-f]{64}$/)] });
        expect(a.list('other@another.im')).toEqual([]);
        await a.saveFromMessage(ACC, { url: 'https://x/poll.xdc', name: 'poll.xdc' });
        expect(a.list(ACC)).toHaveLength(1);
        expect(transfer.put).toHaveBeenCalledOnce();
        await a.saveFromMessage(ACC, { url: 'https://x/other.xdc', name: 'other' });
        expect(a.list(ACC).map((x) => x.file).sort()).toEqual(['other.xdc', 'poll.xdc']);
        await a.remove(ACC, id);
        expect(a.list(ACC).map((x) => x.file)).toEqual(['other.xdc']);
        expect(transfer.drop).toHaveBeenCalledWith(ACC, id, 1);
        await backend.stop();
    });

    it("an app another device saved: its entry's name until shown, then fetched and named by this device's reader", async () => {
        const { backend, inspect, transfer, a } = await onMock();
        const bytes = new TextEncoder().encode('zip from the phone');
        const id = await sha256Hex(bytes);
        transfer.server.set(id, bytes);
        const parts = ['c'.repeat(64)];
        await backend.request('mock', 'syncRemote', { acc: ACC, key: `app/${id}`, value: JSON.stringify({ name: 'poll.xdc', size: bytes.length, added: 5, key: 'a'.repeat(64), iv: 'b'.repeat(24), parts }) });
        await waitUntil(() => a.list(ACC).length === 1);
        expect(a.list(ACC)[0]).toMatchObject({ name: 'poll', state: 'remote' });
        expect(transfer.get).not.toHaveBeenCalled();
        a.want(ACC, id);
        await waitUntil(() => a.list(ACC)[0]!.state === 'ready');
        expect(transfer.get).toHaveBeenCalledOnce();
        expect(a.list(ACC)[0]).toMatchObject({ name: 'Poll', icon: 'data:image/png;base64,iVBO' });
        expect(inspect).toHaveBeenCalledOnce();
        await backend.stop();
    });

    it('one past 4 MiB: "Too large to save", nothing published', async () => {
        const { backend, toast, transfer, a } = await onMock();
        await a.addFile(ACC, new File([new Uint8Array(APP_MAX_BYTES + 1)], 'big.xdc'));
        expect(toast).toHaveBeenLastCalledWith('Too large to save', 5000);
        expect(transfer.put).not.toHaveBeenCalled();
        expect(a.list(ACC)).toEqual([]);
        await backend.stop();
    });

    it('hands the archive over whole where the backend has no files', async () => {
        const { backend, inspect, a } = await onMock({ files: false });
        await a.saveFromMessage(ACC, { url: 'https://x/a.xdc', name: 'a.xdc' });
        expect(inspect.mock.calls[0]![0]).toEqual({ acc: ACC, data: btoa('bytes of https://x/a.xdc') });
        await backend.stop();
    });

    it(`past ${APPS_MAX} apps the least recently used app makes room`, async () => {
        const { backend, toast, a } = await onMock();
        let now = 1_700_000_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
        for (let i = 0; i < APPS_MAX; i++) await a.saveFromMessage(ACC, { url: `https://x/${i}.xdc`, name: `${i}.xdc` });
        expect(a.list(ACC)).toHaveLength(APPS_MAX);
        await a.saveFromMessage(ACC, { url: 'https://x/more.xdc', name: 'more.xdc' });
        expect(toast).toHaveBeenCalledWith('Removed 1 old saved item to make room', 5000);
        expect(a.list(ACC)).toHaveLength(APPS_MAX);
        expect(a.list(ACC).some((x) => x.file === '0.xdc')).toBe(false);
        expect(a.list(ACC).some((x) => x.file === 'more.xdc')).toBe(true);
        await backend.stop();
    });

    it('refuses a file that is no .xdc and that libtacky’s reader refuses', async () => {
        const { backend, toast, inspect, transfer, a } = await onMock();
        inspect.mockRejectedValueOnce(new Error('WEBXDC INVALID not an app'));
        await a.addFile(ACC, new File(['x'], 'cat.gif'));
        expect(toast).toHaveBeenLastCalledWith('Could not save the app: An app is a .xdc file.', 5000);
        expect(transfer.put).not.toHaveBeenCalled();
        expect(a.list(ACC)).toEqual([]);
        await backend.stop();
    });

    it('takes a pick named without .xdc (an Android provider’s) when libtacky’s reader takes it, read once', async () => {
        const { backend, toast, inspect, a } = await onMock();
        await a.addFile(ACC, new File(['zip'], 'poll.zip', { type: 'application/zip' }));
        expect(toast).toHaveBeenLastCalledWith('App saved');
        expect(inspect).toHaveBeenCalledOnce();
        expect(a.list(ACC)).toMatchObject([{ name: 'Poll', file: 'poll.zip.xdc' }]);
        await backend.stop();
    });

    it('sends a picked file named without .xdc only when libtacky’s reader takes it', async () => {
        const { backend, toast, inspect, sendApp, a } = await onMock();
        inspect.mockRejectedValueOnce(new Error('WEBXDC INVALID not an app'));
        await a.sendFile(ACC, PAVEL, new File(['x'], 'notes.zip'));
        expect(sendApp).not.toHaveBeenCalled();
        expect(toast).toHaveBeenLastCalledWith('An app is a .xdc file.', 5000);
        await a.sendFile(ACC, PAVEL, new File(['zip'], 'poll'));
        expect(sendApp).toHaveBeenCalledWith({ acc: ACC, jid: PAVEL, path: expect.stringMatching(/-poll\.xdc$/) });
        // A .xdc by name goes as it is: libtacky reads it when it sends.
        inspect.mockClear();
        await a.sendFile(ACC, PAVEL, new File(['zip'], 'Poll.XDC'));
        expect(inspect).not.toHaveBeenCalled();
        expect(sendApp).toHaveBeenCalledTimes(2);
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

    it('in a browser tab sends an app by the page’s own upload, in a thread of its own', async () => {
        const { backend, store, sendApp, a } = await onMock();
        Object.defineProperty(backend, 'browser', { value: true });
        const sendFile = vi.spyOn(store, 'sendFile').mockImplementation(() => undefined);
        await a.sendFile(ACC, PAVEL, new File(['zip'], 'poll'));
        await a.sendFile(ACC, PAVEL, new File(['zip'], 'poll.xdc'));
        expect(sendApp).not.toHaveBeenCalled();
        const [first, second] = sendFile.mock.calls.map(([files, extra]) => ({ file: [...files][0]!, thread: extra?.thread }));
        expect([first!.file.name, first!.file.type]).toEqual(['poll.xdc', 'application/webxdc+zip']);
        expect(first!.thread).toMatch(/^[0-9a-f-]{36}$/);
        expect(second!.thread).not.toBe(first!.thread);
        await backend.stop();
    });

    it('says why libtacky refused an app', async () => {
        const { backend, sendApp, toast, a } = await onMock();
        sendApp.mockRejectedValueOnce(new Error('WEBXDC ENCRYPTED the chat reads OMEMO 0.3 alone'));
        await a.sendFile(ACC, PAVEL, new File(['zip'], 'poll.xdc'));
        expect(toast).toHaveBeenLastCalledWith('Could not send the app: Apps cannot run in this encrypted chat.', 5000);
        await backend.stop();
    });
});

describe('the app file input’s accept', () => {
    it('is the .xdc and its type on the desktop and in a browser, whose pickers filter by suffix', () => {
        expect(appAccept(false)).toBe(APP_ACCEPT);
        expect(APP_ACCEPT.split(',')).toEqual(['.xdc', 'application/webxdc+zip']);
        // Off the Android shell (this test's page), the desktop one.
        expect(appAccept()).toBe(APP_ACCEPT);
    });

    it('on Android offers the types a provider gives a .xdc, never greyed out: the webxdc type first, then the zip ones and the unknown one', () => {
        expect(appAccept(true)).toBe(APP_ACCEPT_ANDROID);
        const types = APP_ACCEPT_ANDROID.split(',');
        // The WebView's intent takes the first as its type: a MIME type, not a suffix.
        expect(types[0]).toBe('application/webxdc+zip');
        expect(types).toEqual(expect.arrayContaining(['application/zip', 'application/x-zip-compressed', 'application/x-zip', 'application/octet-stream', '.xdc']));
        expect(types.filter((x) => !x.startsWith('.')).every((x) => /^[a-z]+\/[a-z0-9.+-]+$/.test(x))).toBe(true);
    });
});
