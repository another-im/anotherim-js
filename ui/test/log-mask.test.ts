import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CODE_MARK, maskCodes, maskCodesIn } from '../src/log-mask.js';
import cases from './log-mask-cases.json';

/* A backup code in a text a person may hand on. The same cases run in Rust (log_mask.rs) and Kotlin (LogMaskTest.kt). */

describe('a code in a log', () => {
    it.each(cases.masked)('goes: %s', (_what, text, want) => {
        expect(maskCodes(text!)).toBe(want);
        expect(maskCodes(want!)).toBe(want);
    });

    it.each(cases.kept)('stays: %s', (_what, text) => {
        expect(maskCodes(text!)).toBe(text);
    });

    it('goes whatever its letters are', () => {
        const alphabet = '123456789ABCDEFGHIJKLMNPQRSTUVWXYZ';
        let seed = 7;
        const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        for (let i = 0; i < 2000; i++) {
            const groups = Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => alphabet[Math.floor(next() * alphabet.length)]).join(''));
            expect(maskCodes(`(x "backup")\\n${groups.join('-')}\\n`)).toBe(`(x "backup")\\n${CODE_MARK}\\n`);
            expect(maskCodes(`ox restore ${groups.join('')}`)).toBe(`ox restore ${CODE_MARK}`);
        }
    });

    it('goes out of every string of a value', () => {
        expect(maskCodesIn({ a: ['K7QM-2VXH-9TRB-4WNE-L3ZC-8DPY', 3, null], b: { c: true } })).toEqual({ a: [CODE_MARK, 3, null], b: { c: true } });
    });

    it('is read out of a long log in no time', () => {
        const line = "[2026-12-24 04:35:00.123 debug] ::taco::client: <message from='ann@example.org/Phone.a1b2' id='6f1c-2b3a'><body>they said that this will work when done</body></message>\n";
        const text = line.repeat(12_000);
        const t0 = performance.now();
        expect(maskCodes(text)).toBe(text);
        expect(performance.now() - t0).toBeLessThan(5000);
    });

    // The worker's console has the backend's stderr a line at a time, and no build step to import this by.
    it('goes from the worker’s console too', () => {
        const src = readFileSync('../worker/web/tacky-worker.js', 'utf8');
        const code = new RegExp(/^const CODE = \/(.*)\/gi;$/m.exec(src)![1]!, 'gi');
        for (const text of ['x K7QM-2VXH-9TRB-4WNE-L3ZC-8DPY y', 'x K7QM\\u002d2VXH%2D9TRB - 4WNE-\\nL3ZC-8DPY y']) expect(text.replace(code, CODE_MARK)).toBe('x [code] y');
        for (const [what, text] of cases.kept) if (!/with dashes|digits/.test(what!)) expect(text!.replace(code, CODE_MARK)).toBe(text);
        expect(src).toContain("createTacky({ printErr: (line) => console.error(String(line).replace(CODE, '[code]')) })");
    });
});
