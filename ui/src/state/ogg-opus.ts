/**
 * A recorded voice note's container, read from its bytes, and WebM Opus
 * rewritten as Ogg Opus without decoding anything.
 *
 * Chromium (Windows' WebView2, Android's WebView, Chrome), WebKitGTK and
 * Safari from 18.4 record Opus only in WebM; Firefox alone writes Ogg. Ogg
 * Opus (RFC 7845) is what a voice note is elsewhere: Conversations records
 * it, Telegram takes nothing else as a voice message (tackygram sends Ogg
 * Opus as a voice note and other audio as a song), and WebM from a
 * recorder has no duration and no cues for a player to seek by. The Opus
 * packets are the same in both; only the framing differs, so the WebM's
 * blocks are taken out as they are and laid in Ogg pages, each page's
 * granule position counted from the packets' own TOC bytes (RFC 6716 §3.1).
 *
 * The WebM reader walks the EBML elements in order and steps into the
 * masters it needs, so a recorder's live stream -- a Segment and Clusters
 * of unknown size, as MediaRecorder writes them -- reads as a file with
 * sizes does. Anything it does not understand (no Opus track, a laced
 * block, a second audio track interleaved) gives null, and the caller keeps
 * the WebM: a note in the wrong container is better than no note.
 */

/** What a recording's first bytes say it is. */
export type Container = 'ogg' | 'webm' | 'mp4' | '';

