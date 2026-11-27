/**
 * Frame E2EE in the page (the web build): an encrypted SFU call's frames
 * (a MUX voice channel's, a MatrixRTC one's) go through libtacky's own
 * frame transform in the backend's worker, where the keys are
 * (worker/web/frames.js). The page attaches an `RTCRtpScriptTransform` on
 * that worker to each sender and receiver of the call's pcs once the backend
 * said `calls <MediaFrameTransform> -sid -fn -ctx` (state/calls.ts).
 *
 * RTCRtpScriptTransform is in Chromium 141, Firefox 117 and Safari 15.4;
 * a browser without it is not offered the mode (`fe` missing from the
 * worker's URL, backend-choice.ts), so the backend refuses an encrypted
 * call there rather than join it in the clear.
 *
 * Chromium takes the encoded streams instead (`frameStreams`): an SFU
 * call's pcs are made with `encodedInsertableStreams`, and each sender's
 * and receiver's `createEncodedStreams()` go to the worker. Chromium runs
 * no script transform set on an audio receiver whose packets came before
 * its m-line was negotiated, and then plays them undecrypted (lane FX-A);
 * on a pc made for the encoded streams, a sender whose streams nobody
 * reads sends nothing and such a receiver plays nothing (lane FX-D, tried
 * on Chromium 156): fail closed.
 *
 * On every browser, a received track of an encrypted call stays off
 * (`enabled` false: silence, black) until the worker has decrypted a frame
 * of it (`onTrackDecrypted`, state/calls.ts): a receiver the transform
 * never ran on is never heard, whatever the browser did.
 */

/** What the worker's transform needs to know of one sender or receiver (frames.js). */
export interface FrameTransformOptions {
    /** `<MediaFrameTransform>`'s fn and ctx: addresses in the worker's wasm module. */
    fn: number;
    ctx: number;
    /** 0 a frame we send, 1 one we receive. */
    direction: 0 | 1;
    /** A received track's id as the page reported it (calls media_track); '' sending. */
    track: string;
    /** 1 audio, 2 video (tacky_media.h). */
    kind: 1 | 2;
}

type ScriptTransformCtor = new (worker: Worker, options?: unknown) => unknown;

function scriptTransform(): ScriptTransformCtor | null {
    const c = (globalThis as { RTCRtpScriptTransform?: ScriptTransformCtor }).RTCRtpScriptTransform;
    return typeof c === 'function' ? c : null;
}

/** Whether this page can run the transform: RTCRtpScriptTransform is here. */
export function pageTakesFrameTransforms(): boolean {
    return scriptTransform() !== null;
}

let backendWorker: Worker | null = null;

/** The backend's worker, where the transforms run (WorkerTransport). */
export function useFrameWorker(worker: Worker | null): void {
    if (typeof backendWorker?.removeEventListener === 'function') backendWorker.removeEventListener('message', onWorkerMessage);
    backendWorker = worker;
    if (typeof worker?.addEventListener === 'function') worker.addEventListener('message', onWorkerMessage);
}

/**
 * TARGET's frames through the backend's transform with OPTIONS; false when
 * this page cannot (no worker, no RTCRtpScriptTransform), so nothing is
 * attached.
 */
export function attachFrameTransform(target: RTCRtpSender | RTCRtpReceiver, options: FrameTransformOptions): boolean {
    const Ctor = scriptTransform();
    if (!Ctor || !backendWorker) return false;
    (target as unknown as { transform: unknown }).transform = new Ctor(backendWorker, options);
    return true;
}

/** One sender's or receiver's encoded frames (Chromium's createEncodedStreams). */
export interface EncodedStreams {
    readable: ReadableStream;
    writable: WritableStream;
}

/** What the page does with encoded streams: Chromium's way to the transform (state/calls.ts). */
export interface FrameStreams {
    /** TARGET's encoded streams; null when the browser refuses them. */
    open(target: RTCRtpSender | RTCRtpReceiver): EncodedStreams | null;
    /** STREAMS through the worker's transform with OPTIONS; false when there is no worker. */
    run(streams: EncodedStreams, options: FrameTransformOptions): boolean;
    /** STREAMS straight through: a pc of a call that is not encrypted. */
    clear(streams: EncodedStreams): void;
}

type EncodedTarget = { createEncodedStreams?: () => EncodedStreams };

const frameStreamsImpl: FrameStreams = {
    open(target) {
        try {
            const s = (target as unknown as EncodedTarget).createEncodedStreams?.();
            return s?.readable && s.writable ? s : null;
        } catch {
            return null;
        }
    },
    run(streams, options) {
        if (!backendWorker) return false;
        try {
            backendWorker.postMessage({ type: 'frame-streams', readable: streams.readable, writable: streams.writable, options }, [
                streams.readable as unknown as Transferable,
                streams.writable as unknown as Transferable,
            ]);
            return true;
        } catch {
            return false;
        }
    },
    clear(streams) {
        streams.readable.pipeTo(streams.writable).catch(() => {
            // The sender or receiver went away.
        });
    },
};

/**
 * The encoded streams where this page takes them (Chromium: both
 * createEncodedStreams, and the backend's worker to run them), else null:
 * the script transform is used.
 */
export function frameStreams(): FrameStreams | null {
    if (!backendWorker) return null;
    const S = (globalThis as { RTCRtpSender?: { prototype: object } }).RTCRtpSender;
    const R = (globalThis as { RTCRtpReceiver?: { prototype: object } }).RTCRtpReceiver;
    if (!S || !R || !('createEncodedStreams' in S.prototype) || !('createEncodedStreams' in R.prototype)) return null;
    return frameStreamsImpl;
}

const decryptedListeners = new Set<(track: string) => void>();

/** FN hears each received track id whose first frame the worker decrypted; returns the way to stop. */
export function onTrackDecrypted(fn: (track: string) => void): () => void {
    decryptedListeners.add(fn);
    return () => decryptedListeners.delete(fn);
}

function onWorkerMessage(ev: MessageEvent): void {
    const msg = ev.data as { type?: string; track?: unknown };
    if (msg?.type !== 'frame-decrypted' || typeof msg.track !== 'string') return;
    for (const fn of [...decryptedListeners]) fn(msg.track);
}
