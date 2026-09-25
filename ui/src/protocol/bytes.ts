/**
 * Bytes across the JSON pipe.
 *
 * The transport carries strings, so a chunk of a data channel or a file's
 * contents read from the backend crosses as base64 (`tackyd-json.tcl`
 * declares such fields `base64` and decodes them itself). These two are the
 * page's half, in the 32 KiB steps `String.fromCharCode` tolerates.
 */

export function toBase64(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
    const s = atob(text);
    const out = new Uint8Array(new ArrayBuffer(s.length));
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}
