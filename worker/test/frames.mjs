/*
 * The frame E2EE glue (web/frames.js) over a stand-in module: what it hands
 * tacky_wasm_frame_transform (fn, ctx, direction, the received track's id,
 * kind, codec from the metadata's mimeType, keyframe, ssrc, timestamp, the
 * bytes), and what it does with each answer: new bytes in place of the
 * frame's, -2 the frame as it was, anything else (and no module, no fn) the
 * frame dropped, never passed on in the clear. The real transform under the
 * real module is test-host's (its export) and tools/e2e-web-voice's (a call).
 */
import { ENDED_TRACKS_KEPT, codecOf, frameCounts, makeFrameTransform, onTrackDecrypted, runTransformer, workerTakesTransforms } from '../web/frames.js';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

/** A module whose transform answers ANSWER (a number, or a function of the call) and records its calls. */
function fakeModule(answer) {
    const heap = new Uint8Array(1 << 16);
    let next = 16;
    const strings = new Map();
    const calls = [];
    const freed = [];
    return {
        calls,
        freed,
        HEAPU8: heap,
        _malloc: (n) => {
            const p = next;
            next += n + 8;
            return p;
        },
        _free: (p) => freed.push(p),
        stringToNewUTF8: (s) => {
            const p = next;
            next += s.length + 1;
            strings.set(p, s);
            return p;
        },
        _tacky_wasm_frame_transform(fn, ctx, direction, track, kind, codec, keyframe, ssrc, ts, inPtr, n, outPtr, cap) {
            const bytes = [...heap.slice(inPtr, inPtr + n)];
            calls.push({ fn, ctx, direction, track: track ? strings.get(track) : null, kind, codec, keyframe, ssrc, ts, bytes, cap });
            const r = typeof answer === 'function' ? answer(bytes) : answer;
            if (r >= 0) heap.set(bytes.map((b) => b ^ 0xff).concat([0xee]).slice(0, r), outPtr);
            return r;
        },
    };
}

const frame = (bytes, extra = {}) => ({
    data: new Uint8Array(bytes).buffer,
    type: extra.type,
    getMetadata: () => ({ synchronizationSource: 1234, rtpTimestamp: 99, mimeType: extra.mime ?? '' }),
});

{
    const M = fakeModule((b) => b.length + 1);
    const send = makeFrameTransform(() => M, { fn: 7, ctx: 4096, direction: 0, track: 'ignored', kind: 2 });
    const f = frame([1, 2, 3], { type: 'key', mime: 'video/VP8' });
    const kept = send(f);
    const c = M.calls[0];
    check('a sent frame goes through with fn, ctx, direction 0 and no track',
        c.fn === 7 && c.ctx === 4096 && c.direction === 0 && c.track === null, JSON.stringify(c));
    check('its kind, codec, keyframe, ssrc and timestamp', c.kind === 2 && c.codec === 2 && c.keyframe === 1 && c.ssrc === 1234 && c.ts === 99, JSON.stringify(c));
    check('its bytes in, room for the trailer out', JSON.stringify(c.bytes) === '[1,2,3]' && c.cap >= 3 + 64);
    check('the frame carries the transform\'s bytes', kept && JSON.stringify([...new Uint8Array(f.data)]) === '[254,253,252,238]', JSON.stringify([...new Uint8Array(f.data)]));
    check('both buffers freed', M.freed.length === 2);
}
{
    const M = fakeModule(-2);
    const recv = makeFrameTransform(() => M, { fn: 7, ctx: 4096, direction: 1, track: 'TR_a', kind: 1 });
    const f = frame([5, 6], { mime: 'audio/opus' });
    const kept = recv(f);
    check('a received frame names its track, Opus', M.calls[0].track === 'TR_a' && M.calls[0].codec === 1 && M.calls[0].direction === 1);
    check('-2 passes the frame on as it was', kept && JSON.stringify([...new Uint8Array(f.data)]) === '[5,6]');
    recv(frame([7]));
    check('the track\'s id is made once', M.calls[1].track === 'TR_a');
}
{
    const M = fakeModule(-1);
    const t = makeFrameTransform(() => M, { fn: 7, ctx: 4096, direction: 0, kind: 1 });
    check('-1 drops the frame', t(frame([1])) === false);
    check('no module: dropped', makeFrameTransform(() => null, { fn: 7, ctx: 1, direction: 0, kind: 1 })(frame([1])) === false);
    check('no fn: dropped', makeFrameTransform(() => fakeModule(3), { fn: 0, ctx: 1, direction: 0, kind: 1 })(frame([1])) === false);
    check('a receiver with no track: dropped', makeFrameTransform(() => fakeModule(3), { fn: 1, ctx: 1, direction: 1, kind: 1 })(frame([1])) === false);
    const thrower = fakeModule(3);
    thrower._tacky_wasm_frame_transform = () => {
        throw new Error('trap');
    };
    check('a trap: dropped, buffers freed', makeFrameTransform(() => thrower, { fn: 1, ctx: 1, direction: 0, kind: 1 })(frame([1])) === false && thrower.freed.length === 2);
}
check('codecOf by mimeType, else Opus for audio and VP8 for video',
    codecOf({ mimeType: 'video/H264' }, 2) === 4 && codecOf({ mimeType: 'video/AV1' }, 2) === 5 && codecOf({}, 1) === 1 && codecOf(undefined, 2) === 2);
