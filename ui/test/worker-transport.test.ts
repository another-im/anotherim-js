import { describe, expect, it, vi } from 'vitest';
import type { InboundFrame } from '../src/protocol/frames.js';
import { encodeFrame } from '../src/protocol/lenpipe.js';
import { StoreBusyError, WorkerTransport } from '../src/protocol/worker-transport.js';
import { chosenBackend, startWorkerEarly } from '../src/protocol/backend-choice.js';

/**
 * A stand-in for the real worker: it records what the transport posts and lets
 * a test post back, which is all of the boundary that matters here. The actual
 * backend is exercised in anotherim-js/worker/test/host.mjs, against the wasm.
 */
class FakeWorker {
    static last: FakeWorker;
    readonly posted: unknown[] = [];
    #listeners: ((ev: MessageEvent) => void)[] = [];
    #errors: ((ev: ErrorEvent) => void)[] = [];
    terminated = false;

    constructor(readonly url: URL, readonly options: unknown) {
        FakeWorker.last = this;
    }

    addEventListener(type: string, fn: ((ev: MessageEvent) => void) | ((ev: ErrorEvent) => void)): void {
        if (type === 'message') this.#listeners.push(fn as (ev: MessageEvent) => void);
        if (type === 'error') this.#errors.push(fn as (ev: ErrorEvent) => void);
    }

    removeEventListener(type: string, fn: unknown): void {
        if (type === 'message') this.#listeners = this.#listeners.filter((f) => f !== fn);
        if (type === 'error') this.#errors = this.#errors.filter((f) => f !== fn);
    }

