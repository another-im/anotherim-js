import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (name: string, scheme: string) => `${scheme}://localhost/${encodeURIComponent(name)}` }));

const { frameUrl, shellFrameSource, HEADER_BYTES } = await import('../src/protocol/video-frames.js');

/*
 * The Tauri shell's frame source (protocol/video-frames.ts): one fetch of
 * tackyvideo://localhost/<name>?after=<seq>, read as the shell answers it --
 * a frame with its number, nothing newer yet, or a stream that has gone.
 */

/** A 2x2 I420 frame as framestream.h lays it out. */
function frameBytes(): ArrayBuffer {
    const len = 4 + 2 * 1;
    const buf = new ArrayBuffer(HEADER_BYTES + len);
    const d = new DataView(buf);
    d.setUint32(0, 0x31465654, true);
    d.setUint16(6, HEADER_BYTES, true);
    d.setUint32(8, 0x30323449, true);
    d.setUint32(16, 2, true);
    d.setUint32(20, 2, true);
    d.setUint32(24, len, true);
    new Uint8Array(buf, HEADER_BYTES).set([10, 20, 30, 40, 128, 129]);
    return buf;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('the shell\'s frame source', () => {
    it('names a stream on the shell\'s video scheme', async () => {
        await expect(frameUrl('peer-1')).resolves.toBe('tackyvideo://localhost/peer-1');
    });

    it('fetches the frame after the one it has, uncached, numbered as the shell says', async () => {
        const fetch = vi.fn(async () => new Response(frameBytes(), { status: 200, headers: { 'X-Frame-Seq': '17' } }));
        vi.stubGlobal('fetch', fetch);
        const ctl = new AbortController();
        const f = await shellFrameSource('peer-1', 16, ctl.signal);
        expect(fetch).toHaveBeenCalledWith('tackyvideo://localhost/peer-1?after=16', { signal: ctl.signal, cache: 'no-store' });
        expect(f).toMatchObject({ seq: 17, width: 2, height: 2 });
        if (!f || f === 'gone') throw new Error('no frame');
        expect([...f.y]).toEqual([10, 20, 30, 40]);
        expect([...f.u]).toEqual([128]);
        expect([...f.v]).toEqual([129]);
    });

    it('numbers a frame one on when the shell gives no number', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(frameBytes(), { status: 200 })));
        await expect(shellFrameSource('peer-1', 4)).resolves.toMatchObject({ seq: 5 });
    });

    it('has nothing yet on a 204, and the stream gone on a 404', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
        await expect(shellFrameSource('peer-1', 0)).resolves.toBeNull();
        vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
        await expect(shellFrameSource('peer-1', 0)).resolves.toBe('gone');
    });

    it('takes a body that is not a frame as none', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(8), { status: 200 })));
        await expect(shellFrameSource('peer-1', 0)).resolves.toBeNull();
    });
});
