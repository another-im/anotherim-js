import { describe, expect, it } from 'vitest';
import { FrameReader, encodeFrame } from '../src/protocol/lenpipe.js';

describe('lenpipe framing', () => {
    it('counts bytes, not characters', () => {
        // "ä" is two UTF-8 bytes; a length of 3 would cut the frame short.
        expect(encodeFrame('"ä"')).toBe('4\n"ä"');
        expect(encodeFrame('"\u{1f986}"')).toBe('6\n"\u{1f986}"');
    });

    it('reads one frame', () => {
        expect(new FrameReader().push(encodeFrame('["a"]'))).toEqual(['["a"]']);
    });

    it('reads several frames from one chunk', () => {
        const reader = new FrameReader();
        expect(reader.push(encodeFrame('1') + encodeFrame('22') + encodeFrame('333'))).toEqual(['1', '22', '333']);
        expect(reader.empty).toBe(true);
    });

    it('waits for the rest of a split frame', () => {
        const reader = new FrameReader();
        const frame = encodeFrame('["hello"]');
        expect(reader.push(frame.slice(0, 4))).toEqual([]);
        expect(reader.push(frame.slice(4))).toEqual(['["hello"]']);
    });

    it('waits when the length header itself is split', () => {
        const reader = new FrameReader();
        const frame = encodeFrame('["hello!!!"]'); // 12 bytes, so a two-digit header
        expect(frame.startsWith('12\n')).toBe(true);
        expect(reader.push(frame.slice(0, 1))).toEqual([]);
        expect(reader.push(frame.slice(1))).toEqual(['["hello!!!"]']);
    });

    it('handles a multi-byte character straddling the split', () => {
        const reader = new FrameReader();
        const frame = encodeFrame('"äö"');
        expect(reader.push(frame.slice(0, 3))).toEqual([]);
        expect(reader.push(frame.slice(3))).toEqual(['"äö"']);
    });

    it('refuses a bad length header', () => {
        expect(() => new FrameReader().push('abc\n{}')).toThrow(TypeError);
    });

    it('refuses a length that splits a character', () => {
        // 3 bytes into `"ä"` would end inside the two-byte ä.
        expect(() => new FrameReader().push('2\n"ä"')).toThrow(/splits a character/);
    });
});
