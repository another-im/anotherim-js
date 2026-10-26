// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFrameSource, type FrameSource, type VideoFrame } from '../src/protocol/video-frames.js';
import { NativeVideo } from '../src/views/native-video.js';

/*
 * The native engine's video drawn: through WebGL (the three planes as
 * textures, one quad drawn), through a 2D canvas where WebGL is missing or
 * will not link, and the player's patience with a shell that refuses.
 */

let restore: FrameSource | null = null;

afterEach(() => {
    if (restore) useFrameSource(restore);
    restore = null;
    vi.useRealTimers();
});

function frame(seq: number, width: number, height: number, y = 235, u = 128, v = 128): VideoFrame {
    const cw = Math.ceil(width / 2);
    const ch = Math.ceil(height / 2);
    return { seq, width, height, y: new Uint8Array(width * height).fill(y), u: new Uint8Array(cw * ch).fill(u), v: new Uint8Array(cw * ch).fill(v) };
}

/** A source that serves these frames once each, then says the stream is gone. */
function serve(frames: VideoFrame[]): FrameSource {
    let i = 0;
    return async () => (i < frames.length ? frames[i++]! : 'gone');
}

async function played(p: NativeVideo): Promise<void> {
    for (let i = 0; i < 50 && p.name; i++) await new Promise((r) => setTimeout(r, 5));
}

/** A WebGL context that records what is drawn. */
function fakeGl(linked = true) {
    const log: Array<[string, ...unknown[]]> = [];
    const rec =
        (name: string, ret: unknown = undefined) =>
        (...a: unknown[]) => {
            log.push([name, ...a]);
            return ret;
        };
    const gl = {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        LINK_STATUS: 3,
        ARRAY_BUFFER: 4,
        STATIC_DRAW: 5,
        FLOAT: 6,
        UNPACK_ALIGNMENT: 7,
        TEXTURE0: 100,
        TEXTURE_2D: 8,
        TEXTURE_MIN_FILTER: 9,
        TEXTURE_MAG_FILTER: 10,
        TEXTURE_WRAP_S: 11,
        TEXTURE_WRAP_T: 12,
        LINEAR: 13,
        CLAMP_TO_EDGE: 14,
        LUMINANCE: 15,
        UNSIGNED_BYTE: 16,
        TRIANGLE_STRIP: 17,
        createShader: rec('createShader', {}),
        shaderSource: rec('shaderSource'),
        compileShader: rec('compileShader'),
        createProgram: rec('createProgram', {}),
        attachShader: rec('attachShader'),
        linkProgram: rec('linkProgram'),
        getProgramParameter: rec('getProgramParameter', linked),
        useProgram: rec('useProgram'),
        createBuffer: rec('createBuffer', {}),
        bindBuffer: rec('bindBuffer'),
        bufferData: rec('bufferData'),
        getAttribLocation: rec('getAttribLocation', 0),
        enableVertexAttribArray: rec('enableVertexAttribArray'),
        vertexAttribPointer: rec('vertexAttribPointer'),
        pixelStorei: rec('pixelStorei'),
        createTexture: rec('createTexture', {}),
        activeTexture: rec('activeTexture'),
        bindTexture: rec('bindTexture'),
        texParameteri: rec('texParameteri'),
        getUniformLocation: rec('getUniformLocation', {}),
        uniform1i: rec('uniform1i'),
        texImage2D: rec('texImage2D'),
        viewport: rec('viewport'),
        drawArrays: rec('drawArrays'),
    };
    return { gl, log };
}

/** A 2D context that keeps the last picture put. */
function fake2d() {
    const put: ImageData[] = [];
    const ctx = {
        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) as ImageData,
        putImageData: (img: ImageData) => void put.push(img),
    };
    return { ctx, put };
}

function canvasWith(contexts: { webgl?: () => unknown; '2d'?: () => unknown }): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.getContext = ((kind: string) => (contexts[kind as 'webgl' | '2d'] ?? (() => null))()) as never;
    return c;
}

