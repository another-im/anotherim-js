import { describe, expect, it, vi } from 'vitest';
import { fakeBackend, flush } from './fake-transport.js';
import { serveWorkerHttp } from '../src/protocol/worker-http.js';
import { WAIT } from './timing.js';

/*
 * The page's fetches for the wasm worker (protocol/worker-http.ts): an
 * answer longer than the backend's cap, and the ones still out when the
 * page stops serving them.
 */

describe('the worker\'s HTTP, made by the page', () => {
    it('answers too large for a body past the cap, and the body itself within it', async () => {
        const { transport, backend } = await fakeBackend();
        const doFetch = vi.fn(async () => new Response('x'.repeat(20), { status: 200 }));
        serveWorkerHttp(backend, doFetch as typeof fetch);
        transport.event('file', 'Transfer', { id: 't1', url: 'https://idp.example/.well-known/x', max_bytes: 10 });
        transport.event('file', 'Transfer', { id: 't2', url: 'https://idp.example/.well-known/y', max_bytes: 30 });
        await vi.waitFor(() => expect(transport.calls('file', 'transfer_done')).toHaveLength(2), WAIT);
        const done = transport.calls('file', 'transfer_done').map(([a]) => a);
        expect(done).toContainEqual({ id: 't1', status: 0, error: 'too large' });
        expect(done).toContainEqual({ id: 't2', status: 200, error: '', body: 'x'.repeat(20), url: 'https://idp.example/.well-known/y' });
    });

    it('withdraws what is still out when it stops, answering none of it, and hears no more', async () => {
        const { transport, backend } = await fakeBackend();
        const signals: AbortSignal[] = [];
        const doFetch = vi.fn(
            (_url: string, init: RequestInit) =>
                new Promise<Response>((_resolve, reject) => {
                    signals.push(init.signal!);
                    init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
                }),
        );
        const stop = serveWorkerHttp(backend, doFetch as unknown as typeof fetch);
        transport.event('file', 'Transfer', { id: 'a', url: 'https://x/a' });
        transport.event('file', 'Transfer', { id: 'b', url: 'https://x/b' });
        expect(signals).toHaveLength(2);
        stop();
        expect(signals.every((s) => s.aborted)).toBe(true);
        await flush();
        expect(transport.calls('file', 'transfer_done')).toEqual([]);
        transport.event('file', 'Transfer', { id: 'c', url: 'https://x/c' });
        expect(doFetch).toHaveBeenCalledTimes(2);
    });
});
