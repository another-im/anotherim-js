import { frameSource, type VideoFrame } from '../protocol/video-frames.js';

/**
 * Plays one of the native engine's frame streams (protocol/video-frames.ts)
 * on a canvas: fetches the newest frame, draws it, asks for the next, one
 * request in flight and at most one frame per display refresh -- a stream
 * that runs ahead is skipped to its newest frame by the shell, never
 * queued.
 *
 * Drawing is WebGL where there is one: the three I420 planes as luminance
 * textures and the BT.601 conversion in the fragment shader, which every
 * engine the app runs in has (WebKitGTK, WebView2, WKWebView, Android's
 * WebView). Without WebGL the conversion is done here into an ImageData,
 * slower but the same picture.
 */
export class NativeVideo {
    readonly canvas: HTMLCanvasElement;
    /** The stream playing, '' once stopped or given up. */
    #name = '';
    /** The stream asked for by play(), kept when the loop gives up, for restart(). */
    #wanted = '';
    #run = 0;
    #abort: AbortController | null = null;
    #painter: Painter | null = null;
    /** Frames drawn since the stream was set, for a test and the smoke. */
    frames = 0;

    constructor(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        // Android's WebView may lose the GL context while the app is in the
        // background: kept restorable, and the painter made again for it.
        canvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            this.#painter = null;
        });
        canvas.addEventListener('webglcontextrestored', () => {
            this.#painter = null;
        });
    }

    get name(): string {
        return this.#name;
    }

    /** Play `name`, or stop with ''. The same name again changes nothing. */
    play(name: string): void {
        if (name === this.#name) return;
        this.stop();
        this.#wanted = name;
        this.#name = name;
        if (!name) return;
        const run = ++this.#run;
        this.frames = 0;
        void this.#loop(run, name);
    }

    stop(): void {
        this.#run++;
        this.#name = '';
        this.#wanted = '';
        this.#abort?.abort();
        this.#abort = null;
    }

    /**
     * The stream asked for, from a fresh request: the page back in sight
     * (call-media.ts resumeSinks). In the background the requests stopped,
     * and the one in flight or the shell's reader may be stale, or the loop
     * gave up (#211); a stream really gone answers 404 again.
     */
    restart(): void {
        const name = this.#wanted;
        if (!name) return;
        this.stop();
        this.play(name);
    }

    async #loop(run: number, name: string): Promise<void> {
        let seq = 0;
        let failures = 0;
        while (run === this.#run) {
            this.#abort = new AbortController();
            let got: VideoFrame | null | 'gone';
            try {
                got = await frameSource()(name, seq, this.#abort.signal);
                failures = 0;
            } catch {
                if (run !== this.#run) return;
                // The shell busy or the request refused: try again, slower.
                // Given up, the stream is no longer playing, so the call
                // view's next play() of the same name starts it again.
                if (++failures > 20) {
                    this.#name = '';
                    return;
                }
                await sleep(200);
                continue;
            }
            if (run !== this.#run) return;
            if (got === 'gone') {
                this.#name = '';
                return;
            }
            if (got) {
                seq = got.seq;
                this.#draw(got);
                this.frames++;
                this.canvas.dataset.frames = String(this.frames);
            }
            // At most one request per display refresh, a frame or not: the
            // shell holds a request open for a while, but a source that
            // answers at once must not spin.
            await nextPaint();
        }
    }

    #draw(f: VideoFrame): void {
        if (this.canvas.width !== f.width || this.canvas.height !== f.height) {
            this.canvas.width = f.width;
            this.canvas.height = f.height;
        }
        this.#painter ??= glPainter(this.canvas) ?? canvasPainter(this.canvas);
        this.#painter?.(f);
    }
}

type Painter = (f: VideoFrame) => void;

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

function nextPaint(): Promise<void> {
    return new Promise((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 16)));
}

const VERTEX = `attribute vec2 p; varying vec2 t;
void main() { t = vec2((p.x + 1.0) / 2.0, (1.0 - p.y) / 2.0); gl_Position = vec4(p, 0.0, 1.0); }`;

// BT.601 limited range, what libwebrtc's I420 is.
const FRAGMENT = `precision mediump float; varying vec2 t;
uniform sampler2D ty; uniform sampler2D tu; uniform sampler2D tv;
void main() {
  float y = 1.164 * (texture2D(ty, t).r - 0.0625);
  float u = texture2D(tu, t).r - 0.5;
  float v = texture2D(tv, t).r - 0.5;
  gl_FragColor = vec4(y + 1.596 * v, y - 0.391 * u - 0.813 * v, y + 2.018 * u, 1.0);
}`;

function glPainter(canvas: HTMLCanvasElement): Painter | null {
    let gl: WebGLRenderingContext | null = null;
    try {
        gl = canvas.getContext('webgl', { preserveDrawingBuffer: true }) as WebGLRenderingContext | null;
    } catch {
        gl = null;
    }
    if (!gl || gl.isContextLost?.()) return null;
    const g = gl;
    const shader = (type: number, src: string) => {
        const s = g.createShader(type)!;
        g.shaderSource(s, src);
        g.compileShader(s);
        return s;
    };
    const prog = g.createProgram()!;
    g.attachShader(prog, shader(g.VERTEX_SHADER, VERTEX));
    g.attachShader(prog, shader(g.FRAGMENT_SHADER, FRAGMENT));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) return null;
    g.useProgram(prog);
    const buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
    const loc = g.getAttribLocation(prog, 'p');
    g.enableVertexAttribArray(loc);
    g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    const textures = (['ty', 'tu', 'tv'] as const).map((n, i) => {
        const tex = g.createTexture();
        g.activeTexture(g.TEXTURE0 + i);
        g.bindTexture(g.TEXTURE_2D, tex);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
        g.uniform1i(g.getUniformLocation(prog, n), i);
        return tex;
    });
    return (f) => {
        const cw = Math.ceil(f.width / 2);
        const ch = Math.ceil(f.height / 2);
        const planes: Array<[Uint8Array, number, number]> = [
            [f.y, f.width, f.height],
            [f.u, cw, ch],
            [f.v, cw, ch],
        ];
        planes.forEach(([data, w, h], i) => {
            g.activeTexture(g.TEXTURE0 + i);
            g.bindTexture(g.TEXTURE_2D, textures[i]!);
            g.texImage2D(g.TEXTURE_2D, 0, g.LUMINANCE, w, h, 0, g.LUMINANCE, g.UNSIGNED_BYTE, data);
        });
        g.viewport(0, 0, f.width, f.height);
        g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    };
}

function canvasPainter(canvas: HTMLCanvasElement): Painter | null {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return (f) => {
        const img = ctx.createImageData(f.width, f.height);
        i420ToRgba(f, img.data);
        ctx.putImageData(img, 0, 0);
    };
}

/** The frame as RGBA, BT.601 limited range: the painter without WebGL, and a test's check. */
export function i420ToRgba(f: VideoFrame, out: Uint8ClampedArray): void {
    const cw = Math.ceil(f.width / 2);
    for (let row = 0; row < f.height; row++) {
        for (let col = 0; col < f.width; col++) {
            const y = 1.164 * (f.y[row * f.width + col]! - 16);
            const c = (row >> 1) * cw + (col >> 1);
            const u = f.u[c]! - 128;
            const v = f.v[c]! - 128;
            const o = (row * f.width + col) * 4;
            out[o] = y + 1.596 * v;
            out[o + 1] = y - 0.391 * u - 0.813 * v;
            out[o + 2] = y + 2.018 * u;
            out[o + 3] = 255;
        }
    }
}
