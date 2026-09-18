import type { InboundFrame, OutboundFrame } from './frames.js';

/**
 * How frames reach a backend. Two implementations exist: `MockTransport`,
 * which answers in-page while the UI is built, and `WorkerTransport`, which
 * carries the same frames to Tacky under Emscripten in a Web Worker (plan
 * stage 5).
 *
 * Deliberately not a WebSocket to an XMPP server: this client is a host of the
 * *backend's* protocol, not an XMPP implementation of its own. The XMPP socket
 * belongs to `another-xmpp-session` behind the worker.
 */
export interface Transport {
    /** Called by `Backend` once, before anything is sent. */
    start(onFrame: (frame: InboundFrame) => void): Promise<void>;

    /** Deliver one frame. Must not throw for a backend that is merely busy. */
    send(frame: OutboundFrame): void;

    /** Tear down. A transport that has stopped never calls `onFrame` again. */
    stop(): Promise<void>;
}
