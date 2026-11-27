/*
 * The frame E2EE glue (web/frames.js) over a stand-in module: what it hands
 * tacky_wasm_frame_transform (fn, ctx, direction, the received track's id,
 * kind, codec from the metadata's mimeType, keyframe, ssrc, timestamp, the
 * bytes), and what it does with each answer: new bytes in place of the
 * frame's, -2 the frame as it was, anything else (and no module, no fn) the
 * frame dropped, never passed on in the clear. The real transform under the
 * real module is test-host's (its export) and tools/e2e-web-voice's (a call).
 */
import { codecOf, makeFrameTransform, workerTakesTransforms } from '../web/frames.js';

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
check('a scope without RTCTransformEvent takes no transforms', workerTakesTransforms({}) === false && workerTakesTransforms({ RTCTransformEvent: function () {} }) === true);

if (failures) {
    console.log(`frames: ${failures} failed`);
    process.exit(1);
}
console.log('frames: all checks passed');