export function sniffContainer(b: Uint8Array): Container {
    if (b.length >= 4 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'ogg';
    if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
    if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'mp4';
    return '';
}

/** Whether these bytes are an Ogg stream whose first packet is an Opus header. */
export function isOggOpus(b: Uint8Array): boolean {
    if (sniffContainer(b) !== 'ogg' || b.length < 28) return false;
    const off = 27 + b[26]!;
    return b.length >= off + 8 && ascii(b, off, 8) === 'OpusHead';
}

function ascii(b: Uint8Array, at: number, n: number): string {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(b[at + i]!);
    return s;
}

// -- WebM -----------------------------------------------------------------------

const ID_SEGMENT = 0x18538067;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_CODEC_ID = 0x86;
const ID_CODEC_PRIVATE = 0x63a2;
const ID_CODEC_DELAY = 0x56aa;
const ID_AUDIO = 0xe1;
const ID_CHANNELS = 0x9f;
const ID_CLUSTER = 0x1f43b675;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_SIMPLE_BLOCK = 0xa3;

/** Masters stepped into rather than over. */
const MASTERS = new Set([ID_SEGMENT, ID_TRACKS, ID_TRACK_ENTRY, ID_AUDIO, ID_CLUSTER, ID_BLOCK_GROUP]);

/** An EBML variable-length integer at `at`: its value, its length, and whether it is "unknown". */
function vint(b: Uint8Array, at: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | null {
    const first = b[at];
    if (first === undefined || first === 0) return null;
    let len = 1;
    while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
    if (len > 8 || at + len > b.length) return null;
    let value = keepMarker ? first : first & (0xff >> len);
    let ones = (first & (0xff >> len)) === 0xff >> len;
    for (let i = 1; i < len; i++) {
        const byte = b[at + i]!;
        value = value * 256 + byte;
        if (byte !== 0xff) ones = false;
    }
    return { value, len, unknown: !keepMarker && ones };
}

function uint(b: Uint8Array, at: number, n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + b[at + i]!;
    return v;
}

interface OpusTrack {
    number: number;
    head: Uint8Array | null;
    channels: number;
    /** CodecDelay in samples at 48 kHz, for an OpusHead made here. */
    delay: number;
}

/** The Opus track and its packets, in order; null when this is not WebM Opus we can read. */
export function webmOpusPackets(b: Uint8Array): { track: OpusTrack; packets: Uint8Array[] } | null {
    if (sniffContainer(b) !== 'webm') return null;
    const tracks: Array<{ number: number; codec: string; head: Uint8Array | null; channels: number; delay: number }> = [];
    let entry: (typeof tracks)[number] | null = null;
    const blocks: Array<{ track: number; data: Uint8Array }> = [];
    let at = 0;
    while (at < b.length) {
        const id = vint(b, at, true);
        if (!id) break;
        const size = vint(b, at + id.len, false);
        if (!size) break;
        const body = at + id.len + size.len;
        if (MASTERS.has(id.value)) {
            if (id.value === ID_TRACK_ENTRY) {
                entry = { number: 0, codec: '', head: null, channels: 0, delay: 0 };
                tracks.push(entry);
            }
            // Its children follow; a master of unknown size ends where the
            // next element at its own level begins, which reads the same.
            at = body;
            continue;
        }
        if (size.unknown) return null;
        const end = body + size.value;
        if (end > b.length) {
            // A recording cut short ends in a partial element: what came
            // before it is the note.
            break;
        }
        switch (id.value) {
            case ID_TRACK_NUMBER:
                if (entry) entry.number = uint(b, body, size.value);
                break;
            case ID_CODEC_ID:
                if (entry) entry.codec = ascii(b, body, size.value).replace(/\0+$/, '');
                break;
            case ID_CODEC_PRIVATE:
                if (entry) entry.head = b.slice(body, end);
                break;
            case ID_CHANNELS:
                if (entry) entry.channels = uint(b, body, size.value);
                break;
            case ID_CODEC_DELAY:
                // Nanoseconds.
                if (entry) entry.delay = Math.round((uint(b, body, size.value) * 48_000) / 1e9);
                break;
            case ID_SIMPLE_BLOCK:
            case ID_BLOCK: {
                const tn = vint(b, body, false);
                if (!tn) return null;
                const flags = b[body + tn.len + 2];
                if (flags === undefined) return null;
                // Lacing (several frames in one block): not what a recorder writes.
                if (flags & 0x06) return null;
                blocks.push({ track: tn.value, data: b.subarray(body + tn.len + 3, end) });
                break;
            }
        }
        at = end;
    }
    const opus = tracks.find((t) => t.codec === 'A_OPUS');
    if (!opus || opus.number === 0) return null;
    if (tracks.some((t) => t !== opus && t.codec.startsWith('A_'))) return null;
    const packets = blocks.filter((k) => k.track === opus.number && k.data.length > 0).map((k) => k.data);
    if (!packets.length) return null;
    const head = opus.head && opus.head.length >= 19 && ascii(opus.head, 0, 8) === 'OpusHead' ? opus.head : null;
    return { track: { number: opus.number, head, channels: opus.channels || 1, delay: opus.delay }, packets };
}

// -- Opus -----------------------------------------------------------------------

/** How many 48 kHz samples an Opus packet decodes to (RFC 6716 §3.1); 0 for a malformed one. */
export function opusPacketSamples(p: Uint8Array): number {
    const toc = p[0];
    if (toc === undefined) return 0;
    const config = toc >> 3;
    let frame: number; // in 48 kHz samples
    if (config < 12) frame = [480, 960, 1920, 2880][config & 3]!;
    else if (config < 16) frame = [480, 960][config & 1]!;
    else frame = [120, 240, 480, 960][config & 3]!;
    const code = toc & 3;
    let frames: number;
    if (code === 0) frames = 1;
    else if (code !== 3) frames = 2;
    else {
        if (p.length < 2) return 0;
        frames = p[1]! & 0x3f;
    }
    // At most 120 ms in a packet.
    return frames * frame > 5760 ? 0 : frames * frame;
}

function opusHead(channels: number, preSkip: number): Uint8Array {
    const h = new Uint8Array(19);
    h.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); // OpusHead
    h[8] = 1;
    h[9] = channels;
    const v = new DataView(h.buffer);
    v.setUint16(10, preSkip, true);
    v.setUint32(12, 48_000, true);
    return h;
}

function opusTags(vendor: string): Uint8Array {
    const ven = new TextEncoder().encode(vendor);
    const t = new Uint8Array(8 + 4 + ven.length + 4);
    t.set(new TextEncoder().encode('OpusTags'));
    const v = new DataView(t.buffer);
    v.setUint32(8, ven.length, true);
    t.set(ven, 12);
    v.setUint32(12 + ven.length, 0, true);
    return t;
}

// -- Ogg ------------------------------------------------------------------------

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let r = i << 24;
        for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
        table[i] = r >>> 0;
    }
    return table;
})();

/** Ogg's page checksum: CRC-32, polynomial 0x04c11db7, unreflected, from 0. */
export function oggCrc(b: Uint8Array): number {
    let crc = 0;
    for (const byte of b) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]!) >>> 0;
    return crc >>> 0;
}

