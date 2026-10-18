import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { serveWorkerHttp } from '../src/protocol/worker-http.js';

/*
 * The wasm worker's own HTTP under -transfer memory (libtacky transfer.tcl):
 * a `file <Transfer>` is the page's fetch, answered with `file
 * transfer_done`; a fetch the browser refuses (CORS) is the transfer's error.
 */

type Handler = (args: Record<string, JsonValue>) => void;

function fakeBackend() {
    const handlers = new Map<string, Handler>();
    const notified: Array<[string, string, unknown]> = [];
    return {
        notified,
        emit: (name: string, args: Record<string, JsonValue>) => handlers.get(name)?.(args),
        on: (_module: string | null, name: string | null, fn: Handler) => {
            handlers.set(String(name), fn);
            return () => handlers.delete(String(name));
        },
        notify: (module: string, method: string, args: unknown = {}) => void notified.push([module, method, args]),
    };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the worker’s HTTP, made by the page', () => {
    it('fetches a GET with its headers and answers the status, the text and the URL', async () => {
        const b = fakeBackend();
        const doFetch = vi.fn(async () => ({ status: 200, url: 'https://pond.example:5443/oauth/authorization_token', text: async () => '<input name="password">' }) as Response);
        serveWorkerHttp(b as never, doFetch as never);
        b.emit('Transfer', { id: 't1', method: 'GET', url: 'https://pond.example:5443/oauth/authorization_token', path: '', headers: { Accept: 'text/html' }, type: '', body: '' });
        await flush();
        const [url, init] = doFetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://pond.example:5443/oauth/authorization_token');
        expect(init).toMatchObject({ method: 'GET', headers: { Accept: 'text/html' }, credentials: 'omit', body: undefined });
        expect(b.notified).toEqual([
            ['file', 'transfer_done', { id: 't1', status: 200, error: '', body: '<input name="password">', url: 'https://pond.example:5443/oauth/authorization_token' }],
        ]);
    });

    it('sends a POST’s body with its type', async () => {
        const b = fakeBackend();
        const doFetch = vi.fn(async () => ({ status: 201, url: '', text: async () => '{"client_id":"c"}' }) as Response);
        serveWorkerHttp(b as never, doFetch as never);
        b.emit('Transfer', { id: 't2', method: 'POST', url: 'https://pond.example/oauth2/register', path: '', type: 'application/json', body: '{"a":1}' });
        await flush();
        const init = (doFetch.mock.calls[0] as unknown as [string, RequestInit])[1];
        expect(init).toMatchObject({ method: 'POST', body: '{"a":1}', headers: { 'Content-Type': 'application/json' } });
        expect(b.notified[0]![2]).toMatchObject({ id: 't2', status: 201, body: '{"client_id":"c"}', url: 'https://pond.example/oauth2/register' });
    });

    it('a fetch the browser refuses (no CORS for this origin) is the transfer’s error', async () => {
        const b = fakeBackend();
        serveWorkerHttp(b as never, (async () => {
            throw new TypeError('Failed to fetch');
        }) as never);
        b.emit('Transfer', { id: 't3', method: 'GET', url: 'https://pond.example/oauth/authorization_token', path: '' });
        await flush();
        expect(b.notified).toEqual([['file', 'transfer_done', { id: 't3', status: 0, error: 'Failed to fetch' }]]);
    });

    it('refuses a transfer of a file, and a cancel aborts the fetch without an answer', async () => {
        const b = fakeBackend();
        let signal: AbortSignal | undefined;
        serveWorkerHttp(b as never, ((_u: string, init: RequestInit) => {
            signal = init.signal ?? undefined;
            return new Promise((_r, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))));
        }) as never);
        b.emit('Transfer', { id: 't4', method: 'GET', url: 'https://h/x', path: '/tmp/x' });
        expect(b.notified).toEqual([['file', 'transfer_done', { id: 't4', status: 0, error: 'the page moves no files for the backend' }]]);
        b.emit('Transfer', { id: 't5', method: 'GET', url: 'https://h/y', path: '' });
        b.emit('TransferCancel', { id: 't5' });
        await flush();
        expect(signal?.aborted).toBe(true);
        expect(b.notified).toHaveLength(1);
    });
});
