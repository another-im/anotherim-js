// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { isAlbum } from '../src/views/message-row.js';
import { waitUntil } from './timing.js';

/*
 * Albums (anotherim-desktop 7db7a0b): several pictures or clips in one
 * message are drawn as a grid, the caption under it.
 */

function row(attachments: Array<Record<string, unknown>>, caption = ''): Message {
    return {
        timestamp: 1,
        chat_jid: 'bob@example.com',
        from_jid: 'bob@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        content: { type: 'media', caption, attachments },
    } as unknown as Message;
}

const pic = (n: string) => ({ url: `https://up.example/${n}.jpg`, type: 'image', name: `${n}.jpg`, mime: 'image/jpeg' });

describe('an album', () => {
    it('is two pictures or clips or more', () => {
        expect(isAlbum(row([pic('a')]))).toBe(false);
        expect(isAlbum(row([pic('a'), pic('b')]))).toBe(true);
        expect(isAlbum(row([pic('a'), { url: 'https://up.example/c.mp4', type: 'file', mime: 'video/mp4', name: 'c.mp4' }]))).toBe(true);
    });

    it('is not one with a file, a sound or a video note in it', () => {
        expect(isAlbum(row([pic('a'), { url: 'https://up.example/d.pdf', type: 'file', mime: 'application/pdf', name: 'd.pdf' }]))).toBe(false);
        expect(isAlbum(row([pic('a'), { url: 'https://up.example/v.ogg', type: 'file', mime: 'audio/ogg', kind: 'voice', name: 'v.ogg' }]))).toBe(false);
        expect(isAlbum(row([pic('a'), { url: 'https://up.example/n.mp4', type: 'file', mime: 'video/mp4', kind: 'video_note', name: 'n.mp4' }]))).toBe(false);
    });
});

