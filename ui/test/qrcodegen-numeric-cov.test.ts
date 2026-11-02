import { describe, expect, it } from 'vitest';
import { Ecc, QrCode } from '../src/vendor/qrcodegen.js';

/*
 * Digits alone are packed in numeric mode (vendor/qrcodegen.ts makeNumeric),
 * three to ten bits: a 41-digit number fits the smallest code at low error
 * correction, where 41 bytes of text need a version 3 code.
 */

describe('qrcodegen numeric mode', () => {
    it('fits 41 digits into version 1, and moves up a version at 42', () => {
        const digits = '01234567890123456789012345678901234567890';
        expect(QrCode.encodeText(digits, Ecc.LOW).size).toBe(21);
        expect(QrCode.encodeText(`${digits}1`, Ecc.LOW).size).toBe(25);
        // The same length as text that is not all digits needs a far larger code.
        expect(QrCode.encodeText(`${digits.slice(1)}x`, Ecc.LOW).size).toBeGreaterThan(25);
    });

    it('packs a trailing group of one or two digits', () => {
        // 1 + 2 digits left over: still version 1, and the codes differ.
        const a = QrCode.encodeText('1234', Ecc.MEDIUM);
        const b = QrCode.encodeText('12345', Ecc.MEDIUM);
        expect(a.size).toBe(21);
        expect(b.size).toBe(21);
        let differ = false;
        for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) differ ||= a.getModule(x, y) !== b.getModule(x, y);
        expect(differ).toBe(true);
    });
});
