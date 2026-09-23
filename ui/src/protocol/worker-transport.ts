import type { InboundFrame, OutboundFrame } from './frames.js';
import { parseInbound } from './frames.js';
import { encodeFrame, FrameReader } from './lenpipe.js';
import type { Transport, TransportFiles } from './transport.js';

/**
 * Frames to and from Tacky running under Emscripten in a Web Worker -- one
 * embedding of the backend beside `libtacky.a` (another-im-qt, the Tauri
 * shell) and the `tackyd-json` daemon on a server.
 *
 * The worker is `worker/web/tacky-worker.js` (copied to `dist/web/tacky/` by
 * `make web`), and the backend behind it
 * is `another-tacky/bin/tackyd-embed.tcl` -- the same entry point the Qt
 * client's linked copy uses, sourced unchanged. The contract:
 *
 * - the worker posts `{type: 'ready'}` once the interpreter is up;
 * - every other message is `{type: 'frame', data: <lenpipe text>}`;
 * - a fatal error is `{type: 'fatal', message}`, after which nothing arrives;
 * - `{type: 'stop'}` asks for a clean shutdown, answered with
 *   `{type: 'stopped'}`;
 * - `{type: 'file', id, op, ...}` moves a file across (`TransportFiles`):
 *   `put {name, data}` and `scratch {name}` answer `{path}`, `take {path}`
 *   answers `{data}`, any of them `{error}` instead. The worker's tree is
 *   Emscripten's, which the page cannot see, and a `File` picked in the page
 *   has no path the backend could open -- this is how a backup gets in and out.
 *
 * Messages may batch, so the reader is incremental.
 */
export class WorkerTransport implements Transport {
    /** How long a clean shutdown is waited for before the worker is killed. */
    static readonly STOP_TIMEOUT_MS = 2_000;

    #url: URL;
    #worker: Worker | null = null;
    #reader = new FrameReader();
    #onFrame: ((frame: InboundFrame) => void) | null = null;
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
    };

    constructor(url: URL) {
        this.#url = url;
    }

    start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        const worker = new Worker(this.#url, { type: 'module', name: 'tacky' });
        this.#worker = worker;
        return new Promise<void>((resolve, reject) => {
            /*
             * One listener, installed before anything can arrive. An earlier
             * version swapped a boot listener for a frame listener on `ready`,
             * which silently dropped whatever the backend emitted in between
             * -- and it emits there: `taco`'s constructor announces every
             * account it already knows about.
             */
            worker.addEventListener('message', (ev: MessageEvent) => {
                const msg = ev.data as { type?: string; message?: string; data?: string };
                switch (msg?.type) {
                    case 'ready':
                        resolve();
                        break;
                    case 'fatal':
                        // Before `ready` this is a boot failure and belongs to
                        // the caller; after it, there is no caller left to tell.
                        reject(new Error(msg.message ?? 'the backend worker failed'));
                        console.error('anotherim: backend worker died:', msg.message);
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
            });
            worker.addEventListener('error', (e) => reject(new Error(e.message)));
        });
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

    #onFrames(data: string): void {
        for (const text of this.#reader.push(data)) {
            this.#onFrame?.(parseInbound(text));
        }
    }
}

/** The worker's answer to one file message. */
interface FileReply {
    id: number;
    path?: string;
    data?: ArrayBuffer;
    error?: string;
}
