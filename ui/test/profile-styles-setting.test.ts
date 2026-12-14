// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { CHAT_AVATARS, PROFILE_STYLES, migrateProfileStyles, showsDecorOf, showsProfileStyles } from '../src/state/preferences.js';
import type { Store } from '../src/state/store.js';

/*
 * "Show profile styles" (`profile_styles`, on by default), which took the
 * place of "Avatars beside messages" (`chat_avatars`): off, nobody's
 * decorative profile but our own; a store that had the pictures off
 * migrates to it off, once.
 */

function settings(values: Record<string, string>) {
    const v = new Map(Object.entries(values));
    const set: Array<[string, string]> = [];
    return {
        set,
        s: {
            get: (k: string, d = '') => (v.get(k) || d),
            set: (k: string, x: string) => {
                v.set(k, x);
                set.push([k, x]);
            },
        },
    };
}

describe('profile_styles', () => {
    it('is on unless written 0, and off shows our own alone', () => {
        expect(showsProfileStyles(settings({}).s)).toBe(true);
        expect(showsProfileStyles(settings({ [PROFILE_STYLES]: '1' }).s)).toBe(true);
        const off = settings({ [PROFILE_STYLES]: '0' }).s;
        expect(showsProfileStyles(off)).toBe(false);
        expect(showsDecorOf(off, 'ann@another.im', 'mira@example.org')).toBe(false);
        expect(showsDecorOf(off, 'ann@another.im', 'room@conference.another.im/ann')).toBe(false);
        expect(showsDecorOf(off, 'ann@another.im', 'Ann@another.im/phone')).toBe(true);
        expect(showsDecorOf(null, 'ann@another.im', 'mira@example.org')).toBe(true);
    });

    it('takes the retired avatars switch: off becomes profile styles off, once', () => {
        const had = settings({ [CHAT_AVATARS]: '0' });
        migrateProfileStyles({ settings: had.s } as unknown as Store);
        expect(had.set).toEqual([
            [PROFILE_STYLES, '0'],
            [CHAT_AVATARS, ''],
        ]);
        migrateProfileStyles({ settings: had.s } as unknown as Store);
        expect(had.set).toHaveLength(2);
        // Avatars on (or never written): nothing moves.
        const on = settings({ [CHAT_AVATARS]: '1' });
        migrateProfileStyles({ settings: on.s } as unknown as Store);
        expect(on.set).toEqual([]);
        // A profile_styles already chosen is kept, the old key still emptied.
        const chosen = settings({ [CHAT_AVATARS]: '0', [PROFILE_STYLES]: '1' });
        migrateProfileStyles({ settings: chosen.s } as unknown as Store);
        expect(chosen.set).toEqual([[CHAT_AVATARS, '']]);
    });
});