describe('drawing with WebGL', () => {
    it('uploads the luminance plane and the two chroma planes, odd sizes rounded up, and draws one quad per frame', async () => {
        const { gl, log } = fakeGl();
        restore = useFrameSource(serve([frame(1, 5, 3), frame(2, 5, 3)]));
        const p = new NativeVideo(canvasWith({ webgl: () => gl }));
        p.play('cam');
        await played(p);
        expect(p.frames).toBe(2);
        expect([p.canvas.width, p.canvas.height]).toEqual([5, 3]);
        // One program, built once for both frames.
        expect(log.filter((l) => l[0] === 'linkProgram')).toHaveLength(1);
        const uploads = log.filter((l) => l[0] === 'texImage2D').map((l) => [l[4], l[5], (l[9] as Uint8Array).length]);
        expect(uploads).toEqual([
            [5, 3, 15],
            [3, 2, 6],
            [3, 2, 6],
            [5, 3, 15],
            [3, 2, 6],
            [3, 2, 6],
        ]);
        expect(log.filter((l) => l[0] === 'viewport')).toEqual([
            ['viewport', 0, 0, 5, 3],
            ['viewport', 0, 0, 5, 3],
        ]);
        expect(log.filter((l) => l[0] === 'drawArrays')).toEqual([
            ['drawArrays', gl.TRIANGLE_STRIP, 0, 4],
            ['drawArrays', gl.TRIANGLE_STRIP, 0, 4],
        ]);
    });
});

describe('drawing without WebGL', () => {
    it('converts on the page into a 2D canvas when the program will not link', async () => {
        const { gl } = fakeGl(false);
        const { ctx, put } = fake2d();
        restore = useFrameSource(serve([frame(1, 2, 2, 235)]));
        const p = new NativeVideo(canvasWith({ webgl: () => gl, '2d': () => ctx }));
        p.play('cam');
        await played(p);
        expect(put).toHaveLength(1);
        // Limited-range white is white.
        expect([...put[0]!.data.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    });

    it('converts on the page when asking for WebGL throws, and draws nothing with no canvas context at all', async () => {
        const { ctx, put } = fake2d();
        restore = useFrameSource(serve([frame(1, 1, 1, 16)]));
        const p = new NativeVideo(
            canvasWith({
                webgl: () => {
                    throw new Error('no GPU');
                },
                '2d': () => ctx,
            }),
        );
        p.play('cam');
        await played(p);
        expect([...put[0]!.data]).toEqual([0, 0, 0, 255]);

        restore = useFrameSource(serve([frame(1, 1, 1)]));
        const none = new NativeVideo(canvasWith({}));
        none.play('cam');
        await played(none);
        // Counted as received, nothing painted, and nothing thrown.
        expect(none.frames).toBe(1);
    });
});

describe('a shell that refuses', () => {
    it('is asked again, slower, and a frame after the refusals is drawn', async () => {
        vi.useFakeTimers();
        let asked = 0;
        const { ctx, put } = fake2d();
        restore = useFrameSource(async () => {
            asked++;
            if (asked <= 3) throw new Error('busy');
            return asked === 4 ? frame(1, 1, 1) : 'gone';
        });
        const p = new NativeVideo(canvasWith({ '2d': () => ctx }));
        p.play('cam');
        await vi.advanceTimersByTimeAsync(199);
        expect(asked).toBe(1);
        await vi.advanceTimersByTimeAsync(2 * 200 + 100);
        expect(asked).toBe(5);
        expect(put).toHaveLength(1);
        expect(p.name).toBe('');
    });

    it('gives up after twenty refusals in a row, and the same stream played again starts over', async () => {
        vi.useFakeTimers();
        let asked = 0;
        restore = useFrameSource(async () => {
            asked++;
            throw new Error('refused');
        });
        const p = new NativeVideo(canvasWith({}));
        p.play('cam');
        await vi.advanceTimersByTimeAsync(200 * 30);
        expect(asked).toBe(21);
        expect(p.name).toBe('');
        p.play('cam');
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toBe(22);
        p.stop();
    });

    it('a stream stopped while a request was refused is not asked again', async () => {
        vi.useFakeTimers();
        let asked = 0;
        let refuse: (e: Error) => void = () => {};
        restore = useFrameSource(() => {
            asked++;
            return new Promise((_ok, no) => (refuse = no));
        });
        const p = new NativeVideo(canvasWith({}));
        p.play('cam');
        await vi.advanceTimersByTimeAsync(0);
        p.stop();
        refuse(new Error('aborted'));
        await vi.advanceTimersByTimeAsync(1000);
        expect(asked).toBe(1);
    });
});
