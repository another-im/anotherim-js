import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    isOggOpus,
    oggCrc,
    oggOpus,
    oggOpusPackets,
    oggOpusToWebm,
    opusPacketSamples,
    sniffContainer,
    webmOpusPackets,
    webmToOggOpus,
} from '../src/state/ogg-opus.js';

/** ffmpeg's two seconds of a 440 Hz tone, Ogg Opus (tools/media-samples). */
const FFMPEG_OGG = new Uint8Array(readFileSync(new URL('../../tools/media-samples/opus.ogg', import.meta.url)));

// -- a WebM as a recorder writes it -----------------------------------------------

const UNKNOWN = Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);

function id(n: number): number[] {
    const out: number[] = [];
    for (let v = n; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
    return out;
}

function size(n: number): number[] {
    if (n < 0x7f) return [0x80 | n];
    if (n < 0x3fff) return [0x40 | (n >> 8), n & 0xff];
    return [0x20 | (n >> 16), (n >> 8) & 0xff, n & 0xff];
}

function el(i: number, body: number[] | Uint8Array, unknown = false): number[] {
    const b = [...body];
    return [...id(i), ...(unknown ? UNKNOWN : size(b.length)), ...b];
}

function opusHead(channels = 1, preSkip = 0): number[] {
    return [...new TextEncoder().encode('OpusHead'), 1, channels, preSkip & 0xff, preSkip >> 8, 0x80, 0xbb, 0, 0, 0, 0, 0];
}

/** A 20 ms CELT packet (config 31, one frame) with some payload. */
function packet(n: number, len = 40): Uint8Array {
    const p = new Uint8Array(len);
    p[0] = (31 << 3) | 0;
    for (let i = 1; i < len; i++) p[i] = (n + i) & 0xff;
    return p;
}

function webm(
    packets: Uint8Array[],
    { unknown = true, head = true, blockGroup = false, lacing = false, codec = 'A_OPUS', extraAudio = false } = {},
): Uint8Array {
    const ebml = el(0x1a45dfa3, [...el(0x4282, new TextEncoder().encode('webm'))]);
    const track = [
        ...el(0xd7, [1]),
        ...el(0x86, new TextEncoder().encode(codec)),
        ...(head ? el(0x63a2, opusHead(1, 312)) : []),
        ...el(0x56aa, [0x63, 0x2e, 0xa0]), // 6.5 ms in nanoseconds
        ...el(0xe1, [...el(0x9f, [1])]),
    ];
    const tracks = el(0x1654ae6b, [...el(0xae, track), ...(extraAudio ? el(0xae, [...el(0xd7, [2]), ...el(0x86, new TextEncoder().encode('A_VORBIS'))]) : [])]);
    const blocks: number[] = [];
    packets.forEach((p, i) => {
        const header = [0x81, 0, (i * 20) & 0xff, lacing ? 0x82 : 0x80];
        const blk = [...header, ...p];
        blocks.push(...(blockGroup ? el(0xa0, [...el(0xa1, blk)]) : el(0xa3, blk)));
    });
    const cluster = el(0x1f43b675, [...el(0xe7, [0]), ...blocks], unknown);
    const segment = el(0x18538067, [...el(0x1549a966, [...el(0x2ad7b1, [0x0f, 0x42, 0x40])]), ...tracks, ...cluster], unknown);
    return Uint8Array.from([...ebml, ...segment]);
}

/** Each Ogg page: its header fields, and whether its checksum holds. */
function pages(b: Uint8Array) {
    const out: Array<{ flags: number; granule: number; seq: number; crcOk: boolean; segs: number }> = [];
    let at = 0;
    while (at < b.length) {
        const v = new DataView(b.buffer, b.byteOffset + at);
        const segs = b[at + 26]!;
        let len = 27 + segs;
        for (let i = 0; i < segs; i++) len += b[at + 27 + i]!;
        const page = b.slice(at, at + len);
        const stored = new DataView(page.buffer).getUint32(22, true);
        new DataView(page.buffer).setUint32(22, 0, true);
        out.push({ flags: b[at + 5]!, granule: v.getUint32(6, true) + v.getUint32(10, true) * 2 ** 32, seq: v.getUint32(18, true), crcOk: oggCrc(page) === stored, segs });
        at += len;
    }
    return out;
}

describe('the container a recording is in, by its bytes', () => {
    it('tells Ogg, WebM and MP4 apart, and nothing else for anything else', () => {
        expect(sniffContainer(FFMPEG_OGG)).toBe('ogg');
        expect(sniffContainer(webm([packet(0)]))).toBe('webm');
        expect(sniffContainer(Uint8Array.of(0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d))).toBe('mp4');
        expect(sniffContainer(new Uint8Array(64))).toBe('');
        expect(sniffContainer(new Uint8Array(0))).toBe('');
        expect(isOggOpus(FFMPEG_OGG)).toBe(true);
        expect(isOggOpus(webm([packet(0)]))).toBe(false);
    });
});

describe('Opus packets', () => {
    it('counts the 48 kHz samples a packet decodes to from its TOC byte (RFC 6716 §3.1)', () => {
        // SILK 10/20/40/60 ms, hybrid 10/20 ms, CELT 2.5..20 ms, one frame each.
        expect(opusPacketSamples(Uint8Array.of(0 << 3))).toBe(480);
        expect(opusPacketSamples(Uint8Array.of(3 << 3))).toBe(2880);
        expect(opusPacketSamples(Uint8Array.of(13 << 3))).toBe(960);
        expect(opusPacketSamples(Uint8Array.of(16 << 3))).toBe(120);
        expect(opusPacketSamples(Uint8Array.of(31 << 3))).toBe(960);
        // Two frames (codes 1 and 2), and code 3's count in the next byte.
        expect(opusPacketSamples(Uint8Array.of((31 << 3) | 1))).toBe(1920);
        expect(opusPacketSamples(Uint8Array.of((31 << 3) | 2))).toBe(1920);
        expect(opusPacketSamples(Uint8Array.of((31 << 3) | 3, 3))).toBe(2880);
        // Malformed: empty, code 3 without its count, more than 120 ms.
        expect(opusPacketSamples(new Uint8Array(0))).toBe(0);
        expect(opusPacketSamples(Uint8Array.of((31 << 3) | 3))).toBe(0);
        expect(opusPacketSamples(Uint8Array.of((3 << 3) | 3, 3))).toBe(0);
    });
});

describe('Ogg pages', () => {
    it('checksums a page as libogg does: the checksums of a file ffmpeg wrote hold', () => {
        const got = pages(FFMPEG_OGG);
        expect(got.length).toBeGreaterThan(2);
        expect(got.every((p) => p.crcOk)).toBe(true);
    });

    it('lays packets in pages: the header alone and first, the tags, the audio with its granule, the last one marked', () => {
        const packets = Array.from({ length: 120 }, (_, i) => packet(i));
        const ogg = oggOpus(packets, Uint8Array.from(opusHead()));
        const got = pages(ogg);
        expect(got.every((p) => p.crcOk)).toBe(true);
        expect(got.map((p) => p.seq)).toEqual(got.map((_, i) => i));
        expect(got[0]).toMatchObject({ flags: 0x02, granule: 0, segs: 1 });
        expect(got[1]).toMatchObject({ flags: 0, granule: 0 });
        // 50 packets (a second) a page: 50, 100, then the last 20, marked as the end.
        expect(got.slice(2).map((p) => p.granule)).toEqual([50 * 960, 100 * 960, 120 * 960]);
        expect(got.at(-1)!.flags).toBe(0x04);
        expect(isOggOpus(ogg)).toBe(true);
        const back = oggOpusPackets(ogg)!;
        expect(back.packets).toEqual(packets);
    });

    it('splits a packet longer than 255 bytes into lacing values and keeps a page under 255 of them', () => {
        const big = Array.from({ length: 30 }, (_, i) => packet(i, 1000));
        const ogg = oggOpus(big, Uint8Array.from(opusHead()));
        const got = pages(ogg);
        expect(got.every((p) => p.crcOk && p.segs <= 255)).toBe(true);
        expect(oggOpusPackets(ogg)!.packets).toEqual(big);
    });
});

describe('a WebM Opus recording as Ogg Opus', () => {
    const packets = Array.from({ length: 75 }, (_, i) => packet(i));

    it('reads a live WebM -- Segment and Cluster of unknown size, as MediaRecorder writes -- and keeps every packet', () => {
        const got = webmOpusPackets(webm(packets))!;
        expect(got.track).toMatchObject({ number: 1, channels: 1 });
        expect(got.track.head).toEqual(Uint8Array.from(opusHead(1, 312)));
        expect(got.packets).toEqual(packets);
        const ogg = webmToOggOpus(webm(packets))!;
        expect(isOggOpus(ogg)).toBe(true);
        expect(oggOpusPackets(ogg)).toEqual({ head: Uint8Array.from(opusHead(1, 312)), packets });
        expect(pages(ogg).at(-1)!.granule).toBe(75 * 960);
        expect(pages(ogg).every((p) => p.crcOk)).toBe(true);
    });

    it('reads one with sizes, and blocks in BlockGroups', () => {
        expect(oggOpusPackets(webmToOggOpus(webm(packets, { unknown: false }))!)!.packets).toEqual(packets);
        expect(oggOpusPackets(webmToOggOpus(webm(packets, { blockGroup: true }))!)!.packets).toEqual(packets);
    });

    it('makes the OpusHead from CodecDelay and the channels where the WebM has none', () => {
        const ogg = webmToOggOpus(webm(packets, { head: false }))!;
        const head = oggOpusPackets(ogg)!.head;
        expect(new TextDecoder().decode(head.subarray(0, 8))).toBe('OpusHead');
        expect(head[9]).toBe(1);
        // 6.5 ms at 48 kHz.
        expect(new DataView(head.buffer, head.byteOffset).getUint16(10, true)).toBe(312);
        expect(new DataView(head.buffer, head.byteOffset).getUint32(12, true)).toBe(48_000);
    });

    it('keeps what came before a recording cut short', () => {
        const whole = webm(packets);
        expect(oggOpusPackets(webmToOggOpus(whole.subarray(0, whole.length - 10))!)!.packets).toEqual(packets.slice(0, -1));
    });

    it('gives up, so the WebM goes as it is, on what it does not understand', () => {
        expect(webmToOggOpus(FFMPEG_OGG)).toBeNull();
        expect(webmToOggOpus(new Uint8Array(100))).toBeNull();
        expect(webmToOggOpus(webm(packets, { codec: 'A_VORBIS' }))).toBeNull();
        expect(webmToOggOpus(webm(packets, { lacing: true }))).toBeNull();
        expect(webmToOggOpus(webm(packets, { extraAudio: true }))).toBeNull();
        expect(webmToOggOpus(webm([]))).toBeNull();
        expect(webmToOggOpus(webm([Uint8Array.of((31 << 3) | 3)]))).toBeNull();
    });
});

describe('Ogg Opus as WebM, for an engine that plays no Ogg', () => {
    it('carries every packet and the header of a file ffmpeg wrote, and comes back the same', () => {
        const ogg = oggOpusPackets(FFMPEG_OGG)!;
        const w = oggOpusToWebm(FFMPEG_OGG)!;
        expect(sniffContainer(w)).toBe('webm');
        const read = webmOpusPackets(w)!;
        expect(read.track.head).toEqual(ogg.head);
        expect(read.packets).toEqual(ogg.packets);
        expect(oggOpusPackets(webmToOggOpus(w)!)!.packets).toEqual(ogg.packets);
    });

    it('starts a new Cluster before a block offset would overflow its 16 bits', () => {
        // 40 s of 20 ms packets: two Clusters.
        const long = Array.from({ length: 2000 }, (_, i) => packet(i, 10));
        const w = oggOpusToWebm(oggOpus(long, Uint8Array.from(opusHead())))!;
        let clusters = 0;
        for (let i = 0; i + 3 < w.length; i++) if (w[i] === 0x1f && w[i + 1] === 0x43 && w[i + 2] === 0xb6 && w[i + 3] === 0x75) clusters++;
        expect(clusters).toBe(2);
        expect(webmOpusPackets(w)!.packets).toEqual(long);
    });

    it('gives null for what is not Ogg Opus', () => {
        expect(oggOpusToWebm(webm([packet(0)]))).toBeNull();
        expect(oggOpusToWebm(new Uint8Array(40))).toBeNull();
    });
});
