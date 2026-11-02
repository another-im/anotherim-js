// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LANGUAGE_KEY, chooseLanguage, setLanguage, storedLanguage, tn } from '../src/i18n/index.js';

/*
 * The language runtime's edges (i18n/index.ts): a browser whose storage is
 * blocked follows the system and keeps no pick, without failing; a plural
 * a translator wrote as one string is used for every count.
 */

vi.mock('../src/i18n/uk.json', () => ({
    default: {
        '{n} file': 'файли: {n}',
        '{n} photo': { one: '{n} фото', other: '' },
    },
}));

afterEach(async () => {
    vi.unstubAllGlobals();
    await setLanguage('en');
    localStorage.removeItem(LANGUAGE_KEY);
});

describe('the language runtime’s edges', () => {
    it('follows the system when storage is blocked, and a pick is simply not kept', () => {
        localStorage.setItem(LANGUAGE_KEY, 'ru');
        const blocked = () => {
            throw new DOMException('blocked', 'SecurityError');
        };
        const real = localStorage;
        vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
        expect(storedLanguage()).toBeNull();
        expect(() => chooseLanguage('et')).not.toThrow();
        expect(() => chooseLanguage(null)).not.toThrow();
        vi.stubGlobal('localStorage', real);
        expect(storedLanguage()).toBe('ru');
        vi.unstubAllGlobals();
    });

    it('uses a plural written as one string for every count, and the English for a form left empty', async () => {
        await setLanguage('uk');
        expect(tn('{n} file', '{n} files', 1)).toBe('файли: 1');
        expect(tn('{n} file', '{n} files', 5)).toBe('файли: 5');
        expect(tn('{n} photo', '{n} photos', 1)).toBe('1 фото');
        // Ukrainian "few" has no form and "other" is empty: the English plural.
        expect(tn('{n} photo', '{n} photos', 3)).toBe('3 photos');
    });
});
