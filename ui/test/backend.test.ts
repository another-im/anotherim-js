import { describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { parseInbound } from '../src/protocol/frames.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';

/** A transport under the test's control: nothing is answered unless it says so. */
class FakeTransport implements Transport {
    sent: OutboundFrame[] = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;
    #onClosed: ((reason: string) => void) | null = null;

    async start(onFrame: (f: InboundFrame) => void, onClosed?: (reason: string) => void) {
        this.#onFrame = onFrame;
        this.#onClosed = onClosed ?? null;
    }

    /** The backend went away, as a worker's `fatal` after `ready` says. */
    close(reason: string) {
        this.#onClosed?.(reason);
    }

    send(frame: OutboundFrame) {
        this.sent.push(frame);
    }

    async stop() {
        this.#onFrame = null;
    }

    /** Play a frame back at the Backend, as a real backend would. */
    deliver(frame: InboundFrame) {
        this.#onFrame?.(frame);
    }

    /** The token of the nth request sent. */
    token(n = 0): number {
        return this.sent[n]?.[3] as number;
    }
}

async function started() {
    const transport = new FakeTransport();
    const backend = new Backend(transport, { timeoutMs: 0 });
    await backend.start();
    return { transport, backend };
}

describe('Backend', () => {
    // Review 2026-09-29, M8: a backend that died after ready used to leave
    // every request to its 30 s timeout while the page showed it as up.
    it('fails every waiting request at once when the backend goes away, and every later one, and says why once', async () => {
        const { transport, backend } = await started();
        const waiting = backend.request('storage', 'export', {});
        const heard: string[] = [];
        backend.onClosed((r) => heard.push(r));
        transport.close('framing lost: bad length header');
        await expect(waiting).rejects.toThrow('storage.export: the backend stopped: framing lost: bad length header');
        expect(backend.pendingCount).toBe(0);
        expect(backend.closedReason).toBe('framing lost: bad length header');
        await expect(backend.request('roster', 'get')).rejects.toThrow('the backend stopped');
        transport.close('again');
        expect(heard).toEqual(['framing lost: bad length header']);
    });

    it('takes the embedding\'s backend Dead as the backend going away, and still delivers the event', async () => {
        const { transport, backend } = await started();
        const waiting = backend.request('account', 'list');
        const events: string[] = [];
        backend.on('backend', null, (_a, _m, name) => events.push(name));
        transport.deliver(['event', 'backend', 'Dead', { error: 'no store' }]);
        await expect(waiting).rejects.toThrow('the backend stopped: no store');
        expect(events).toEqual(['Dead']);
        expect(backend.closedReason).toBe('no store');
    });

    it('sends a request as [module, method, args, token] and resolves its reply', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('account', 'list', {});
        expect(transport.sent[0]?.slice(0, 3)).toEqual(['account', 'list', {}]);
        transport.deliver(['result', transport.token(), ['a@b']]);
        await expect(promise).resolves.toEqual(['a@b']);
    });

    it('sends a notify with no token, so nothing is ever awaited', async () => {
        const { transport, backend } = await started();
        backend.notify('account', 'enable', { acc: 'a@b' });
        expect(transport.sent[0]).toEqual(['account', 'enable', { acc: 'a@b' }]);
        expect(transport.sent[0]).toHaveLength(3);
    });

    it('queues a notify said before start, coalesces the network words, and sends them in order once up', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport);
        // An offline start after an unlock, then the shell's resume: neither throws.
        expect(() => backend.notify('conn', 'set_online', { online: 0 })).not.toThrow();
        backend.notify('conn', 'network_changed', {});
        backend.notify('conn', 'set_active', { active: 1 });
        backend.notify('account', 'enable', { acc: 'a@b' });
        backend.notify('conn', 'set_active', { active: 0 });
        backend.notify('conn', 'set_online', { online: 1 });
        expect(transport.sent).toEqual([]);
        expect(backend.queuedCount).toBe(4);
        await backend.start();
        expect(transport.sent).toEqual([
            ['conn', 'network_changed', {}],
            ['account', 'enable', { acc: 'a@b' }],
            ['conn', 'set_active', { active: 0 }],
            ['conn', 'set_online', { online: 1 }],
        ]);
        expect(backend.queuedCount).toBe(0);
        backend.notify('conn', 'set_online', { online: 0 });
        expect(transport.sent.at(-1)).toEqual(['conn', 'set_online', { online: 0 }]);
    });

    it('keeps notifies said while the transport comes up behind the queued ones', async () => {
        let up!: () => void;
        const transport = new FakeTransport();
        const start = transport.start.bind(transport);
        transport.start = async (f, c) => {
            await start(f, c);
            await new Promise<void>((r) => (up = r));
        };
        const backend = new Backend(transport);
        backend.notify('conn', 'set_online', { online: 0 });
        const started = backend.start();
        await Promise.resolve();
        backend.notify('conn', 'set_active', { active: 1 });
        expect(transport.sent).toEqual([]);
        up();
        await started;
        expect(transport.sent).toEqual([
            ['conn', 'set_online', { online: 0 }],
            ['conn', 'set_active', { active: 1 }],
        ]);
    });

    it('still refuses a notify after stop, and drops what waited', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport);
        await backend.start();
        await backend.stop();
        expect(() => backend.notify('conn', 'set_active', { active: 1 })).toThrow(BackendError);
        expect(transport.sent).toEqual([]);
    });

    it('gives every request a distinct token', async () => {
        const { transport, backend } = await started();
        void backend.request('a', 'x');
        void backend.request('b', 'y');
        expect(transport.token(0)).not.toBe(transport.token(1));
    });

    it('rejects with a BackendError naming the module and method', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('muc', 'join', {});
        transport.deliver(['error', transport.token(), 'not implemented']);
        await expect(promise).rejects.toBeInstanceOf(BackendError);
        await expect(promise).rejects.toThrow('muc.join: not implemented');
    });

    it('routes replies that arrive out of order to the right caller', async () => {
        const { transport, backend } = await started();
        const first = backend.request('a', 'x');
        const second = backend.request('b', 'y');
        transport.deliver(['result', transport.token(1), 'second']);
        transport.deliver(['result', transport.token(0), 'first']);
        await expect(first).resolves.toBe('first');
        await expect(second).resolves.toBe('second');
    });

    it('drops a duplicate reply instead of resolving twice', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { transport, backend } = await started();
        const promise = backend.request('a', 'x');
        transport.deliver(['result', transport.token(), 1]);
        transport.deliver(['result', transport.token(), 2]);
        await expect(promise).resolves.toBe(1);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('times out a request the backend never answers, rather than hanging', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const promise = backend.request('storage', 'status');
        vi.advanceTimersByTime(101);
        await expect(promise).rejects.toThrow(/must answer every token/);
        vi.useRealTimers();
    });

    it('leaves an upload or a download to the backend, which bounds the transfer itself', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const up = backend.request('http', 'upload', { id: 'u', url: 'https://x/', path: '/p' });
        const down = backend.request('http', 'download', { id: 'd', url: 'https://x/' });
        vi.advanceTimersByTime(60_000);
        transport.deliver(['result', transport.token(0), { status: 201 }]);
        transport.deliver(['error', transport.token(1), 'stalled']);
        await expect(up).resolves.toEqual({ status: 201 });
        await expect(down).rejects.toThrow('http.download: stalled');
        vi.useRealTimers();
    });

    it('leaves a sticker pack made or grown from files to the backend, which uploads every picture first (#39)', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const made = backend.request('stickers', 'create_pack', { acc: 'a', name: 'n', files: [] });
        const added = backend.request('stickers', 'add', { acc: 'a', path: '/p', pack_id: 'x' });
        const many = backend.request('stickers', 'add_files', { acc: 'a', paths: ['/p', '/q'], pack_id: 'x' });
        vi.advanceTimersByTime(10 * 60_000);
        transport.deliver(['result', transport.token(0), 'pack-id']);
        transport.deliver(['result', transport.token(1), 'sticker-id']);
        transport.deliver(['result', transport.token(2), { ids: ['s', 't'], pack_id: 'y' }]);
        await expect(made).resolves.toBe('pack-id');
        await expect(added).resolves.toBe('sticker-id');
        await expect(many).resolves.toEqual({ ids: ['s', 't'], pack_id: 'y' });
        // Any other stickers call keeps the page's clock.
        const packs = backend.request('stickers', 'packs', { acc: 'a' });
        vi.advanceTimersByTime(101);
        await expect(packs).rejects.toThrow(/must answer every token/);
        vi.useRealTimers();
    });

    it('waits longer for an archive page than the backend waits for the server', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const calls = [
            backend.request('message', 'history', { acc: 'a', chat: 'b' }),
            backend.request('message', 'goto', { acc: 'a', chat: 'b' }),
            backend.request('message', 'goto_reply', { acc: 'a', chat: 'b' }),
            backend.request('message', 'search', { acc: 'a', chat: 'b' }),
        ];
        // libtacky gives the server 60 s for a page and may ask again from
        // another cursor: a slow archive is answered, not lost.
        vi.advanceTimersByTime(90_000);
        calls.forEach((_, i) => transport.deliver(['result', transport.token(i), []]));
        for (const c of calls) await expect(c).resolves.toEqual([]);
        const late = backend.request('message', 'history', { acc: 'a', chat: 'b' });
        vi.advanceTimersByTime(Backend.ARCHIVE_TIMEOUT_MS + 1);
        await expect(late).rejects.toThrow(/must answer every token/);
        vi.useRealTimers();
    });

    // The audit of 2026-11-02, P1: a migration answers when every store file is written out again.
    it('waits for a storage migration as long as it runs, and still times out its status', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport);
        await backend.start();
        const calls = ['decrypt', 'encrypt', 'split', 'set_device_key'].map((m) => backend.request('storage', m, {}));
        const status = backend.request('storage', 'status', {});
        vi.advanceTimersByTime(Backend.DEFAULT_TIMEOUT_MS + 1);
        await expect(status).rejects.toThrow(/must answer every token/);
        // Minutes on, the migrations are still waited for, and answered.
        vi.advanceTimersByTime(10 * 60_000);
        expect(backend.pendingCount).toBe(4);
        calls.forEach((_, i) => transport.deliver(['result', transport.token(i), null]));
        for (const c of calls) await expect(c).resolves.toBeNull();
        vi.useRealTimers();
    });

    it('fans an event out to matching subscribers only', async () => {
        const { transport, backend } = await started();
        const all: string[] = [];
        const conn: string[] = [];
        const states: string[] = [];
        backend.on(null, null, (_a, m, n) => all.push(`${m}/${n}`));
        backend.on('conn', null, (_a, m, n) => conn.push(`${m}/${n}`));
        backend.on('conn', 'State', (a) => states.push(String(a.state)));
        transport.deliver(['event', 'conn', 'State', { state: 'connected' }]);
        transport.deliver(['event', 'message', 'New', {}]);
        expect(all).toEqual(['conn/State', 'message/New']);
        expect(conn).toEqual(['conn/State']);
        expect(states).toEqual(['connected']);
    });

    it('keeps delivering after one subscriber throws', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { transport, backend } = await started();
        const seen: string[] = [];
        backend.on(null, null, () => {
            throw new Error('boom');
        });
        backend.on(null, null, () => seen.push('ok'));
        transport.deliver(['event', 'conn', 'State', {}]);
        expect(seen).toEqual(['ok']);
        expect(error).toHaveBeenCalled();
        error.mockRestore();
    });

    it('unsubscribes', async () => {
        const { transport, backend } = await started();
        const seen: string[] = [];
        const off = backend.on('conn', 'State', () => seen.push('x'));
        off();
        transport.deliver(['event', 'conn', 'State', {}]);
        expect(seen).toEqual([]);
    });

    it('rejects everything still pending when it stops', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('a', 'x');
        expect(backend.pendingCount).toBe(1);
        await backend.stop();
        await expect(promise).rejects.toThrow(/stopped before it replied/);
        expect(transport.sent).toHaveLength(1);
    });
});

describe('parseInbound', () => {
    it('accepts the three frame shapes', () => {
        expect(parseInbound('["result",1,{"a":2}]')).toEqual(['result', 1, { a: 2 }]);
        expect(parseInbound('["error",1,"why"]')).toEqual(['error', 1, 'why']);
        expect(parseInbound('["event","conn","State",{}]')).toEqual(['event', 'conn', 'State', {}]);
    });

    it.each([
        ['not an array', '{"a":1}'],
        ['unknown kind', '["hello",1,2]'],
        ['short result', '["result",1]'],
        ['non-numeric token', '["result","x",1]'],
        ['non-string error message', '["error",1,7]'],
        ['short event', '["event","conn","State"]'],
    ])('refuses %s', (_name, text) => {
        expect(() => parseInbound(text)).toThrow(TypeError);
    });
});
