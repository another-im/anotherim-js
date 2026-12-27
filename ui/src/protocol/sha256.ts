/**
 * The SHA-256 of a file, base64, as XEP-0300 writes a hash and `message
 * send_file` takes it.
 *
 * WebCrypto has no digest that is fed piece by piece: a file has to lie in
 * memory whole, and the engine copies it once more. So a big one is read a
 * slice at a time and hashed here instead, and so is any on a page that has
 * no WebCrypto (one not served securely).
 */
export const WHOLE_MAX = 8 * 1024 * 1024;
const SLICE = 4 * 1024 * 1024;

export async function fileSha256(file: Blob, signal?: AbortSignal, whole = WHOLE_MAX, slice = SLICE): Promise<string> {
    if (file.size <= whole && globalThis.crypto?.subtle) return base64(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())));
    const sha = new Sha256();
    for (let at = 0; at < file.size; at += slice) {
        const part = new Uint8Array(await file.slice(at, at + slice).arrayBuffer());
        if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
        sha.update(part);
    }
    return base64(sha.digest());
}

function base64(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes));
}

// FIPS 180-4, 4.2.2: the first 32 bits of the cube roots' fractions of the first 64 primes; 5.3.3: the square roots' of the first 8.
const PRIMES: number[] = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((p) => n % p)) PRIMES.push(n);
const frac = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0;
const K = Int32Array.from(PRIMES, (p) => frac(Math.cbrt(p)));

export class Sha256 {
    #h = Int32Array.from(PRIMES.slice(0, 8), (p) => frac(Math.sqrt(p)));
    #w = new Int32Array(64);
    /** What did not fill a block yet. */
    #rest = new Uint8Array(64);
    #held = 0;
    #length = 0;

    update(bytes: Uint8Array): void {
        this.#length += bytes.length;
        let at = 0;
        if (this.#held) {
            at = Math.min(64 - this.#held, bytes.length);
            this.#rest.set(bytes.subarray(0, at), this.#held);
            this.#held += at;
            if (this.#held < 64) return;
            this.#block(this.#rest, 0);
            this.#held = 0;
        }
        for (; at + 64 <= bytes.length; at += 64) this.#block(bytes, at);
        this.#rest.set(bytes.subarray(at));
        this.#held = bytes.length - at;
    }

    /** The digest; the object is spent. */
    digest(): Uint8Array {
        const bits = this.#length * 8;
        const end = new Uint8Array(this.#held < 56 ? 64 - this.#held : 128 - this.#held);
        end[0] = 0x80;
        const view = new DataView(end.buffer);
        view.setUint32(end.length - 8, Math.floor(bits / 2 ** 32));
        view.setUint32(end.length - 4, bits >>> 0);
        this.update(end);
        const out = new DataView(new ArrayBuffer(32));
        this.#h.forEach((x, i) => out.setInt32(i * 4, x));
        return new Uint8Array(out.buffer);
    }

    #block(b: Uint8Array, at: number): void {
        const w = this.#w;
        const s = this.#h;
        for (let i = 0; i < 16; i++, at += 4) w[i] = (b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!;
        for (let i = 16; i < 64; i++) {
            const x = w[i - 15]!;
            const y = w[i - 2]!;
            w[i] = (w[i - 16]! + w[i - 7]! + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
        }
        let [a, c, d, e, f, g, h, k] = s as unknown as [number, number, number, number, number, number, number, number];
        for (let i = 0; i < 64; i++) {
            const t1 = (k + (((f >>> 6) | (f << 26)) ^ ((f >>> 11) | (f << 21)) ^ ((f >>> 25) | (f << 7))) + ((f & g) ^ (~f & h)) + K[i]! + w[i]!) | 0;
            const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & c) ^ (a & d) ^ (c & d))) | 0;
            k = h;
            h = g;
            g = f;
            f = (e + t1) | 0;
            e = d;
            d = c;
            c = a;
            a = (t1 + t2) | 0;
        }
        for (const [i, x] of [a, c, d, e, f, g, h, k].entries()) s[i] = (s[i]! + x) | 0;
    }
}
