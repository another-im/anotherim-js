/**
 * The native engine's video frames, as the page fetches them.
 *
 * With the `native` engine libwebrtc runs inside the backend, opens the
 * camera and decodes the peer's video itself, and publishes every frame on
 * a frame stream (libtacky's tacky-media/webrtc/framestream): `calls
 * <VideoTrack>` names the peer's stream, `calls <VideoPreview>` our own.
 * The page cannot open a socket, so the Tauri shell reads the streams and
 * serves the newest frame over its `tackyvideo` scheme
 * (src-tauri/src/video_frames.rs):
 *
 *     GET tackyvideo://localhost/<name>?after=<seq>
 *       200  header (40 bytes, framestream.h's) + I420 planes; X-Frame-Seq
 *       204  nothing newer yet
 *       404  no such stream (any more)
 *
 * A source is what fetches one frame; the Tauri one is the default, and
 * the mock backend puts its own in (`useFrameSource`) so the call screen's
 * native video can be seen without a shell.
 */

export interface VideoFrame {
    seq: number;
    width: number;
    height: number;
    /** The packed planes: Y (w*h), then U and V ((w+1)/2 * (h+1)/2 each). */
    y: Uint8Array;
    u: Uint8Array;
    v: Uint8Array;
}

/** One frame of `name` newer than `after`: the frame, null for none yet, 'gone' when the stream is. */
export type FrameSource = (name: string, after: number, signal?: AbortSignal) => Promise<VideoFrame | null | 'gone'>;

const MAGIC = 0x31465654;
const FMT_I420 = 0x30323449;
export const HEADER_BYTES = 40;

/** A frame as the stream sends it (and the shell serves it), or null when it is not one. */
export function parseFrame(buf: ArrayBuffer, seq: number): VideoFrame | null {
    if (buf.byteLength < HEADER_BYTES) return null;
    const d = new DataView(buf);
    if (d.getUint32(0, true) !== MAGIC || d.getUint32(8, true) !== FMT_I420) return null;
    const headerLen = d.getUint16(6, true);
    const width = d.getUint32(16, true);
    const height = d.getUint32(20, true);
    const len = d.getUint32(24, true);
    const cw = Math.ceil(width / 2);
    const ch = Math.ceil(height / 2);
    if (!width || !height || len !== width * height + 2 * cw * ch || buf.byteLength < headerLen + len) return null;
    const y = new Uint8Array(buf, headerLen, width * height);
    const u = new Uint8Array(buf, headerLen + width * height, cw * ch);
    const v = new Uint8Array(buf, headerLen + width * height + cw * ch, cw * ch);
    return { seq, width, height, y, u, v };
}

/** Where the shell serves a stream: tackyvideo://localhost/... or http://tackyvideo.localhost/... (Windows, Android). */
export async function frameUrl(name: string): Promise<string> {
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    return convertFileSrc(name, 'tackyvideo');
}

/** The Tauri shell's source: one fetch, which the shell holds open briefly for a frame. */
export const shellFrameSource: FrameSource = async (name, after, signal) => {
    const res = await fetch(`${await frameUrl(name)}?after=${after}`, { signal, cache: 'no-store' });
    if (res.status === 404) return 'gone';
    if (res.status !== 200) return null;
    const seq = Number(res.headers.get('X-Frame-Seq') ?? after + 1) || after + 1;
    return parseFrame(await res.arrayBuffer(), seq);
};

let source: FrameSource = shellFrameSource;

/** The source every player fetches from. */
export function frameSource(): FrameSource {
    return source;
}

/** Put another source in (the mock backend's); returns the one it replaced. */
export function useFrameSource(next: FrameSource): FrameSource {
    const prev = source;
    source = next;
    return prev;
}
