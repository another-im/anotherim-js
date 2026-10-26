// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepNoticeContext, noticeContext } from '../src/state/notice-context.js';
import { seededStore, chatRow } from './seeded-store.js';

/*
 * A page whose storage refuses (a private window, a sandboxed frame): the
 * theme, the scale and the accent are the defaults and a pick holds for the
 * page's life, and the notices' context is simply not kept.
 */

/** Make `name` (localStorage, sessionStorage) throw when touched, until undone. */
function block(name: 'localStorage' | 'sessionStorage'): () => void {
    const had = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
            throw new DOMException('The operation is insecure.', 'SecurityError');
        },
    });
    return () => {
        if (had) Object.defineProperty(globalThis, name, had);
    };
}

/** A fresh copy of the theme, scale and accent modules, over the storage as it is now. */
async function fresh() {
    vi.resetModules();
    return {
        theme: await import('../src/state/theme.js'),
        scale: await import('../src/state/scale.js'),
        accent: await import('../src/state/accent.js'),
    };
}

let undo: (() => void) | null = null;
afterEach(() => {
    undo?.();
    undo = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('a storage that refuses', () => {
    it('leaves the theme, the scale and the accent at their defaults, and a pick in force for the page', async () => {
        undo = block('localStorage');
        const { theme, scale, accent } = await fresh();
        expect([theme.followsSystem(), theme.currentTheme()]).toEqual([true, theme.systemTheme()]);
        expect(scale.currentScale()).toBe(100);
        expect(accent.accentPick()).toBe('theme');

        theme.chooseTheme('day');
        expect(theme.currentTheme()).toBe('day');
        expect(document.documentElement.dataset.theme).toBe('day');
        scale.chooseScale(125);
        expect(scale.currentScale()).toBe(125);
        accent.chooseAccent('theme');
        expect(accent.accentPick()).toBe('theme');
        // Forgotten: the system's, as with nothing ever kept.
        theme.forgetTheme();
        expect(theme.currentTheme()).toBe(theme.systemTheme());
    });

    it('keeps no notice context, and reads none, without a session storage', async () => {
        const { store } = await seededStore({ 'ann@another.im': [chatRow({ jid: 'pavel@another.im', name: 'Pavel' })] });
        const refusing = {
            setItem: () => {
                throw new DOMException('quota', 'QuotaExceededError');
            },
        };
        expect(() => keepNoticeContext(store, refusing)).not.toThrow();
        undo = block('sessionStorage');
        expect(noticeContext()).toEqual({});
        // Nothing to keep it in: nothing done.
        expect(() => keepNoticeContext(store)).not.toThrow();
    });
});
