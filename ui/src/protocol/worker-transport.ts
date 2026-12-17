import type { InboundFrame, OutboundFrame } from './frames.js';
import { parseInbound } from './frames.js';
import { frameShape } from './log-shape.js';
import { encodeFrame, FrameReader } from './lenpipe.js';
import type { Transport, TransportFiles } from './transport.js';
import { takeEarlyWorker } from './backend-choice.js';
import { useFrameWorker } from './frame-e2ee.js';

/**
 * Frames to and from Tacky running under Emscripten in a Web Worker -- one
 * embedding of the backend beside `libtacky.a` (anotherim-desktop, the Tauri
 * shell) and the `tackyd-json` daemon on a server.
 *
 * The worker is `worker/web/tacky-worker.js` (copied to `dist/web/tacky/` by
 * `make web`), and the backend behind it
 * is `another-tacky/bin/tacky-embed.tcl` -- the same entry point the Qt
 * client's linked copy uses, sourced unchanged. The contract:
 *
 * - the worker posts `{type: 'ready'}` once the interpreter is up;
 * - every other message is `{type: 'frame', data: <lenpipe text>}`;
 * - a fatal error is `{type: 'fatal', message}`, after which nothing arrives;
 *   `code: 'store-busy'` on it says the store is another tab's (OPFS sync
 *   handles and the store's Web Lock are one tab's at a time), and start()
 *   then rejects with a {@link StoreBusyError};
 * - `{type: 'stop'}` asks for a clean shutdown, answered with
 *   `{type: 'stopped'}`;
 * - `{type: 'file', id, op, ...}` moves a file across (`TransportFiles`):
 *   `put {name, data}` and `scratch {name}` answer `{path}`, `take {path}`
 *   answers `{data}`, `drop {path}` answers `{}`, `read {path}` answers `{data}` and
 *   `write {path, data}` `{}` (a sealed `file <Transfer>`'s file, worker-http.ts),
 *   any of them `{error}` instead. The worker's tree is
 *   Emscripten's, which the page cannot see, and a `File` picked in the page
 *   has no path the backend could open -- this is how a backup gets in and out.
 *
 * Messages may batch, so the reader is incremental.
 */
export class WorkerTransport implements Transport {
    /** How long a clean shutdown is waited for before the worker is killed. */
    static readonly STOP_TIMEOUT_MS = 2_000;

    /** libtacky's browser build (`Transport.browser`). */
    readonly browser = true;

    #url: URL;
    #worker: Worker | null = null;
    #reader = new FrameReader();
    #onFrame: ((frame: InboundFrame) => void) | null = null;
    #onClosed: ((reason: string) => void) | null = null;
    #ready = false;
    #bootReject: ((err: Error) => void) | null = null;
    #stopped: (() => void) | null = null;
    #fileSeq = 0;
    #fileWaits = new Map<number, { resolve: (msg: FileReply) => void; reject: (err: Error) => void }>();

