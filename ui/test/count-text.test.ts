import { describe, expect, it } from 'vitest';
import { countText } from '../src/views/badge.js';

// Issue #237: exact to 999, then Telegram's 1K/1.2K/10K/1M, cut not rounded,
// the locale's decimal mark and a K/M suffix in every app language.
const BOUNDS: ReadonlyArray<readonly [number, string]> = [
    [0, '0'],
    [1, '1'],
    [999, '999'],
    [1000, '1K'],
    [1049, '1K'],
    [1050, '1K'],
    [1099, '1K'],
    [1100, '1{d}1K'],
    [1234, '1{d}2K'],
    [9999, '9{d}9K'],
    [10000, '10K'],
    [10999, '10K'],
    [999999, '999K'],
    [1000000, '1M'],
    [1250000, '1{d}2M'],
    [9999999, '9{d}9M'],
    [12345678, '12M'],
];

const MARKS: Readonly<Record<string, string>> = { en: '.', ru: ',', uk: ',', et: ',', es: ',' };

describe('countText', () => {
    for (const [locale, mark] of Object.entries(MARKS)) {
        it(`says the boundaries in ${locale}`, () => {
            for (const [n, want] of BOUNDS) expect(countText(n, locale), `${n}`).toBe(want.replace('{d}', mark));
        });
    }

    it('takes a regional tag', () => {
        expect(countText(1234, 'en-GB')).toBe('1.2K');
        expect(countText(1234, 'et-EE')).toBe('1,2K');
    });

    it('never says a negative or a fraction', () => {
        expect(countText(-3, 'en')).toBe('0');
        expect(countText(2.7, 'en')).toBe('2');
        expect(countText(Number.NaN, 'en')).toBe('0');
    });

    it('fits four characters at most below ten million', () => {
        for (const n of [1000, 1234, 9999, 10000, 99999, 999999, 1000000, 1250000, 9999999]) {
            expect(countText(n, 'en').length, `${n}`).toBeLessThanOrEqual(4);
        }
    });
});