function oggPage(packets: Uint8Array[], granule: number, serial: number, seq: number, flags: number): Uint8Array<ArrayBuffer> {
    const lacing: number[] = [];
    let bodyLen = 0;
    for (const p of packets) {
        let n = p.length;
        while (n >= 255) {
            lacing.push(255);
            n -= 255;
        }
        lacing.push(n);
        bodyLen += p.length;
    }
    const page = new Uint8Array(27 + lacing.length + bodyLen);
    const v = new DataView(page.buffer);
    page.set([0x4f, 0x67, 0x67, 0x53]); // OggS
    page[4] = 0;
    page[5] = flags;
    v.setUint32(6, granule % 0x100000000, true);
    v.setUint32(10, Math.floor(granule / 0x100000000), true);
    v.setUint32(14, serial, true);
    v.setUint32(18, seq, true);
    page[26] = lacing.length;
    page.set(lacing, 27);
    let at = 27 + lacing.length;
    for (const p of packets) {
        page.set(p, at);
        at += p.length;
    }
    v.setUint32(22, oggCrc(page), true);
    return page;
}

/** About a second of audio a page, and never more than Ogg's 255 lacing values. */
const PAGE_PACKETS = 50;

/** Opus packets as an Ogg Opus file (RFC 7845). */
export function oggOpus(packets: Uint8Array[], head: Uint8Array, serial = 0x616e6f74): Uint8Array<ArrayBuffer> {
    const pages: Uint8Array[] = [];
    let seq = 0;
    pages.push(oggPage([head], 0, serial, seq++, 0x02));
    pages.push(oggPage([opusTags('another.im')], 0, serial, seq++, 0));
    let granule = 0;
    let page: Uint8Array[] = [];
    let segs = 0;
    for (let i = 0; i < packets.length; i++) {
        const p = packets[i]!;
        const need = Math.floor(p.length / 255) + 1;
        if (page.length && (page.length >= PAGE_PACKETS || segs + need > 255)) {
            pages.push(oggPage(page, granule, serial, seq++, 0));
            page = [];
            segs = 0;
        }
        page.push(p);
        segs += need;
        granule += opusPacketSamples(p);
    }
    pages.push(oggPage(page, granule, serial, seq++, 0x04));
    const out = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of pages) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

/** A WebM Opus recording as Ogg Opus; null when it is not one this can read. */
export function webmToOggOpus(webm: Uint8Array): Uint8Array<ArrayBuffer> | null {
    const got = webmOpusPackets(webm);
    if (!got) return null;
    const { track, packets } = got;
    if (packets.some((p) => opusPacketSamples(p) === 0)) return null;
    // Chromium and WebKitGTK write the OpusHead as the track's CodecPrivate;
    // without one it is made here, its pre-skip the WebM's CodecDelay, else
    // 312 samples, libopus's own look-ahead at 48 kHz.
    const head = track.head ?? opusHead(track.channels, track.delay || 312);
    return oggOpus(packets, head);
}

// -- and back: Ogg Opus as WebM, for an engine that plays no Ogg ----------------

/** The Opus header and packets of an Ogg Opus file; null when it is not one. */
export function oggOpusPackets(b: Uint8Array): { head: Uint8Array; packets: Uint8Array[] } | null {
    if (!isOggOpus(b)) return null;
    const all: Uint8Array[] = [];
    let serial: number | null = null;
    let partial: Uint8Array[] = [];
    let at = 0;
    while (at + 27 <= b.length) {
        if (b[at] !== 0x4f || b[at + 1] !== 0x67 || b[at + 2] !== 0x67 || b[at + 3] !== 0x53) return null;
        const v = new DataView(b.buffer, b.byteOffset + at);
        const segs = b[at + 26]!;
        const pageSerial = v.getUint32(14, true);
        let body = at + 27 + segs;
        if (body > b.length) break;
        const mine = serial === null || serial === pageSerial;
        if (serial === null) serial = pageSerial;
        for (let i = 0; i < segs; i++) {
            const n = b[at + 27 + i]!;
            if (body + n > b.length) return null;
            if (mine) partial.push(b.subarray(body, body + n));
            body += n;
            if (mine && n < 255) {
                const len = partial.reduce((s, p) => s + p.length, 0);
                const p = new Uint8Array(len);
                let o = 0;
                for (const q of partial) {
                    p.set(q, o);
                    o += q.length;
                }
                all.push(p);
                partial = [];
            }
        }
        at = body;
    }
    const [head, , ...packets] = all;
    if (!head || ascii(head, 0, 8) !== 'OpusHead' || head.length < 19) return null;
    const audio = packets.filter((p) => p.length > 0);
    return audio.length ? { head, packets: audio } : null;
}

