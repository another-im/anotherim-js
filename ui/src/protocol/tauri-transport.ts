import type { InboundFrame, OutboundFrame } from './frames.js';
import { parseInbound } from './frames.js';
import type { Transport } from './transport.js';

/** Tauri's `invoke`, narrowed to what this transport asks of it. */
type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Frames to and from `libtacky.a` linked into the Tauri shell -- the **fourth
 * host** of the JSON protocol, beside another-im-qt (the same archive, in a Qt
 * process), anotherim-gtk (a `tackyd-json` child process) and the browser
 * worker (Tacky under Emscripten, planned).
 *
 * The Rust side is `src-tauri/src/lib.rs`, a safe binding over the three C
 * functions in `another-tacky/embed/tacky.h`. Nothing about the protocol
 * changes: the same `["module","method",{args},token]` goes down, the same
 * `result`/`error`/`event` come back. Only the pipe is different.
 *
 * Two shapes on the Tauri side, both deliberate:
 *
 * - **send is a command**, `invoke('tacky_send', {frame})`, because
 *   `tacky_send` queues and returns and there is nothing to await;
 * - **receive is an event**, `listen('tacky://frame')`, because the backend
 *   emits on its own thread whenever it likes -- replies and broadcasts alike.
 *
 * Tauri's own API is imported lazily so a browser build never pulls it in.
 */
export class TauriTransport implements Transport {
    #unlisten: (() => void) | null = null;
    #invoke: Invoke | null = null;

    /** True when the page is running inside a Tauri window. */
    static available(): boolean {
        return typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;
    }

    async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        const [{ invoke }, { listen }] = await Promise.all([
            import('@tauri-apps/api/core'),
            import('@tauri-apps/api/event'),
        ]);
        this.#invoke = invoke as Invoke;
        this.#unlisten = await listen<string>('tacky://frame', (ev) => {
            // A frame the backend sent that we cannot parse is a backend bug.
            // Report it and carry on, rather than tearing the session down.
            try {
                onFrame(parseInbound(ev.payload));
            } catch (err) {
                console.error('anotherim: unparseable frame from the backend', ev.payload, err);
            }
        });
        // The backend boots asynchronously; the shell started it before the
        // window existed, so there is nothing further to wait for here.
        await invoke('tacky_ready');
    }

    send(frame: OutboundFrame): void {
        void this.#invoke?.('tacky_send', { frame: JSON.stringify(frame) }).catch((err: unknown) => {
            console.error('anotherim: tacky_send failed', err);
        });
    }

    async stop(): Promise<void> {
        this.#unlisten?.();
        this.#unlisten = null;
        this.#invoke = null;
    }
}