describe('sending two files or more from the composer', () => {
    it('goes as one album row, the words as its caption, where the backend uploads', async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { Store } = await import('../src/state/store.js');
        const { drafts } = await import('../src/state/drafts.js');
        const PAVEL = 'pavel@another.im';
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const sent: Array<Record<string, unknown>> = [];
        const notify = backend.notify.bind(backend);
        backend.notify = (m, n, a) => {
            if (m === 'message' && (n === 'send_album' || n === 'send_file' || n === 'send')) sent.push({ n, ...(a as object) });
            notify(m, n, a);
        };
        // A file's send is asked, not told (issue #193): seen the same.
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
            if (m === 'message' && n === 'send_file') sent.push({ n, ...(a as object) });
            return request(m, n, a as never);
        }) as typeof backend.request;
        const acc = store.state.activeAccount;
        const d = drafts(store);
        d.attach(acc, PAVEL, [
            new File(['a'], 'a.png', { type: 'image/png' }),
            new File(['b'], 'b.png', { type: 'image/png' }),
        ]);
        d.setText(acc, PAVEL, 'our trip');
        d.send(acc, PAVEL);
        // Until it goes (the uploads run on the mock's timers), not for a fixed time.
        await waitUntil(() => sent.length > 0);
        expect(sent.map((s) => s.n)).toEqual(['send_album']);
        expect(sent[0]!.caption).toBe('our trip');
        expect((sent[0]!.files as unknown[]).length).toBe(2);
        await backend.stop();
    });

    it("with no file gone up, the words go to the chat they were sent in; with every file cancelled, nowhere", async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { Store } = await import('../src/state/store.js');
        const PAVEL = 'pavel@another.im';
        const backend = new Backend(new MockTransport({ autoScript: false, hostUploads: true }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const other = store.state.chats.find((c) => c.jid !== PAVEL)!.jid;
        const sent: Array<Record<string, unknown>> = [];
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
            if (m === 'message' && n === 'send') sent.push(a);
            return request(m, n, a as never);
        }) as typeof backend.request;
        // No bytes: neither can go up (issue #193), and each says so on its row.
        const empty = () => [new File([], 'a.png', { type: 'image/png' }), new File([], 'b.png', { type: 'image/png' })];
        await store.openChat(PAVEL);
        store.sendAlbum(empty(), 'our trip');
        void store.openChat(other);
        await waitUntil(() => sent.length > 0);
        expect(sent).toMatchObject([{ acc: store.state.activeAccount, chat: PAVEL, body: 'our trip' }]);

        await store.openChat(PAVEL);
        const before = store.state.uploads.length;
        store.sendAlbum(empty(), 'never mind');
        for (const u of store.state.uploads.slice(before)) store.cancelUpload(u.id);
        await new Promise((r) => setTimeout(r, 100));
        expect(sent).toHaveLength(1);
        await backend.stop();
    });

    it('sends nothing of a file whose row was cancelled once it was ready, the others still going up', async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { Store } = await import('../src/state/store.js');
        const PAVEL = 'pavel@another.im';
        const backend = new Backend(new MockTransport({ autoScript: false, hostUploads: true }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const sent: Array<Record<string, unknown>> = [];
        const notify = backend.notify.bind(backend);
        backend.notify = (m, n, a) => {
            if (m === 'message' && n === 'send_album') sent.push({ n, ...(a as object) });
            notify(m, n, a);
        };
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
            if (m === 'message' && (n === 'send_file' || n === 'send')) sent.push({ n, ...(a as object) });
            return request(m, n, a as never);
        }) as typeof backend.request;
        const pic = (n: string) => new File([n], `${n}.png`, { type: 'image/png' });
        /** An album of three whose third is not ready before `go`; its rows once the first two are. */
        const album = async () => {
            let go = () => {};
            const gate = new Promise<void>((r) => (go = r));
            const files = backend.files!;
            files.write = async (_place, name, blob) => {
                if (name === 'c.png') await gate;
                return files.put(name, new Uint8Array(await new Response(blob).arrayBuffer()));
            };
            const before = new Set(store.state.uploads.map((u) => u.id));
            store.sendAlbum([pic('a'), pic('b'), pic('c')], 'our trip');
            const rows = () => store.state.uploads.filter((u) => !before.has(u.id));
            await waitUntil(() => rows().filter((u) => u.path).length === 2);
            return { rows: rows(), go };
        };
        const all = await album();
        for (const u of all.rows) store.cancelUpload(u.id);
        all.go();
        await new Promise((r) => setTimeout(r, 200));
        expect(sent).toEqual([]);
        // One of the three taken off: the other two go.
        const one = await album();
        store.cancelUpload(one.rows.find((u) => u.name === 'a.png')!.id);
        one.go();
        await waitUntil(() => sent.length > 0);
        expect((sent[0]!.files as Array<{ name: string }>).map((f) => f.name)).toEqual(['b.png', 'c.png']);
        await backend.stop();
    });

    it('sends a file object sent before without its old caption (fix/captions)', async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { Store } = await import('../src/state/store.js');
        const PAVEL = 'pavel@another.im';
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const sent: Array<Record<string, unknown>> = [];
        const notify = backend.notify.bind(backend);
        backend.notify = (m, n, a) => {
            if (m === 'message' && (n === 'send_album' || n === 'send_file')) sent.push({ n, ...(a as object) });
            notify(m, n, a);
        };
        // A file's send is asked, not told (issue #193): seen the same.
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
            if (m === 'message' && n === 'send_file') sent.push({ n, ...(a as object) });
            return request(m, n, a as never);
        }) as typeof backend.request;
        const wait = (n: number) => waitUntil(() => sent.length >= n);
        // One File object sent twice.
        const pic = new File(['a'], 'a.png', { type: 'image/png' });
        store.sendFile([pic], { caption: 'the old words' });
        await wait(1);
        expect(sent[0]!.caption).toBe('the old words');
        store.sendFile([pic]);
        await wait(2);
        expect(sent[1]!.caption).toBeUndefined();
        // Second in a list: the words are the first file's only.
        const other = new File(['b'], 'b.png', { type: 'image/png' });
        store.sendFile([other, pic], { caption: 'new words' });
        await wait(4);
        const byName = new Map(sent.slice(2).map((x) => [x.name, x.caption]));
        expect(byName.get('b.png')).toBe('new words');
        expect(byName.get('a.png')).toBeUndefined();
        // And an album's first picture draws no old caption while it goes up.
        store.sendFile([pic], { caption: 'again old' });
        await wait(5);
        // The page's row of that send goes once the backend's row lands: gone before the album, so only the album's rows are up.
        await waitUntil(() => store.state.uploads.length === 0);
        store.sendAlbum([pic, other], 'album words');
        expect(store.state.uploads.map((u) => u.name).sort()).toEqual(['a.png', 'b.png']);
        expect(store.state.uploads.filter((u) => u.caption).map((u) => [u.name, u.caption])).toEqual([['b.png', 'album words']]);
        await backend.stop();
    });
});
