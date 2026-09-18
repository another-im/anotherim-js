/**
 * `lenpipe` framing, as `another-tacky/lib/lenpipe` writes it:
 *
 *     <decimal-byte-length>\n<utf8-json>
 *
 * The length counts **bytes of UTF-8**, not characters, so a body with a
 * non-ASCII character is longer than its `String.length` (PROJECT.md §5.3 notes
 * that sending bare JSON instead gets a confusing `lenpipe` error).
 *
 * `postMessage` could carry whole strings and skip this, but the worker's Tcl
 * side is `tackyd-json.tcl` driving a real `lenpipe` channel, so the framing
 * has to be produced and consumed somewhere. Doing it here keeps the Tcl entry
 * point byte-identical to the one the GTK client already spawns.
 */

const encoder = new TextEncoder();

/** Frame one JSON text for the wire. */
export function encodeFrame(json: string): string {
    return `${encoder.encode(json).length}\n${json}`;
}

/**
 * Incremental reader. Feed it whatever arrives; it yields complete JSON texts.
 *
 * It buffers as a string and counts bytes only across the candidate body,
 * because a partial frame may split a multi-byte character.
 */
export class FrameReader {
    #buffer = '';

    /** Feed a chunk; returns every frame that completed. */
    push(chunk: string): string[] {
        this.#buffer += chunk;
        const out: string[] = [];
        for (;;) {
            const nl = this.#buffer.indexOf('\n');
            if (nl < 0) break;
            const header = this.#buffer.slice(0, nl);
            const want = Number(header);
            if (!/^\d+$/.test(header) || !Number.isSafeInteger(want)) {
                throw new TypeError(`lenpipe: bad length header ${JSON.stringify(header)}`);
            }
            const body = takeBytes(this.#buffer, nl + 1, want);
            if (body === null) break; // not all here yet
            out.push(body);
            this.#buffer = this.#buffer.slice(nl + 1 + body.length);
        }
        return out;
    }

    /** True when nothing is half-read; a clean shutdown expects this. */
    get empty(): boolean {
        return this.#buffer.length === 0;
    }
}

/**
 * Take exactly `wantBytes` UTF-8 bytes from `s` starting at `from`, or null if
 * the string does not hold that many yet.
 */
function takeBytes(s: string, from: number, wantBytes: number): string | null {
    let bytes = 0;
    let i = from;
    while (i < s.length && bytes < wantBytes) {
        const code = s.codePointAt(i) as number;
        const chars = code > 0xffff ? 2 : 1;
        bytes += utf8Length(code);
        i += chars;
    }
    if (bytes < wantBytes) return null;
    if (bytes > wantBytes) {
        throw new TypeError(`lenpipe: length ${wantBytes} splits a character`);
    }
    return s.slice(from, i);
}

function utf8Length(code: number): number {
    if (code < 0x80) return 1;
    if (code < 0x800) return 2;
    if (code < 0x10000) return 3;
    return 4;
}