    readonly files: TransportFiles = {
        put: async (name, bytes) => {
            // A copy, so the caller's buffer survives the transfer.
            const data = bytes.slice().buffer;
            const reply = await this.#file({ op: 'put', name, data }, [data]);
            return reply.path ?? '';
        },
        scratch: async (name) => (await this.#file({ op: 'scratch', name })).path ?? '',
        take: async (path) => new Uint8Array((await this.#file({ op: 'take', path })).data ?? new ArrayBuffer(0)),
        drop: async (path) => {
            await this.#file({ op: 'drop', path });
        },
        readSealed: async (path) => new Uint8Array((await this.#file({ op: 'read', path })).data ?? new ArrayBuffer(0)),
        writeSealed: async (path, bytes) => {
            const data = bytes.slice().buffer;
            await this.#file({ op: 'write', path, data }, [data]);
        },
    };

    constructor(url: URL) {
        this.#url = url;
    }

    start(onFrame: (frame: InboundFrame) => void, onClosed?: (reason: string) => void): Promise<void> {
        this.#onFrame = onFrame;
        this.#onClosed = onClosed ?? null;
        // The one main.ts started ahead of the views (backend-choice.ts), with what it has said so far.
        const early = takeEarlyWorker(this.#url);
        const worker = early?.worker ?? new Worker(this.#url, { type: 'module', name: 'tacky' });
        this.#worker = worker;
        useFrameWorker(worker);
        return new Promise<void>((resolve, reject) => {
            this.#bootReject = reject;
            /*
             * One listener, installed before anything can arrive. An earlier
             * version swapped a boot listener for a frame listener on `ready`,
             * which silently dropped whatever the backend emitted in between
             * -- and it emits there: `taco`'s constructor announces every
             * account it already knows about.
             */
            const onMessage = (ev: MessageEvent) => {
                const msg = ev.data as { type?: string; message?: string; data?: string; code?: string };
                switch (msg?.type) {
                    case 'ready':
                        this.#ready = true;
                        resolve();
                        break;
                    case 'fatal':
                        // Before `ready` this is a boot failure and belongs to
                        // the caller; after it, to `onClosed`, not only to a
                        // log line.
                        console.error('anotherim: backend worker died:', msg.message);
                        if (msg.code === 'store-busy' && !this.#ready) {
                            worker.terminate();
                            this.#worker = null;
                            this.#bootReject?.(new StoreBusyError(msg.message ?? 'the store is open in another tab'));
                            break;
                        }
                        this.#fail(msg.message ?? 'the backend worker failed');
                        break;
                    case 'stopped':
                        this.#stopped?.();
                        break;
                    case 'frame':
                        this.#onFrames(msg.data ?? '');
                        break;
                    case 'file':
                        this.#onFile(msg as unknown as FileReply);
                        break;
                    default:
                        break;
                }
            };
            const onError = (e: ErrorEvent) => this.#fail(e.message || 'the backend worker failed');
            worker.addEventListener('message', onMessage);
            worker.addEventListener('error', onError);
            for (const [kind, e] of early?.events ?? []) {
                if (kind === 'message') onMessage(e);
                else onError(e);
            }
        });
    }

    /** The worker is gone: a boot failure before `ready`, `onClosed` after it (once). */
    #fail(reason: string): void {
        if (!this.#ready) {
            this.#bootReject?.(new Error(reason));
            return;
        }
        const closed = this.#onClosed;
        this.#onClosed = null;
        this.#onFrame = null;
        this.#worker?.terminate();
        this.#worker = null;
        for (const w of this.#fileWaits.values()) w.reject(new Error(`the backend worker stopped: ${reason}`));
        this.#fileWaits.clear();
        closed?.(reason);
    }

    send(frame: OutboundFrame): void {
        this.#worker?.postMessage({ type: 'frame', data: encodeFrame(JSON.stringify(frame)) });
    }

    /**
     * Ask the backend to shut down, then terminate.
     *
     * The wait is not politeness: the worker owns open XMPP streams and a
     * SQLite store, and `terminate()` on its own drops both mid-sentence.
     * Bounded, because a backend too wedged to answer must not stop the page
     * from closing.
     */
    async stop(): Promise<void> {
        const worker = this.#worker;
        if (worker) {
            await new Promise<void>((resolve) => {
                this.#stopped = resolve;
                worker.postMessage({ type: 'stop' });
                setTimeout(resolve, WorkerTransport.STOP_TIMEOUT_MS);
            });
            worker.terminate();
        }
        this.#worker = null;
        this.#onFrame = null;
        this.#onClosed = null;
        this.#stopped = null;
        for (const w of this.#fileWaits.values()) w.reject(new Error('the backend worker stopped'));
        this.#fileWaits.clear();
    }

    #file(msg: { op: string; name?: string; path?: string; data?: ArrayBuffer }, transfer: Transferable[] = []): Promise<FileReply> {
        const worker = this.#worker;
        if (!worker) return Promise.reject(new Error('the backend worker is not running'));
        const id = ++this.#fileSeq;
        return new Promise<FileReply>((resolve, reject) => {
            this.#fileWaits.set(id, { resolve, reject });
            worker.postMessage({ type: 'file', id, ...msg }, transfer);
        });
    }

    #onFile(msg: FileReply): void {
        const wait = this.#fileWaits.get(msg.id);
        if (!wait) return;
        this.#fileWaits.delete(msg.id);
        if (msg.error) wait.reject(new Error(msg.error));
        else wait.resolve(msg);
    }

    /*
     * A reader that threw keeps the bad bytes at the head of its buffer, so
     * every later push would throw again and the page would hear nothing
     * more. Framing lost is not recoverable -- where
     * the next frame starts is unknown -- so it is the end of this backend.
     * One frame that parses to nothing sensible is only that frame's loss.
     */
    #onFrames(data: string): void {
        let texts: string[];
        try {
            texts = this.#reader.push(data);
        } catch (err) {
            this.#reader = new FrameReader();
            const reason = `framing lost: ${err instanceof Error ? err.message : String(err)}`;
            console.error('anotherim: backend worker', reason);
            this.#fail(reason);
            return;
        }
        for (const text of texts) {
            let frame: InboundFrame;
            try {
                frame = parseInbound(text);
            } catch (err) {
                console.error('anotherim: unparseable frame from the backend:', frameShape(text), err instanceof Error ? err.name : 'error');
                continue;
            }
            this.#onFrame?.(frame);
        }
    }
}

/**
 * The store is another tab's: this browser runs one backend per store, and
 * the tab that has it keeps it. Not a failure to retry; the page says where
 * the client is open instead.
 */
export class StoreBusyError extends Error {
    readonly code = 'store-busy';

    constructor(message: string) {
        super(message);
        this.name = 'StoreBusyError';
    }
}

/** The worker's answer to one file message. */
interface FileReply {
    id: number;
    path?: string;
    data?: ArrayBuffer;
    error?: string;
}
