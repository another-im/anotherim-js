/*
 * Frame E2EE for an SFU call's media in the browser: libtacky's own frame
 * transform, in this worker's wasm module, on every encoded frame the page's
 * RTCRtpScriptTransform hands over (libtacky tacky/media/media_remote.tcl,
 * `calls <MediaFrameTransform>`: the `transform` mode).
 *
 * The keys never leave the module. The page attaches
 * `new RTCRtpScriptTransform(<this worker>, options)` to a sender or a
 * receiver of the call's pcs (ui/src/protocol/frame-e2ee.ts), and the
 * browser raises `rtctransform` here with options
 *   {fn, ctx}     what <MediaFrameTransform> named: the transform function
 *                 (a table index) and its context (an address), both in
 *                 this module
 *   direction     0 a frame we send (encrypted), 1 one we receive
 *                 (decrypted)
 *   track         the received track's id, as the page reported it
 *                 (calls media_track) and libtacky bound it; '' sending
 *   kind          1 audio, 2 video (tacky_media.h)
 * Each frame goes through tacky_wasm_frame_transform (libtacky
 * ext/livekit/livekit.c): its new bytes, unchanged (-2), or dropped (-1:
 * no key yet, a frame that does not decrypt). A frame is never sent on in
 * the clear by this glue: no module, no answer, an error -- dropped.
 *
 * Plain JavaScript beside tacky-worker.js (copied to dist/web/tacky/ with
 * it); makeFrameTransform takes the module so worker/test/frames.mjs runs
 * it against a stand-in.
 */

/** The codec numbers of tacky_media.h (tacky_media_codec), by MIME subtype. */
const CODECS = { opus: 1, vp8: 2, vp9: 3, h264: 4, av1: 5, h265: 6 };

/**
 * A frame's codec from its metadata's mimeType. An audio frame the cryptor
 * does not name (RED, none) is Opus's, as libtacky's native transform takes
 * it (tacky-media/webrtc/src/transform.cc): LiveKit's audio is Opus. A video
 * frame of a codec it does not name is 0, which the transform drops rather
 * than encrypt it by another codec's layout; one naming no codec at all is
 * LiveKit's preferred, VP8.
 */
export function codecOf(meta, kind) {
    const mime = String(meta?.mimeType ?? '').toLowerCase();
    const sub = mime.slice(mime.indexOf('/') + 1);
    if (sub in CODECS) return CODECS[sub];
    if (kind === 1) return CODECS.opus;
    return sub ? 0 : CODECS.vp8;
}

/**
 * The per-frame function for one transformer's OPTIONS over MODULE (the
 * Emscripten module, or null while it is not up): (frame) -> true to send
 * the frame on (its data replaced when the transform changed it), false
 * to drop it. DECRYPTED, if given, is called for each received frame the
 * transform really decrypted (new bytes; not one it passed on unchanged).
 */
export function makeFrameTransform(getModule, options, decrypted = null) {
    const fn = Number(options?.fn ?? 0);
    const ctx = Number(options?.ctx ?? 0);
    const direction = Number(options?.direction) === 1 ? 1 : 0;
    const kind = Number(options?.kind) === 1 ? 1 : 2;
    const track = direction === 1 ? String(options?.track ?? '') : '';
    let trackPtr = 0;
    let trackOf = null;
    const run = (frame) => {
        const M = getModule();
        if (!M || !fn || !ctx || typeof M._tacky_wasm_frame_transform !== 'function') return false;
        if (direction === 1 && !track) return false;
        if (direction === 1 && trackOf !== M) {
            trackPtr = M.stringToNewUTF8(track);
            trackOf = M;
        }
        const data = new Uint8Array(frame.data);
        const n = data.byteLength;
        const cap = n + 128;
        const inPtr = M._malloc(Math.max(n, 1));
        const outPtr = M._malloc(cap);
        try {
            if (!inPtr || !outPtr) return false;
            M.HEAPU8.set(data, inPtr);
            const meta = typeof frame.getMetadata === 'function' ? frame.getMetadata() : {};
            const keyframe = frame.type === 'key' ? 1 : 0;
            const ssrc = (meta.synchronizationSource ?? 0) >>> 0;
            const ts = (meta.rtpTimestamp ?? frame.timestamp ?? 0) >>> 0;
            const r = M._tacky_wasm_frame_transform(fn, ctx, direction, trackPtr, kind, codecOf(meta, kind),
                keyframe, ssrc, ts, inPtr, n, outPtr, cap);
            if (r === -2) return true;
            if (r < 0 || r > cap) return false;
            // HEAPU8 again: the heap may have grown (a new buffer) meanwhile.
            frame.data = M.HEAPU8.slice(outPtr, outPtr + r).buffer;
            if (direction === 1 && decrypted) decrypted();
            return true;
        } catch {
            return false;
        } finally {
            if (inPtr) M._free(inPtr);
            if (outPtr) M._free(outPtr);
        }
    };
    /** The track's id copied into the module, freed once the transformer is done. */
    run.release = () => {
        if (trackPtr && trackOf && typeof trackOf._free === 'function') trackOf._free(trackPtr);
        trackPtr = 0;
        trackOf = null;
    };
    return run;
}

