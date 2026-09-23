import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * The desktop shell's path through protocol/http.ts: the body as raw IPC
 * bytes, everything else as IPC headers, progress from `http://progress`
 * events for this transfer only, and the shell's "HTTP nnn" as an HttpError.
 */
const calls: Array<{ cmd: string; body: unknown; headers?: Record<string, string> }> = [];
let progress: ((e: { payload: { id: string; loaded: number; total: number } }) => void) | null = null;
let answer: (cmd: string, headers?: Record<string, string>) => Promise<unknown> = async () => new ArrayBuffer(0);

vi.mock('@tauri-apps/api/core', () => ({
    invoke: (cmd: string, body: unknown, opts?: { headers?: Record<string, string> }) => {
        calls.push({ cmd, body, headers: opts?.headers });
        return answer(cmd, opts?.headers);
    },
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (_name: string, fn: typeof progress) => {
        progress = fn;
        return () => (progress = null);
    },
}));
vi.mock('../src/protocol/tauri-transport.js', () => ({ TauriTransport: { available: () => true } }));

const { httpGet, httpPut, HttpError } = await import('../src/protocol/http.js');

afterEach(() => {
    calls.length = 0;
    answer = async () => new ArrayBuffer(0);
});

describe('http in the desktop shell', () => {
    it('PUTs the bytes through http_request, with method, url and headers beside them', async () => {
        const seen: Array<[number, number]> = [];
        answer = async (_cmd, headers) => {
            // The shell reports progress for this id, and for another one.
            progress?.({ payload: { id: 'someone-else', loaded: 1, total: 1 } });
            progress?.({ payload: { id: headers!['x-id']!, loaded: 3, total: 3 } });
            return new ArrayBuffer(0);
        };
        await httpPut('https://upload.example/slot/abc', new Blob([new Uint8Array([1, 2, 3])]), {
            headers: { 'Content-Type': 'image/png' },
            onProgress: (p) => seen.push([p.loaded, p.total]),
        });
        const call = calls.find((c) => c.cmd === 'http_request')!;
        expect([...(call.body as Uint8Array)]).toEqual([1, 2, 3]);
        expect(call.headers?.['x-method']).toBe('PUT');
        expect(call.headers?.['x-url']).toBe('https://upload.example/slot/abc');
        expect(JSON.parse(call.headers!['x-headers']!)).toEqual({ 'Content-Type': 'image/png' });
        expect(seen).toEqual([[3, 3]]);
    });

    it('hands a GET back its bytes', async () => {
        answer = async () => new Uint8Array([9, 8]).buffer;
        const got = await httpGet('https://files.example/a.png');
        expect([...new Uint8Array(got)]).toEqual([9, 8]);
    });

    it("turns the shell's HTTP status into an HttpError with that status", async () => {
        answer = async () => {
            throw 'HTTP 413 Payload Too Large';
        };
        const err = await httpPut('https://upload.example/x', new Uint8Array(1)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpError);
        expect((err as InstanceType<typeof HttpError>).status).toBe(413);
    });

    /*
     * The shell reads the whole body into memory, so it is told how much is
     * acceptable before the first byte, and how long the whole exchange may
     * take -- its own limits apply when the page names none.
     */
    it('tells the shell the size cap and the timeout', async () => {
        await httpGet('https://files.example/a.png', { maxBytes: 5_242_880, timeoutMs: 30_000 });
        let call = calls.find((c) => c.cmd === 'http_request')!;
        expect(call.headers?.['x-max-bytes']).toBe('5242880');
        expect(call.headers?.['x-timeout-ms']).toBe('30000');
        calls.length = 0;
        await httpGet('https://files.example/b.png');
        call = calls.find((c) => c.cmd === 'http_request')!;
        expect(call.headers?.['x-max-bytes']).toBe('0');
        expect(call.headers?.['x-timeout-ms']).toBe('60000');
    });

    it("hands the shell's refusal of an oversized body on as an HttpError", async () => {
        answer = async () => {
            throw 'too large: more than 5242880 bytes';
        };
        const err = await httpGet('https://files.example/huge', { maxBytes: 5_242_880 }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpError);
        expect((err as InstanceType<typeof HttpError>).status).toBe(0);
        expect((err as Error).message).toMatch(/^too large/);
    });

    it('cancels the transfer in the shell when aborted', async () => {
        const abort = new AbortController();
        answer = async (cmd) => {
            if (cmd === 'http_request') {
                abort.abort();
                throw 'cancelled';
            }
            return null;
        };
        const err = await httpGet('https://files.example/big', { signal: abort.signal }).catch((e: unknown) => e);
        expect((err as Error).name).toBe('AbortError');
        expect(calls.some((c) => c.cmd === 'http_cancel')).toBe(true);
    });
});