check('audio/red is Opus; a video codec the cryptor does not name is 0 (the transform drops it)',
    codecOf({ mimeType: 'audio/red' }, 1) === 1 && codecOf({ mimeType: 'video/foo' }, 2) === 0);
{
    // The real transform answers -1 for codec 0; the glue drops on it.
    const M = fakeModule((b) => -1);
    const t = makeFrameTransform(() => M, { fn: 7, ctx: 4096, direction: 0, kind: 2 });
    check('an unnamed video codec goes to the transform as 0 and is dropped', t(frame([1, 2], { mime: 'video/foo' })) === false && M.calls[0].codec === 0);
}
check('a scope without RTCTransformEvent takes no transforms', workerTakesTransforms({}) === false && workerTakesTransforms({ RTCTransformEvent: function () {} }) === true);

{
    // runTransformer counts each frame per direction and outcome, and per received track.
    const M = fakeModule((b) => (b[0] === 9 ? -1 : b.length + 1));
    const frames = [frame([1]), frame([9]), frame([2])];
    const written = [];
    const transformer = {
        options: { fn: 7, ctx: 4096, direction: 1, track: 'TR_c', kind: 1 },
        readable: new ReadableStream({ start(c) { for (const f of frames) c.enqueue(f); c.close(); } }),
        writable: new WritableStream({ write(f) { written.push(f); } }),
    };
    runTransformer(() => M, transformer);
    await new Promise((r) => setTimeout(r, 50));
    check('runTransformer writes the kept frames, not the dropped one', written.length === 2);
    check('and counts them per track', JSON.stringify(frameCounts.tracks.TR_c) === '{"ok":2,"dropped":1}' &&
        frameCounts.received === 3 && frameCounts.receivedDropped === 1, JSON.stringify(frameCounts));
}

