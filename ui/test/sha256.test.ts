import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileSha256, Sha256 } from '../src/protocol/sha256.js';

const want = (b: Uint8Array) => createHash('sha256').update(b).digest('base64');
const made = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 131 + (i >> 8)) & 255);

afterEach(() => vi.unstubAllGlobals());

describe('the hash of a file', () => {
    it('is SHA-256 at every length about a block, whole or in pieces of any size', () => {
        for (let n = 0; n < 200; n++) {
            const b = made(n);
            for (const step of [1, 7, 63, 64, 65, 200]) {
                const sha = new Sha256();
                for (let at = 0; at < n; at += step) sha.update(b.subarray(at, at + step));
                expect(Buffer.from(sha.digest()).toString('base64')).toBe(want(b));
            }
        }
    });

    it('of a big file is read a slice at a time, never whole', async () => {
        const b = made(300_001);
        const file = new Blob([b]);
        const whole = vi.spyOn(file, 'arrayBuffer');
        expect(await fileSha256(file, undefined, 1000, 4096)).toBe(want(b));
        expect(whole).not.toHaveBeenCalled();
    });

    it('is had without WebCrypto too, and stops when told', async () => {
        const b = made(5000);
        expect(await fileSha256(new Blob([b]))).toBe(want(b));
        vi.stubGlobal('crypto', {});
        expect(await fileSha256(new Blob([b]))).toBe(want(b));
        const stop = new AbortController();
        stop.abort();
        await expect(fileSha256(new Blob([b]), stop.signal, 10)).rejects.toThrow('cancelled');
    });
});
