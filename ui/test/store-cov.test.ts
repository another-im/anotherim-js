// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onStoreOpen, Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { dropFileShell, fakeFileShell } from './android-file-shell.js';
import { FakeXhr, installXhr, restoreXhr, rig, until, type Rig } from './state-cov-helpers-a.js';

/*
 * The store's less trodden paths, driven over the mock backend: a backend
 * that never says how its storage is, hooks that throw, files and albums
 * the page uploads itself, files taken away while they are being kept,
 * direct transfers, attachments let go and saved and copied, a call card's
 * "Call again", and the backend's file updates and method errors.
 */

const PAVEL = 'pavel@another.im';
const png = (name = 'shot.png') => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], name, { type: 'image/png' });
const txt = (name = 'notes.txt') => new File(['hello'], name, { type: 'text/plain' });

let r: Rig | null = null;
beforeEach(() => installXhr());
afterEach(async () => {
    restoreXhr();
    vi.restoreAllMocks();
    vi.useRealTimers();
    await r?.stop();
    r = null;
});

describe('the start', () => {
    it('is fatal, in words, when the storage never says how it is', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.fail('storage', 'status', 'the store is gone');
        await begun;
        expect(store.state.fatal).toMatch(/^storage\.status did not answer: .*the store is gone/);
        // Nothing else was asked of a backend in that state.
        expect(transport.calls('account', 'list')).toEqual([]);
    });

    it('keeps going past an open hook or a connected hook that throws', async () => {
        r = await rig();
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const ran: string[] = [];
        const off = onStoreOpen(() => {
            ran.push('hook');
            throw new Error('broken feature');
        });
        off();
        expect(ran.length).toBeGreaterThan(0);
        expect(error).toHaveBeenCalledWith('anotherim: a store-open hook threw', expect.any(Error));

        const seen: string[] = [];
        r.store.onConnected(() => {
            throw new Error('broken listener');
        });
        r.store.onConnected((acc) => seen.push(acc));
        r.transport.event('conn', 'State', { acc: r.acc, state: 'disconnected' });
        r.transport.event('conn', 'State', { acc: r.acc, state: 'connected' });
        expect(error).toHaveBeenCalledWith('anotherim: a connected hook threw', expect.any(Error));
        // The next hook still heard of it.
        expect(seen).toEqual([r.acc]);
    });

    it('says a backend method error in the console', async () => {
        r = await rig();
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        r.transport.event('error', 'MethodError', { module: 'roster', method: 'get', error: 'boom' });
        expect(error).toHaveBeenCalledWith('anotherim: backend method error', expect.objectContaining({ error: 'boom' }));
    });
});