{
    // Only a frame the transform really decrypted counts as one (the page
    // keeps a received track off until then): not one passed on unchanged
    // (-2), not a dropped one, not a sent one.
    let n = 0;
    const dec = () => n++;
    makeFrameTransform(() => fakeModule(-2), { fn: 7, ctx: 1, direction: 1, track: 'TR_p', kind: 1 }, dec)(frame([1]));
    makeFrameTransform(() => fakeModule(-1), { fn: 7, ctx: 1, direction: 1, track: 'TR_p', kind: 1 }, dec)(frame([1]));
    makeFrameTransform(() => fakeModule((b) => b.length + 1), { fn: 7, ctx: 1, direction: 0, kind: 1 }, dec)(frame([1]));
    check('passed unchanged, dropped or sent: not decrypted', n === 0, String(n));
    makeFrameTransform(() => fakeModule((b) => b.length + 1), { fn: 7, ctx: 1, direction: 1, track: 'TR_p', kind: 1 }, dec)(frame([1]));
    check('new bytes on a received frame: decrypted', n === 1, String(n));

    // runTransformer says a receiver's first decrypted frame once, a track
    // only passed on never; the same track id on a new receiver (the call
    // joined again) is said again, or the page would keep it off for good.
    const said = [];
    onTrackDecrypted((t) => said.push(t));
    const feed = async (track, answer, count) => {
        const M = fakeModule(answer);
        runTransformer(() => M, {
            options: { fn: 7, ctx: 4096, direction: 1, track, kind: 1 },
            readable: new ReadableStream({ start(c) { for (let i = 0; i < count; i++) c.enqueue(frame([i + 1])); c.close(); } }),
            writable: new WritableStream({ write() {} }),
        });
        await new Promise((r) => setTimeout(r, 30));
    };
    await feed('TR_d', (b) => b.length + 1, 3);
    await feed('TR_d', (b) => b.length + 1, 2);
    await feed('TR_e', -2, 3);
    await feed('TR_f', -1, 3);
    check('the first decrypted frame is said once a receiver, again for a new receiver of the track; passed or dropped ones never',
        JSON.stringify(said) === '["TR_d","TR_d"]', JSON.stringify(said));
    onTrackDecrypted(null);
}

{
    // A receiver's track id, copied into the module, is freed when its
    // pipe ends; ended tracks' counters are kept for the latest
    // ENDED_TRACKS_KEPT only, a running one's always.
    const M = fakeModule((b) => b.length + 1);
    let close;
    const live = {
        options: { fn: 7, ctx: 4096, direction: 1, track: 'TR_live', kind: 1 },
        readable: new ReadableStream({ start(c) { c.enqueue(frame([1])); close = () => c.close(); } }),
        writable: new WritableStream({ write() {} }),
    };
    runTransformer(() => M, live);
    await new Promise((r) => setTimeout(r, 10));
    check('the track id is not freed while the receiver runs', M.calls.at(-1).track === 'TR_live' && M.freed.length === 2, JSON.stringify(M.freed));
    for (let i = 0; i < ENDED_TRACKS_KEPT + 5; i++) {
        runTransformer(() => M, {
            options: { fn: 7, ctx: 4096, direction: 1, track: `TR_gone${i}`, kind: 1 },
            readable: new ReadableStream({ start(c) { c.enqueue(frame([1])); c.close(); } }),
            writable: new WritableStream({ write() {} }),
        });
    }
    await new Promise((r) => setTimeout(r, 50));
    const gone = Object.keys(frameCounts.tracks).filter((t) => t.startsWith('TR_gone'));
    check('ended tracks keep their counters, the latest few only', gone.length === ENDED_TRACKS_KEPT && !frameCounts.tracks.TR_gone0 && !!frameCounts.tracks[`TR_gone${ENDED_TRACKS_KEPT + 4}`], String(gone.length));
    check('a running track keeps its counters', !!frameCounts.tracks.TR_live);
    // Each ended receiver freed its frame's two buffers and its track id once.
    check('every ended receiver freed its track id', M.freed.length === 2 + (ENDED_TRACKS_KEPT + 5) * 3, String(M.freed.length));
    close();
    await new Promise((r) => setTimeout(r, 20));
    check('and the running one once it ends', M.freed.length === 2 + (ENDED_TRACKS_KEPT + 5) * 3 + 1, String(M.freed.length));
}

if (failures) {
    console.log(`frames: ${failures} failed`);
    process.exit(1);
}
console.log('frames: all checks passed');