    /** The worker's own `error` event, as an uncaught throw in it raises. */
    fail(message: string): void {
        for (const fn of this.#errors) fn({ message } as ErrorEvent);
    }

    postMessage(msg: unknown): void {
        this.posted.push(msg);
    }

    terminate(): void {
        this.terminated = true;
    }

    /** What the worker would post to the page. */
    emit(data: unknown): void {
        for (const fn of this.#listeners) fn({ data } as MessageEvent);
    }
}

vi.stubGlobal('Worker', FakeWorker);

const frame = (json: string) => ({ type: 'frame', data: encodeFrame(json) });

describe('WorkerTransport', () => {
    it('resolves start when the worker reports ready', async () => {
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {});
        FakeWorker.last.emit({ type: 'ready' });
        await expect(started).resolves.toBeUndefined();
    });

    /*
     * The one this file exists for. The backend emits while it is starting --
     * `taco`'s constructor announces every account it already knows -- and
     * those frames are posted before the page has finished handling `ready`.
     * A transport that attaches its frame listener on `ready` drops them, and
     * the account rail comes up empty for no visible reason.
     */
    it('keeps frames that arrive before ready', async () => {
        const seen: InboundFrame[] = [];
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start((f) => seen.push(f));
        FakeWorker.last.emit(frame('["event","account","Added",{"acc":"a@b"}]'));
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        expect(seen).toHaveLength(1);
        expect(seen[0]).toEqual(['event', 'account', 'Added', { acc: 'a@b' }]);
    });

    /*
     * main.ts starts the worker before the views are imported
     * (protocol/backend-choice.ts): what it says before the transport takes
     * it -- the frames of its start, its ready -- reaches the transport in
     * order, and no second worker is made.
     */
    it('takes over a worker started early, with what it said meanwhile', async () => {
        const url = new URL('http://x/early/tacky-worker.js');
        startWorkerEarly(url);
        const early = FakeWorker.last;
        early.emit(frame('["event","account","Added",{"acc":"a@b"}]'));
        early.emit({ type: 'ready' });
        const seen: InboundFrame[] = [];
        const t = new WorkerTransport(url);
        await t.start((f) => seen.push(f));
        expect(FakeWorker.last).toBe(early);
        expect(seen).toEqual([['event', 'account', 'Added', { acc: 'a@b' }]]);
        // Taken once: the next transport starts its own.
        const second = new WorkerTransport(url);
        const started = second.start(() => {});
        expect(FakeWorker.last).not.toBe(early);
        FakeWorker.last.emit({ type: 'ready' });
        await started;
    });

    it('picks the worker in a browser build, the shell in Tauri, and as asked', () => {
        expect(chosenBackend(new URLSearchParams(''), true)).toBe('tauri');
        expect(chosenBackend(new URLSearchParams('backend=worker'), false)).toBe('worker');
        expect(chosenBackend(new URLSearchParams('backend=tauri'), false)).toBe('tauri');
    });

    it('rejects start when the worker cannot boot', async () => {
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {});
        FakeWorker.last.emit({ type: 'fatal', message: 'no interpreter' });
        await expect(started).rejects.toThrow('no interpreter');
    });

    /*
     * A second tab: the store's OPFS handles and its Web Lock are the first
     * tab's (worker/web/store.js), and the worker says so with a code rather
     * than as a failure, so the page can name the other tab instead of
     * printing an error.
     */
    it('rejects start with a StoreBusyError when the store is another tab’s, and ends the worker', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {});
        const worker = FakeWorker.last;
        worker.emit({ type: 'fatal', code: 'store-busy', message: 'another.im is already open in another tab of this browser' });
        const err = await started.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(StoreBusyError);
        expect((err as StoreBusyError).code).toBe('store-busy');
        expect(worker.terminated).toBe(true);
    });

    // Review 2026-09-29, M8: after ready a fatal was only logged.
    it('tells onClosed when the worker dies after ready, and terminates it', async () => {
        const closed: string[] = [];
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {}, (r) => closed.push(r));
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const worker = FakeWorker.last;
        worker.emit({ type: 'fatal', message: 'FAIL lenpipe framing lost' });
        expect(closed).toEqual(['FAIL lenpipe framing lost']);
        expect(worker.terminated).toBe(true);
        worker.fail('late');
        expect(closed).toHaveLength(1);
    });

    it('tells onClosed of a worker error after ready', async () => {
        const closed: string[] = [];
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {}, (r) => closed.push(r));
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        FakeWorker.last.fail('out of memory');
        expect(closed).toEqual(['out of memory']);
    });

    it('takes framing it cannot read as the end of the backend, not as a page deafened for good', async () => {
        const seen: InboundFrame[] = [];
        const closed: string[] = [];
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start((f) => seen.push(f), (r) => closed.push(r));
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const worker = FakeWorker.last;
        expect(() => worker.emit({ type: 'frame', data: 'x\n{}' })).not.toThrow();
        expect(closed).toHaveLength(1);
        expect(closed[0]).toMatch(/^framing lost: lenpipe: bad length header/);
        expect(worker.terminated).toBe(true);
    });

    it('drops one frame that does not parse and keeps the ones after it', async () => {
        const seen: InboundFrame[] = [];
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start((f) => seen.push(f), () => {});
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        FakeWorker.last.emit({ type: 'frame', data: encodeFrame('not json') + encodeFrame('["result",1,[]]') });
        expect(seen).toEqual([['result', 1, []]]);
    });

    it('reassembles a frame split across two messages', async () => {
        const seen: InboundFrame[] = [];
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start((f) => seen.push(f));
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        const text = encodeFrame('["result",1,[]]');
        FakeWorker.last.emit({ type: 'frame', data: text.slice(0, 4) });
        expect(seen).toHaveLength(0);
        FakeWorker.last.emit({ type: 'frame', data: text.slice(4) });
        expect(seen).toHaveLength(1);
    });

    it('sends a request as one lenpipe frame', async () => {
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {});
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        t.send(['account', 'list', {}, 7]);
        expect(FakeWorker.last.posted).toEqual([
            { type: 'frame', data: encodeFrame('["account","list",{},7]') },
        ]);
    });

    /*
     * The worker owns open XMPP streams and a SQLite store, so it is asked to
     * close them before it is killed -- but a backend too wedged to answer
     * must not stop the page from closing, so the wait is bounded.
     */
    it('asks for a clean shutdown before terminating', async () => {
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {});
        FakeWorker.last.emit({ type: 'ready' });
        await started;
        const worker = FakeWorker.last;
        const stopping = t.stop();
        expect(worker.posted).toContainEqual({ type: 'stop' });
        expect(worker.terminated).toBe(false);
        worker.emit({ type: 'stopped' });
        await stopping;
        expect(worker.terminated).toBe(true);
    });

    it('terminates anyway when the backend never answers', async () => {
        vi.useFakeTimers();
        try {
            const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
            const started = t.start(() => {});
            FakeWorker.last.emit({ type: 'ready' });
            await started;
            const worker = FakeWorker.last;
            const stopping = t.stop();
            await vi.advanceTimersByTimeAsync(WorkerTransport.STOP_TIMEOUT_MS);
            await stopping;
            expect(worker.terminated).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
});
