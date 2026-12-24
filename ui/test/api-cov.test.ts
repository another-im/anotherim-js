import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { keptImage, TackyApi } from '../src/protocol/api.js';
import { FakeTransport, fakeBackend, flush } from './fake-transport.js';

/*
 * The parts of TackyApi (protocol/api.ts) the other suites leave: the HTTP
 * client the shells' backends offer, the read marks of a chat not shown, a
 * resend, an uncache, an avatar refresh, the log line, a chat list asked
 * before the backend runs, and a kept thumbnail's base64 that will not decode.
 */

const ACC = 'ann@another.im';

describe('the backend\'s HTTP client', () => {
    it('sends an upload, a download and a request, each answered in the backend\'s words', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        const up = api.httpUpload({ id: 'u1', url: 'https://up.example/f', method: 'PUT', path: '/tmp/f', headers: {} } as never);
        expect(transport.calls('http', 'upload')[0]![0]).toMatchObject({ id: 'u1', url: 'https://up.example/f', method: 'PUT' });
        transport.answer('http', 'upload', { status: 201, headers: {} });
        await expect(up).resolves.toEqual({ status: 201, headers: {} });

        const down = api.httpDownload({ id: 'd1', url: 'https://dl.example/f' } as never);
        transport.answer('http', 'download', { status: 200, data: 'AAAA' });
        await expect(down).resolves.toEqual({ status: 200, data: 'AAAA' });

        const req = api.httpRequest({ id: 'r1', url: 'https://sso.example/v1/token', method: 'POST', body: '{}' } as never);
        transport.fail('http', 'request', 'cancelled');
        await expect(req).rejects.toThrow('http.request: cancelled');
    });

    it('cancels a transfer by its id, and hears only that transfer\'s progress', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        api.httpCancel('u1');
        expect(transport.sent).toContainEqual(['http', 'cancel', { id: 'u1' }]);
        const seen: Array<{ loaded: number; total: number }> = [];
        const off = api.onHttpProgress('u1', (p) => seen.push(p));
        transport.event('http', 'Progress', { id: 'u1', loaded: 10, total: 100 });
        transport.event('http', 'Progress', { id: 'u2', loaded: 50, total: 100 });
        transport.event('http', 'Progress', { id: 'u1', loaded: 'x', total: null });
        off();
        transport.event('http', 'Progress', { id: 'u1', loaded: 100, total: 100 });
        expect(seen).toEqual([
            { loaded: 10, total: 100 },
            { loaded: 0, total: 0 },
        ]);
    });
});

describe('the read point', () => {
    it('asks own_read for the timestamp alone (count 0): libtacky then counts no unread rows', async () => {
        const { transport, backend } = await fakeBackend();
        const asked = new TackyApi(backend).messageOwnRead(ACC, 'pavel@another.im');
        expect(transport.calls('message', 'own_read').map(([a]) => a)).toEqual([{ acc: ACC, chat: 'pavel@another.im', count: 0 }]);
        transport.answer('message', 'own_read', { timestamp: 42 });
        await expect(asked).resolves.toEqual({ timestamp: 42 });
    });
});

describe('small tells', () => {
    it('reads a chat that is not shown up to a message: the read point and the marker', async () => {
        const { transport, backend } = await fakeBackend();
        new TackyApi(backend).chatMarkRead(ACC, 'pavel@another.im', 'r42');
        // A key with no id goes out as it is (libtacky 1.3.0 has no -timestamp here; it names no message).
        new TackyApi(backend).chatMarkRead(ACC, 'pavel@another.im', '@42');
        // Calls, each with its token: a refusal comes back to the page, logged, never a red notice.
        expect(transport.sent.every((f) => typeof f[3] === 'number')).toBe(true);
        expect(transport.sent.map((f) => f.slice(0, 3))).toEqual([
            ['message', 'mark_own_read', { acc: ACC, chat: 'pavel@another.im', id: 'r42' }],
            ['message', 'mark_displayed', { acc: ACC, chat: 'pavel@another.im', id: 'r42' }],
            ['message', 'mark_own_read', { acc: ACC, chat: 'pavel@another.im', id: '@42' }],
            ['message', 'mark_displayed', { acc: ACC, chat: 'pavel@another.im', id: '@42' }],
        ]);
    });

    it('resends a failed row, in the clear only when asked', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        api.messageResend(ACC, 'pavel@another.im', 'r7');
        api.messageResend(ACC, 'pavel@another.im', 'r8', true);
        expect(transport.calls('message', 'resend').map(([a]) => a)).toEqual([
            { acc: ACC, chat: 'pavel@another.im', id: 'r7', plaintext: 0 },
            { acc: ACC, chat: 'pavel@another.im', id: 'r8', plaintext: 1 },
        ]);
    });

    it('uncaches an attachment, refreshes an avatar and writes a log line', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        api.fileUncache(ACC, 'https://x/a.png');
        api.avatarRefresh(ACC, 'pavel@another.im');
        api.logWrite('warning', 'something odd');
        api.logWrite('info', 'from the shell', 'shell');
        expect(transport.calls('file', 'uncache')[0]![0]).toEqual({ acc: ACC, url: 'https://x/a.png' });
        expect(transport.sent).toContainEqual(['avatar', 'refresh', { acc: ACC, jid: 'pavel@another.im' }]);
        expect(transport.sent.filter((f) => f[0] === 'log')).toEqual([
            ['log', 'write', { level: 'warning', text: 'something odd', obj: 'frontend' }],
            ['log', 'write', { level: 'info', text: 'from the shell', obj: 'shell' }],
        ]);
    });
});

describe('the chat list asked before the backend runs', () => {
    it('is refused, and not handed to the next caller once the backend is up', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 0 });
        const api = new TackyApi(backend);
        await expect(api.chatList(ACC)).rejects.toThrow('chatlist.get: backend not started');
        await backend.start();
        const rows = api.chatList(ACC);
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
        transport.answer('chatlist', 'get', [{ jid: 'pavel@another.im' }]);
        await expect(rows).resolves.toEqual([{ jid: 'pavel@another.im' }]);
        await flush();
    });
});

describe('a kept thumbnail', () => {
    it('stays as it is when its text looks like base64 but does not decode', () => {
        const odd = new TextEncoder().encode('A') as Uint8Array<ArrayBuffer>;
        expect(keptImage(odd)).toBe(odd);
    });
});
