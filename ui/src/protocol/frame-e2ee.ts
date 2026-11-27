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
 * call there rather than join it in the clear. Chromium's older
 * createEncodedStreams is not used: it needs every pc made for it up front,
 * and every browser the web build supports has the script transform.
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
    backendWorker = worker;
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
