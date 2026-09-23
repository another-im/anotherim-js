/*
 * A reader for the zip files WebXDC apps come as (`.xdc`, WEBXDC.md §1): the
 * central directory at the end names every entry, and each entry is stored
 * or deflated -- the two methods the WebXDC spec allows -- so this is a
 * hundred lines rather than a dependency. Inflation is the browser's own
 * `DecompressionStream('deflate-raw')`; a caller without one (a test under
 * node) hands in its own inflater.
 *
 * What is refused: encrypted entries, other methods, an entry whose sizes
 * disagree with the directory, and anything that does not end in a central
 * directory at all. Zip64 is not read: an app is a few megabytes.
 */

export type Inflate = (bytes: Uint8Array) => Promise<Uint8Array>;

export interface ZipEntry {
    name: string;
    size: number;
    read(): Promise<Uint8Array>;
}

const EOCD = 0x06054b50;
const CDIR = 0x02014b50;
const LOCAL = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

/** The default inflater: the platform's DecompressionStream. */
export async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') throw new Error('no inflater on this platform');
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The entries of a zip, directories left out, names as the archive spells
 * them (forward slashes, no leading slash).
 */
export function readZip(bytes: Uint8Array, inflate: Inflate = inflateRaw): ZipEntry[] {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // The end-of-central-directory record is the last 22 bytes plus a comment
    // of up to 65535; scan back for its signature.
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
        if (dv.getUint32(i, true) === EOCD) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const count = dv.getUint16(eocd + 10, true);
    const dirSize = dv.getUint32(eocd + 12, true);
    const dirAt = dv.getUint32(eocd + 16, true);
    if (dirAt + dirSize > bytes.length) throw new Error('zip directory out of range');
    const utf8 = new TextDecoder();
    const out: ZipEntry[] = [];
    let p = dirAt;
    for (let n = 0; n < count; n++) {
        if (p + 46 > bytes.length || dv.getUint32(p, true) !== CDIR) throw new Error('bad zip directory entry');
        const flags = dv.getUint16(p + 8, true);
        const method = dv.getUint16(p + 10, true);
        const compressed = dv.getUint32(p + 20, true);
        const size = dv.getUint32(p + 24, true);
        const nameLen = dv.getUint16(p + 28, true);
        const extraLen = dv.getUint16(p + 30, true);
        const commentLen = dv.getUint16(p + 32, true);
        const localAt = dv.getUint32(p + 42, true);
        const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
        p += 46 + nameLen + extraLen + commentLen;
        if (name.endsWith('/') || name === '') continue;
        if (flags & 0x1) throw new Error(`${name}: encrypted entries are not supported`);
        if (method !== STORED && method !== DEFLATED) throw new Error(`${name}: unsupported compression ${method}`);
        out.push({
            name,
            size,
            read: async () => {
                if (localAt + 30 > bytes.length || dv.getUint32(localAt, true) !== LOCAL) {
                    throw new Error(`${name}: bad local header`);
                }
                const ln = dv.getUint16(localAt + 26, true);
                const le = dv.getUint16(localAt + 28, true);
                const start = localAt + 30 + ln + le;
                if (start + compressed > bytes.length) throw new Error(`${name}: data out of range`);
                const data = bytes.subarray(start, start + compressed);
                if (method === STORED) {
                    if (compressed !== size) throw new Error(`${name}: stored size mismatch`);
                    return data;
                }
                const plain = await inflate(data);
                if (plain.length !== size) throw new Error(`${name}: inflated to ${plain.length}, directory says ${size}`);
                return plain;
            },
        });
    }
    return out;
}
