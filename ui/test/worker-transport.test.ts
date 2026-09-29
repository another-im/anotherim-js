import { describe, expect, it, vi } from 'vitest';
import type { InboundFrame } from '../src/protocol/frames.js';
import { encodeFrame } from '../src/protocol/lenpipe.js';
import { WorkerTransport } from '../src/protocol/worker-transport.js';

/**
 * A stand-in for the real worker: it records what the transport posts and lets
 * a test post back, which is all of the boundary that matters here. The actual
 * backend is exercised in another-im-web/worker/test/host.mjs, against the wasm.
 */
class FakeWorker {
    static last: FakeWorker;
    readonly posted: unknown[] = [];
    #listeners: ((ev: MessageEvent) => void)[] = [];
    terminated = false;

    constructor(readonly url: URL, readonly options: unknown) {
        FakeWorker.last = this;
    }

    addEventListener(type: string, fn: (ev: MessageEvent) => void): void {
        if (type === 'message') this.#listeners.push(fn);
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

    it('rejects start when the worker cannot boot', async () => {
        const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        const started = t.start(() => {});
        FakeWorker.last.emit({ type: 'fatal', message: 'no interpreter' });
        await expect(started).rejects.toThrow('no interpreter');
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