describe('files the page uploads itself', () => {
    it('sends an album of uploaded urls, one send_album', async () => {
        r = await rig();
        await r.store.openChat(PAVEL);
        r.store.sendAlbum([png('a.png'), png('b.png')], 'the trip');
        await until(() => r!.transport.sentArgs('message', 'send_album').length > 0);
        const album = r.transport.sentArgs('message', 'send_album')[0]!;
        expect(album.caption).toBe('the trip');
        const items = album.files as Array<Record<string, unknown>>;
        expect(items.map((i) => i.name)).toEqual(['a.png', 'b.png']);
        // An OMEMO chat's: each file encrypted, its key in the url's fragment.
        expect(items.map((i) => String(i.url).replace(/#.*/, ''))).toEqual([
            'aesgcm://localhost:3000/mock-upload/a.png',
            'aesgcm://localhost:3000/mock-upload/b.png',
        ]);
        expect(FakeXhr.calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
    });

    it('drops the row of an upload the reader cancelled, and sends nothing for it', async () => {
        r = await rig();
        await r.store.openChat(PAVEL);
        // The PUT never answers until it is aborted.
        FakeXhr.answer = () => undefined;
        r.store.sendFile([txt()]);
        await until(() => FakeXhr.calls.some((c) => c.method === 'PUT'));
        const id = r.store.state.uploads[0]!.id;
        r.store.cancelUpload(id);
        await flush();
        expect(r.store.state.uploads).toEqual([]);
        expect(r.transport.sentArgs('message', 'send_file')).toEqual([]);
    });

    it('a scheduled file is handed over and its row goes at once', async () => {
        r = await rig();
        await r.store.openChat(PAVEL);
        const at = Math.floor(Date.now() / 1000) + 3600;
        r.store.sendFile([txt()], { at });
        await until(() => r!.transport.sentArgs('message', 'send_file').length > 0);
        expect(r.transport.sentArgs('message', 'send_file')[0]).toMatchObject({ name: 'notes.txt' });
        await until(() => r!.store.state.uploads.length === 0);
    });

    it('a file the page no longer holds cannot be uploaded for a row that needs it', async () => {
        r = await rig();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        r.transport.event('message', 'UploadNeeded', { acc: r.acc, chat: PAVEL, timestamp: 5, path: '/xfer/gone' });
        expect(warn).toHaveBeenCalledWith('anotherim: upload needed for a file this page no longer holds', '/xfer/gone');
        expect(r.transport.sentArgs('message', 'uploaded')).toEqual([]);
    });
});

describe('files the backend sends from a path', () => {
    it('a scheduled file is handed over by path and its row goes at once', async () => {
        r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        r.store.sendFile([txt()], { at: Math.floor(Date.now() / 1000) + 3600 });
        await until(() => r!.transport.sentArgs('message', 'send_file').length > 0);
        expect(String(r.transport.sentArgs('message', 'send_file')[0]!.path)).toMatch(/^\/outbox\//);
        await until(() => r!.store.state.uploads.length === 0);
    });

    it('lets a kept copy go when the reader cancelled while it was being kept', async () => {
        r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        const files = r.backend.files!;
        const keep = files.keep!.bind(files);
        const store = r.store;
        files.keep = async (name, bytes) => {
            const path = await keep(name, bytes);
            for (const u of store.state.uploads) store.cancelUpload(u.id);
            return path;
        };
        r.store.sendFile([txt()]);
        await until(() => r!.store.state.uploads.length === 0);
        await flush();
        expect(r.transport.sentArgs('message', 'send_file')).toEqual([]);
        expect(r.transport.outboxPaths).toEqual([]);

        // An album the same: neither file goes, nor the album.
        r.store.sendAlbum([txt('a.txt'), txt('b.txt')], '');
        await until(() => r!.store.state.uploads.length === 0);
        await flush();
        expect(r.transport.sentArgs('message', 'send_album')).toEqual([]);
        expect(r.transport.outboxPaths).toEqual([]);
    });

    it('keeps the row with the error when the file cannot be kept', async () => {
        r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        r.backend.files!.keep = async () => {
            throw new Error('disk full');
        };
        r.store.sendFile([txt()]);
        await until(() => !!r!.store.state.uploads[0]?.error);
        expect(r.store.state.uploads[0]!.error).toContain('disk full');
        expect(r.transport.sentArgs('message', 'send_file')).toEqual([]);
    });

    it("notes a file the backend could not read as gone, and passes on a secret chat's download progress", async () => {
        r = await rig({ hostUploads: true });
        r.transport.event('file', 'Update', { acc: r.acc, id: 1, state: 'failed', error: 'file not readable', localpath: '/outbox/1-x' });
        expect(r.store.state.goneFiles).toEqual({ '/outbox/1-x': true });
        // Another account's update is not this window's.
        r.transport.event('file', 'Update', { acc: 'someone@else', id: 2, state: 'failed', error: 'file not readable', localpath: '/outbox/2-y' });
        expect(r.store.state.goneFiles['/outbox/2-y']).toBeUndefined();
        // A secret chat's file: nothing is waiting on it here, so nothing changes.
        r.transport.event('file', 'Update', { acc: r.acc, id: 3, direction: 'download', url: 'mtproto:abc', loaded: 5, total: 10 });
        expect(r.store.state.transfers['mtproto:abc']).toBeUndefined();
    });
});

describe('direct transfers', () => {
    it('accepts, declines and cancels an offered file by its row', async () => {
        r = await rig();
        r.transport.event('file', 'Update', { acc: r.acc, id: 7, message: 100, message_id: 'r100', state: 'offered', transport: 'p2p', direction: 'download', total: 9 });
        r.transport.event('file', 'Update', { acc: r.acc, id: 8, message: 200, state: 'offered', transport: 'p2p', direction: 'download', total: 9 });
        expect(r.store.state.direct['r100']?.state).toBe('offered');
        r.store.acceptTransfer('r100');
        r.store.cancelTransfer('r100');
        r.store.declineTransfer('@200');
        await flush();
        expect(r.transport.sentArgs('file', 'accept')).toEqual([{ acc: r.acc, id: 7 }]);
        expect(r.transport.sentArgs('file', 'cancel')).toEqual([{ acc: r.acc, id: 7 }]);
        expect(r.transport.sentArgs('file', 'decline')).toEqual([{ acc: r.acc, id: 8 }]);
        expect(r.store.state.direct['@200']?.state).toBe('idle');
    });
});

describe('attachments', () => {
    it('lets go of an opened picture, forgets a cached one, and stops a fetch', async () => {
        r = await rig();
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        r.store.closeAttachment('blob:never-handed-out');
        expect(revoke).not.toHaveBeenCalled();
        r.store.cancelDownload('https://up.example/x.png');
        await r.store.uncacheAttachment('https://up.example/x.png');
        expect(r.store.state.transfers['https://up.example/x.png']).toBeUndefined();
    });

    it('saves bytes to Downloads in the Android app', async () => {
        r = await rig();
        const { files } = fakeFileShell();
        try {
            const name = await r.store.saveBytes('console.xml', new TextEncoder().encode('<x/>'), 'text/xml');
            expect(name).toBe('console.xml');
            expect(files[0]).toMatchObject({ name: 'console.xml', end: 'saved', title: 'Saved to Downloads' });
        } finally {
            dropFileShell();
        }
    });

    it("saves through the desktop shell's dialog, quietly when asked", async () => {
        r = await rig();
        const saved: Array<[string, number, unknown]> = [];
        r.backend.files!.save = async (name, bytes, options) => {
            saved.push([name, bytes.length, options]);
            return `/home/me/Downloads/${name}`;
        };
        expect(await r.store.saveBytes('log.xml', new Uint8Array(4), 'text/xml', { quiet: true })).toBe('/home/me/Downloads/log.xml');
        expect(saved).toEqual([['log.xml', 4, { quiet: true }]]);
    });

    it('lets the picture of a row go that was cancelled before the picture was made', async () => {
        r = await rig();
        await r.store.openChat(PAVEL);
        FakeXhr.answer = () => undefined;
        let made = 0;
        vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:pending-${++made}`);
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        r.store.sendFile([png()]);
        const id = r.store.state.uploads[0]!.id;
        expect(r.store.state.uploads[0]!.preview).toBe('');
        r.store.cancelUpload(id);
        await until(() => revoke.mock.calls.length > 0);
        expect(revoke.mock.calls.map((c) => c[0])).toContain('blob:pending-1');
        expect(r.store.state.uploads).toEqual([]);
    });

    it("copies a picture through the host's clipboard, and says when it could not", async () => {
        r = await rig();
        const put: Array<[number, string]> = [];
        r.backend.files!.putClipboardImage = async (bytes, type) => void put.push([bytes.length, type]);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))),
        );
        await r.store.copyImage('blob:pic', 'image/png');
        expect(put).toEqual([[3, 'image/png']]);
        expect(r.store.ui.state.toast).toBe('Copied');

        r.backend.files!.putClipboardImage = async () => {
            throw new Error('not here');
        };
        vi.stubGlobal('navigator', { clipboard: undefined });
        await r.store.copyImage('blob:pic', 'image/png');
        expect(r.store.ui.state.toast).toBe('Could not copy');
        vi.unstubAllGlobals();
    });
});

describe("a call card's actions", () => {
    it('"Call again" rings the same peer, and an unknown action does nothing', async () => {
        r = await rig();
        const callable = r.store.state.chats.find((c) => c.callable === true)!;
        expect(callable).toBeDefined();
        r.transport.event('calls', 'Outgoing', { acc: r.acc, sid: 'old', to: callable.jid });
        r.transport.event('calls', 'Ended', { acc: r.acc, sid: 'old' });
        const before = r.store.state.calls;
        r.store.callAction('old', 'no-such-action');
        expect(r.store.state.calls).toBe(before);
        r.store.callAction('old', 'again');
        await until(() => r!.transport.sentArgs('calls', 'start').length > 0);
        expect(r.transport.sentArgs('calls', 'start')[0]).toMatchObject({ acc: r.acc, to: callable.jid });
        expect(r.store.state.calls.old).toBeUndefined();
    });
});
