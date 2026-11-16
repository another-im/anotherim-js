import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpGet, retryAfterMs, routeHttpThroughBackend } from '../src/protocol/http.js';

/*
 * r12 lane TU: the page's own GET (a browser tab, where no backend makes it)
 * asks a 429 or 503 again as libtacky 1.2.14's `http download` does: twice
 * at most, after Retry-After (1 to 60 s) where the page may read it, else
 * 3 s doubling, and a cancel while it waits ends it.
 */

/** Answers each request with the next of `answers`: [status, Retry-After]. */
function xhrs(answers: Array<[number, string | null]>) {
    const seen: number[] = [];
    class Xhr {
        status = 0;
        statusText = '';
        response: ArrayBuffer | null = null;
        responseType = '';
        timeout = 0;
        upload = { addEventListener: () => undefined };
        #on = new Map<string, Array<() => void>>();
        #after: string | null = null;
        open() {}
        setRequestHeader() {}
        getResponseHeader(name: string) {
            return name.toLowerCase() === 'retry-after' ? this.#after : null;
        }
        addEventListener(type: string, fn: () => void) {
            this.#on.set(type, [...(this.#on.get(type) ?? []), fn]);
        }
        removeEventListener() {}
        send() {
            const [status, after] = answers[Math.min(seen.length, answers.length - 1)]!;
            seen.push(Date.now());
            queueMicrotask(() => {
                this.status = status;
                this.#after = after;
                this.response = status === 200 ? new Uint8Array([1, 2, 3]).buffer : null;
                for (const fn of this.#on.get('load') ?? []) fn();
            });
        }
        abort() {
            for (const fn of this.#on.get('abort') ?? []) fn();
        }
    }
    vi.stubGlobal('XMLHttpRequest', Xhr);
    return seen;
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    routeHttpThroughBackend(null);
});

describe("the page's GET of a busy server", () => {
    it('asks a 503 again after its Retry-After, and takes the file', async () => {
        vi.useFakeTimers();
        const seen = xhrs([
            [503, '2'],
            [200, null],
        ]);
        const got = httpGet('https://x/a');
        await vi.advanceTimersByTimeAsync(1_999);
        expect(seen).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(new Uint8Array(await got)).toEqual(new Uint8Array([1, 2, 3]));
        expect(seen).toHaveLength(2);
    });

    it('asks a 429 twice more at most, 3 s then 6 s, and gives the last answer', async () => {
        vi.useFakeTimers();
        const seen = xhrs([[429, null]]);
        const got = httpGet('https://x/a');
        const failed = expect(got).rejects.toMatchObject({ status: 429 });
        await vi.advanceTimersByTimeAsync(9_000);
        await failed;
        expect(seen).toHaveLength(3);
        expect(seen[1]! - seen[0]!).toBe(3_000);
        expect(seen[2]! - seen[1]!).toBe(6_000);
    });

    it('stops waiting when cancelled', async () => {
        vi.useFakeTimers();
        const seen = xhrs([[503, '30']]);
        const ctl = new AbortController();
        const got = httpGet('https://x/a', { signal: ctl.signal });
        const failed = expect(got).rejects.toMatchObject({ name: 'AbortError' });
        await vi.advanceTimersByTimeAsync(1_000);
        ctl.abort();
        await failed;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(seen).toHaveLength(1);
    });

    it('does not ask another status again', async () => {
        const seen = xhrs([[404, null]]);
        await expect(httpGet('https://x/a')).rejects.toMatchObject({ status: 404 });
        expect(seen).toHaveLength(1);
    });

    it('reads Retry-After as 1 to 60 seconds', () => {
        expect(retryAfterMs('5')).toBe(5_000);
        expect(retryAfterMs('0')).toBe(1_000);
        expect(retryAfterMs('3600')).toBe(60_000);
        expect(retryAfterMs(null)).toBe(0);
        expect(retryAfterMs('soon')).toBe(0);
    });
});
