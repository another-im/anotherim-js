// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { HEADER_BYTES, parseFrame, useFrameSource, type FrameSource, type VideoFrame } from '../src/protocol/video-frames.js';
import { i420ToRgba, NativeVideo } from '../src/views/native-video.js';
import { waitUntil } from './timing.js';

/*
 * The native engine's video in the page: a frame as the shell serves it
 * (the frame stream's header and the I420 planes), the player that fetches
 * and draws them, and the colour conversion.
 */

/** A frame as framestream.h lays it out: magic, version, header_len, format, flags, w, h, payload, 0, pts. */
function wire(w: number, h: number, fill: [number, number, number], headerLen = HEADER_BYTES): ArrayBuffer {
    const cw = Math.ceil(w / 2);
    const ch = Math.ceil(h / 2);
    const payload = w * h + 2 * cw * ch;
    const buf = new ArrayBuffer(headerLen + payload);
    const d = new DataView(buf);
    d.setUint32(0, 0x31465654, true);
    d.setUint16(4, 1, true);
    d.setUint16(6, headerLen, true);
    d.setUint32(8, 0x30323449, true);
    d.setUint32(12, 1, true);
    d.setUint32(16, w, true);
    d.setUint32(20, h, true);
    d.setUint32(24, payload, true);
    const bytes = new Uint8Array(buf, headerLen);
    bytes.fill(fill[0], 0, w * h);
    bytes.fill(fill[1], w * h, w * h + cw * ch);
    bytes.fill(fill[2], w * h + cw * ch);
    return buf;
}

describe('a frame from the shell', () => {
    it('is the header and three planes, odd sizes rounded up for the chroma', () => {
        const f = parseFrame(wire(5, 3, [100, 110, 120]), 7)!;
        expect(f).toMatchObject({ seq: 7, width: 5, height: 3 });
        expect([f.y.length, f.u.length, f.v.length]).toEqual([15, 6, 6]);
        expect([f.y[0], f.u[0], f.v[5]]).toEqual([100, 110, 120]);
    });

    it('reads past a longer header, and refuses what is not a frame', () => {
        expect(parseFrame(wire(4, 2, [1, 2, 3], 48), 1)!.y[0]).toBe(1);
        const bad = wire(4, 2, [1, 2, 3]);
        new DataView(bad).setUint32(0, 0, true);
        expect(parseFrame(bad, 1)).toBeNull();
        expect(parseFrame(wire(4, 2, [1, 2, 3]).slice(0, 50), 1)).toBeNull();
        expect(parseFrame(new ArrayBuffer(10), 1)).toBeNull();
    });
});

describe('the colour conversion', () => {
    it('turns limited-range white, black and a red into RGB', () => {
        const px = (y: number, u: number, v: number) => {
            const out = new Uint8ClampedArray(4);
            i420ToRgba({ seq: 1, width: 1, height: 1, y: Uint8Array.of(y), u: Uint8Array.of(u), v: Uint8Array.of(v) }, out);
            return [...out];
        };
        expect(px(235, 128, 128)).toEqual([255, 255, 255, 255]);
        expect(px(16, 128, 128)).toEqual([0, 0, 0, 255]);
        const [r, g, b] = px(82, 90, 240);
        expect(r).toBeGreaterThan(240);
        expect(g).toBeLessThan(10);
        expect(b).toBeLessThan(10);
    });
});

describe('the player', () => {
    let restore: FrameSource | null = null;
    afterEach(() => {
        if (restore) useFrameSource(restore);
        restore = null;
    });

    it('fetches frame after frame, asking for the next after the last it drew, and stops when the stream is gone', async () => {
        const asked: Array<[string, number]> = [];
        let n = 0;
        restore = useFrameSource(async (name, after) => {
            asked.push([name, after]);
            if (++n > 3) return 'gone';
            return n === 2 ? null : (parseFrame(wire(2, 2, [16, 128, 128]), after + 1) as VideoFrame);
        });
        const p = new NativeVideo(document.createElement('canvas'));
        p.play('/tmp/tv-ab.sock');
        await waitUntil(() => !p.name);
        expect(asked).toEqual([
            ['/tmp/tv-ab.sock', 0],
            ['/tmp/tv-ab.sock', 1],
            ['/tmp/tv-ab.sock', 1],
            ['/tmp/tv-ab.sock', 2],
        ]);
        expect(p.frames).toBe(2);
        expect(p.canvas.width).toBe(2);
        expect(p.canvas.dataset.frames).toBe('2');
        expect(p.name).toBe('');
    });

    it('stops on "" and does not fetch for a stopped stream', async () => {
        let calls = 0;
        restore = useFrameSource(async () => {
            calls++;
            await new Promise((r) => setTimeout(r, 10));
            return null;
        });
        const p = new NativeVideo(document.createElement('canvas'));
        p.play('/tmp/tv-ab.sock');
        p.play('/tmp/tv-ab.sock');
        await new Promise((r) => setTimeout(r, 5));
        p.play('');
        const seen = calls;
        await new Promise((r) => setTimeout(r, 40));
        expect(seen).toBe(1);
        expect(calls).toBe(1);
    });

    it('restart() asks for the stream again from a fresh request, also after the loop gave up; stopped, it does nothing (#211)', async () => {
        const asked: Array<[string, number, boolean]> = [];
        let gone = true;
        restore = useFrameSource(async (name, after, signal) => {
            asked.push([name, after, !!signal?.aborted]);
            if (gone) return 'gone';
            return parseFrame(wire(2, 2, [16, 128, 128]), after + 1) as VideoFrame;
        });
        const p = new NativeVideo(document.createElement('canvas'));
        p.play('/tmp/tv-peer.sock');
        await waitUntil(() => !p.name);
        // Gone while the app was away; back in sight the same stream is asked for afresh.
        gone = false;
        p.restart();
        expect(p.name).toBe('/tmp/tv-peer.sock');
        await waitUntil(() => p.frames > 0);
        expect(asked[1]).toEqual(['/tmp/tv-peer.sock', 0, false]);
        p.stop();
        const n = asked.length;
        p.restart();
        await new Promise((r) => setTimeout(r, 30));
        expect(p.name).toBe('');
        expect(asked.length).toBe(n);
    });
});