function vintSize(n: number): Uint8Array {
    // Eight bytes, always: 0x01 then seven of the value.
    const out = new Uint8Array(8);
    out[0] = 0x01;
    let v = n;
    for (let i = 7; i >= 1; i--) {
        out[i] = v % 256;
        v = Math.floor(v / 256);
    }
    return out;
}

function idBytes(id: number): Uint8Array {
    const out: number[] = [];
    let v = id;
    while (v > 0) {
        out.unshift(v & 0xff);
        v = Math.floor(v / 256);
    }
    return Uint8Array.from(out);
}

function cat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

function el(id: number, ...body: Uint8Array[]): Uint8Array<ArrayBuffer> {
    const payload = cat(body);
    return cat([idBytes(id), vintSize(payload.length), payload]);
}

function elUint(id: number, n: number): Uint8Array {
    const bytes: number[] = [];
    let v = n;
    do {
        bytes.unshift(v % 256);
        v = Math.floor(v / 256);
    } while (v > 0);
    return el(id, Uint8Array.from(bytes));
}

function elFloat(id: number, n: number): Uint8Array {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, n);
    return el(id, b);
}

function elString(id: number, s: string): Uint8Array {
    return el(id, new TextEncoder().encode(s));
}

/** A new Cluster before a block's offset from the Cluster's time would leave a signed 16 bits. */
const CLUSTER_MS = 30_000;

/** Ogg Opus as WebM Opus (no decoding: the same packets, Matroska's blocks); null when it is not Ogg Opus. */
export function oggOpusToWebm(ogg: Uint8Array): Uint8Array<ArrayBuffer> | null {
    const got = oggOpusPackets(ogg);
    if (!got) return null;
    const { head, packets } = got;
    if (packets.some((p) => opusPacketSamples(p) === 0)) return null;
    const channels = head[9]! || 1;
    const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true);
    const clusters: Uint8Array[] = [];
    let samples = 0;
    let blocks: Uint8Array[] = [];
    let clusterMs = 0;
    for (const p of packets) {
        const ms = Math.round(samples / 48);
        if (blocks.length && ms - clusterMs >= CLUSTER_MS) {
            clusters.push(el(ID_CLUSTER, elUint(0xe7, clusterMs), ...blocks));
            blocks = [];
        }
        if (!blocks.length) clusterMs = ms;
        const rel = ms - clusterMs;
        // Track 1, the offset as a signed 16 bits, a keyframe.
        blocks.push(el(ID_SIMPLE_BLOCK, Uint8Array.of(0x81, (rel >> 8) & 0xff, rel & 0xff, 0x80), p));
        samples += opusPacketSamples(p);
    }
    if (blocks.length) clusters.push(el(ID_CLUSTER, elUint(0xe7, clusterMs), ...blocks));
    const header = el(
        0x1a45dfa3,
        elUint(0x4286, 1),
        elUint(0x42f7, 1),
        elUint(0x42f2, 4),
        elUint(0x42f3, 8),
        elString(0x4282, 'webm'),
        elUint(0x4287, 4),
        elUint(0x4285, 2),
    );
    const info = el(
        0x1549a966,
        elUint(0x2ad7b1, 1_000_000),
        elString(0x4d80, 'another.im'),
        elString(0x5741, 'another.im'),
        elFloat(0x4489, Math.max(0, samples - preSkip) / 48),
    );
    const tracks = el(
        ID_TRACKS,
        el(
            ID_TRACK_ENTRY,
            elUint(ID_TRACK_NUMBER, 1),
            elUint(0x73c5, 1),
            elUint(0x83, 2),
            elString(ID_CODEC_ID, 'A_OPUS'),
            el(ID_CODEC_PRIVATE, head),
            elUint(ID_CODEC_DELAY, Math.round((preSkip * 1e9) / 48_000)),
            elUint(0x56bb, 80_000_000),
            el(ID_AUDIO, elFloat(0xb5, 48_000), elUint(ID_CHANNELS, channels)),
        ),
    );
    return cat([header, el(ID_SEGMENT, info, tracks, ...clusters)]);
}
