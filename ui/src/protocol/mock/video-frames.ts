import type { FrameSource, VideoFrame } from '../video-frames.js';

/**
 * The mock's frame streams (`mock nativeVideo`): pictures made here, 15 a
 * second, where the shell would serve a camera's -- someone against a window
 * for the peer (`mock-remote-*`), a darker room for the self-view
 * (`mock-self-*`), and a page of text for a shared screen
 * (`mock-remote-screen-*`, `mock-self-screen-*`). Any other name is a stream that has gone.
 */
export const mockFrames: FrameSource = async (name, after, signal) => {
    if (!name.startsWith('mock-')) return 'gone';
    await new Promise((r) => setTimeout(r, after ? 66 : 0));
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (/^mock-(remote|self)-screen-/.test(name)) return screenPicture(after + 1);
    return picture(name.startsWith('mock-self-'), after + 1);
};

/** Y/U/V of an RGB colour, BT.601 limited range. */
function yuv(r: number, g: number, b: number): [number, number, number] {
    return [16 + 0.257 * r + 0.504 * g + 0.098 * b, 128 - 0.148 * r - 0.291 * g + 0.439 * b, 128 + 0.439 * r - 0.368 * g - 0.071 * b];
}

/** A shared screen, 16:9: a window with a side bar and lines of text, the cursor's line moving. */
function screenPicture(seq: number): VideoFrame {
    const width = 640;
    const height = 360;
    const y = new Uint8Array(width * height).fill(225);
    const u = new Uint8Array((width / 2) * (height / 2)).fill(128);
    const v = new Uint8Array((width / 2) * (height / 2)).fill(128);
    const box = (x: number, top: number, w: number, h: number, luma: number) => {
        for (let py = top; py < top + h; py++) y.fill(luma, py * width + x, py * width + x + w);
    };
    box(0, 0, width, 26, 70);
    box(0, 26, 140, height - 26, 190);
    for (let i = 0; i < 9; i++) box(16, 44 + i * 30, 70 + ((i * 37) % 40), 8, 120);
    for (let i = 0; i < 14; i++) box(168, 48 + i * 21, 260 + ((i * 83) % 170), 7, 90);
    box(164, 44 + (Math.floor(seq / 8) % 14) * 21, 3, 15, 30);
    return { seq, width, height, y, u, v };
}

function picture(self: boolean, seq: number): VideoFrame {
    const width = 320;
    const height = 240;
    const cw = width / 2;
    const ch = height / 2;
    const y = new Uint8Array(width * height);
    const u = new Uint8Array(cw * ch);
    const v = new Uint8Array(cw * ch);
    const bob = Math.sin(seq / 6) * 3;
    const at = (px: number, py: number): [number, number, number] => {
        const face = ((px - 160) / 38) ** 2 + ((py - 110 - bob) / 46) ** 2 < 1;
        const hair = ((px - 160) / 44) ** 2 + ((py - 92 - bob) / 50) ** 2 < 1;
        const body = ((px - 160) / 100) ** 2 + ((py - 250) / 85) ** 2 < 1;
        if (face) return [224, 172, 138];
        if (hair) return [59, 42, 32];
        if (body) return self ? [47, 111, 143] : [201, 162, 39];
        const t = py / height;
        return self ? [61 - 24 * t, 70 - 28 * t, 84 - 33 * t] : [207 + 32 * t, 224 + 6 * t, 238 - 22 * t];
    };
    for (let py = 0; py < height; py++) {
        for (let px = 0; px < width; px++) {
            const [Y, U, V] = yuv(...at(px, py));
            y[py * width + px] = Y;
            if (!(py & 1) && !(px & 1)) {
                u[(py >> 1) * cw + (px >> 1)] = U;
                v[(py >> 1) * cw + (px >> 1)] = V;
            }
        }
    }
    return { seq, width, height, y, u, v };
}