/**
 * Frames seen, per direction and outcome, and per received track (its id as
 * the page reported it): `ok` went on (encrypted or decrypted), `dropped`
 * did not (no key, a frame that does not decrypt). Said on the console now
 * and then, and to the page on its `{type: 'frame-counts'}` (a call's
 * diagnosis; tools/e2e-web-voice reads it). Counts only, never a byte of a
 * frame or a key.
 */
export const frameCounts = { sent: 0, sentDropped: 0, received: 0, receivedDropped: 0, tracks: {} };
let countsSaid = 0;
/** Ended received tracks whose counters are kept, for a diagnosis after the call: the latest this many. */
export const ENDED_TRACKS_KEPT = 64;
/** Transformers running per received track id. */
const trackUsers = new Map();
/** Track ids whose last transformer ended, oldest first. */
const endedTracks = [];
function count(direction, track, kept) {
    const k = direction === 1 ? 'received' : 'sent';
    frameCounts[k]++;
    if (!kept) frameCounts[`${k}Dropped`]++;
    if (direction === 1) {
        const t = (frameCounts.tracks[track] ??= { ok: 0, dropped: 0 });
        t[kept ? 'ok' : 'dropped']++;
    }
    const n = frameCounts.sent + frameCounts.received;
    if (n - countsSaid >= 2000) {
        countsSaid = n;
        console.debug('[frames]', JSON.stringify(frameCounts));
    }
}

/**
 * Who hears that a received track's frames decrypt: (track) once per
 * receiver (transformer), at its first decrypted frame -- not once per track
 * id for good: a track id comes again on a new receiver (the same call
 * joined again, a participant listened to again), whose track the page
 * keeps off until it is told anew. The worker tells the page
 * (`{type: 'frame-decrypted', track}`), which keeps a received track of an
 * encrypted call off (silent, black) until then: a receiver whose frames
 * never came through here is never heard (frame-e2ee.ts).
 */
let onFirstDecrypted = null;
export function onTrackDecrypted(fn) {
    onFirstDecrypted = fn;
}

/**
 * Run TRANSFORMER (an RTCRtpScriptTransformer, or the page's encoded
 * streams of one sender or receiver: its readable, writable and options)
 * through the module: every frame transformed or dropped.
 */
export function runTransformer(getModule, transformer) {
    const direction = Number(transformer.options?.direction) === 1 ? 1 : 0;
    const track = String(transformer.options?.track ?? '');
    let said = false;
    const first = () => {
        if (!track || said) return;
        said = true;
        try {
            onFirstDecrypted?.(track);
        } catch {
            // The page is gone: nobody to tell.
        }
    };
    const run = makeFrameTransform(getModule, transformer.options, first);
    if (direction === 1 && track) {
        trackUsers.set(track, (trackUsers.get(track) ?? 0) + 1);
        const at = endedTracks.indexOf(track);
        if (at >= 0) endedTracks.splice(at, 1);
    }
    const done = () => {
        run.release();
        if (direction !== 1 || !track) return;
        const n = (trackUsers.get(track) ?? 1) - 1;
        if (n > 0) {
            trackUsers.set(track, n);
            return;
        }
        trackUsers.delete(track);
        const at = endedTracks.indexOf(track);
        if (at >= 0) endedTracks.splice(at, 1);
        endedTracks.push(track);
        while (endedTracks.length > ENDED_TRACKS_KEPT) {
            const old = endedTracks.shift();
            if (!trackUsers.has(old)) delete frameCounts.tracks[old];
        }
    };
    const each = (frame) => {
        const kept = run(frame);
        count(direction, track, kept);
        return kept;
    };
    transformer.readable
        .pipeThrough(
            new TransformStream({
                transform(frame, out) {
                    if (each(frame)) out.enqueue(frame);
                },
            }),
        )
        .pipeTo(transformer.writable)
        .catch(() => {
            // The sender or receiver went away: nothing left to carry.
        })
        .finally(done);
}

/** Whether this worker can take the page's RTCRtpScriptTransforms. */
export function workerTakesTransforms(scope) {
    return typeof scope.RTCTransformEvent === 'function' || 'onrtctransform' in scope;
}
