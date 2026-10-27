// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ACCENT_PRESETS,
    GREY_SATURATION,
    ON_DARK,
    ON_LIGHT,
    TEXT_CONTRAST,
    UI_CONTRAST,
    accentFromPixels,
    accentTokens,
    contrast,
    readableAccent,
    toHsl,
} from '../src/state/accent.js';
import { THEMES, type Theme } from '../src/state/theme.js';
import { WAIT } from './timing.js';

/**
 * The two themes and the accent (the user, 2026-10-12): the theme state
 * (Night by default, the system followed, an old palette's pick migrated),
 * the accent's readability rule, the tokens it writes for each theme, and
 * Auto from the wallpaper's picture through fast-average-color.
 */

const GROUNDS: Record<Theme, string[]> = { night: ['#121212', '#1b1b1b'], day: ['#ffffff', '#f6f6f6'] };

/** A fresh copy of the state modules, over whatever localStorage holds now. */
async function fresh() {
    vi.resetModules();
    const theme = await import('../src/state/theme.js');
    const accent = await import('../src/state/accent.js');
    const wallpaper = await import('../src/state/wallpaper.js');
    return { theme, accent, wallpaper };
}

/** `matchMedia` saying the system is dark or light. */
function systemDark(dark: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: q.includes(dark ? 'dark' : 'light'),
        media: q,
        addEventListener: () => {},
        addListener: () => {},
    }));
}

/** `n` pixels of one colour, RGBA. */
function pixels(rgb: [number, number, number], n = 64): Uint8ClampedArray {
    const a = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < a.length; i += 4) a.set([...rgb, 255], i);
    return a;
}

beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    delete document.documentElement.dataset.theme;
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('the theme', () => {
    it('follows the system on a fresh install', async () => {
        systemDark(true);
        let { theme } = await fresh();
        theme.applyTheme();
        expect(theme.followsSystem()).toBe(true);
        expect(theme.currentTheme()).toBe('night');
        expect(document.documentElement.dataset.theme).toBe('night');
        systemDark(false);
        ({ theme } = await fresh());
        expect(theme.followsSystem()).toBe(true);
        expect(theme.currentTheme()).toBe('day');
    });

    it('follows the system: Day when it is light, Night when it is dark', async () => {
        localStorage.setItem('anotherim.theme', 'system');
        systemDark(false);
        let { theme } = await fresh();
        expect(theme.followsSystem()).toBe(true);
        expect(theme.currentTheme()).toBe('day');
        systemDark(true);
        ({ theme } = await fresh());
        expect(theme.currentTheme()).toBe('night');
    });

    it('migrates a stored pick of an old palette: a light one to Day, a dark one to Night', async () => {
        for (const [old, now] of [
            ['ocean', 'day'],
            ['wechat', 'day'],
            ['day', 'day'],
            ['plum', 'night'],
            ['twilight', 'night'],
            ['midnight', 'night'],
        ] as const) {
            localStorage.setItem('anotherim.theme', old);
            const { theme } = await fresh();
            theme.applyTheme();
            // A theme stored by hand is following off with that theme: Night mode on or off.
            expect(theme.followsSystem(), old).toBe(false);
            expect(theme.currentTheme(), old).toBe(now);
            expect(document.documentElement.dataset.theme, old).toBe(now);
        }
        // Something unknown is no pick at all: the system followed.
        localStorage.setItem('anotherim.theme', 'sepia');
        systemDark(false);
        const { theme } = await fresh();
        expect(theme.followsSystem()).toBe(true);
        expect(theme.currentTheme()).toBe('day');
    });

    it('keeps a pick by hand, which ends following the system', async () => {
        localStorage.setItem('anotherim.theme', 'system');
        const { theme } = await fresh();
        theme.chooseTheme('day');
        expect(theme.followsSystem()).toBe(false);
        expect(localStorage.getItem('anotherim.theme')).toBe('day');
        theme.forgetTheme();
        expect(localStorage.getItem('anotherim.theme')).toBeNull();
        expect(theme.followsSystem()).toBe(true);
    });
});

describe('the accent readability rule', () => {
    const samples = [
        ...Object.values(ACCENT_PRESETS),
        '#ffff00', // a yellow too light for white words
        '#000080', // a navy too dark to stand off Night's ground
        '#7fffd4',
        '#ff69b4',
        '#3b82c4',
        '#5b8def',
        '#808080',
        '#fafafa',
        '#050505',
    ];

    for (const theme of THEMES) {
        it(`meets 4.5:1 for the words and 3:1 against the ground in ${theme}`, () => {
            for (const hex of samples) {
                const { accent, onAccent } = readableAccent(hex, theme);
                expect([ON_LIGHT, ON_DARK], hex).toContain(onAccent);
                expect(contrast(accent, onAccent), `${hex} -> ${accent}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
                for (const g of GROUNDS[theme]) {
                    expect(contrast(accent, g), `${hex} -> ${accent} on ${g}`).toBeGreaterThanOrEqual(UI_CONTRAST);
                }
            }
        });
    }

    it('leaves a colour that already passes with white words as it is', () => {
        // Day's own blue: white on it at 4.9:1, and 4.9:1 off white.
        expect(readableAccent('#2c6bed', 'day')).toEqual({ accent: '#2c6bed', onAccent: ON_LIGHT });
    });

    it('keeps the hue, moving only the lightness', () => {
        const [h0] = toHsl('#ffff00');
        const { accent } = readableAccent('#ffff00', 'day');
        expect(accent).not.toBe('#ffff00');
        expect(Math.abs(toHsl(accent)[0] - h0)).toBeLessThan(3);
    });

    it('gives a light accent dark words rather than a muddy shade, and a mid one white words', () => {
        expect(readableAccent('#ffff00', 'night').onAccent).toBe(ON_DARK);
        expect(readableAccent('#e0a325', 'night').onAccent).toBe(ON_DARK);
        expect(readableAccent('#8e4ec6', 'day').onAccent).toBe(ON_LIGHT);
    });
});

describe('the tokens an accent writes', () => {
    it('in Night: the accent fills our bubble, on both sides alike', () => {
        const t = accentTokens('night', ACCENT_PRESETS.green);
        const { accent, onAccent } = readableAccent(ACCENT_PRESETS.green, 'night');
        expect(t['--accent']).toBe(accent);
        expect(t['--text-on-accent']).toBe(onAccent);
        expect(t['--bubble-out']).toBe(accent);
        expect(t['--bubble-out-text']).toBe(onAccent);
        for (const k of ['--accent', '--accent2', '--accent-deep', '--text-on-accent', '--bubble-out', '--receipt']) {
            expect(t[k.replace('--', '--chat-')], k).toBe(t[k]);
        }
        // Night's grounds are its own, whatever the accent.
        expect(t['--wallpaper-fill']).toBeUndefined();
        expect(t['--background']).toBeUndefined();
    });

    it('in Night: a dark colour fills buttons as it is and is written a shade lighter, 4.5:1 as a link on the incoming bubble', () => {
        for (const hex of ['#000080', '#808000']) {
            const t = accentTokens('night', hex);
            const { accent } = readableAccent(hex, 'night');
            expect(t['--accent-fill'], hex).toBe(accent);
            expect(t['--bubble-out'], hex).toBe(accent);
            expect(t['--accent'], hex).not.toBe(accent);
            expect(contrast(t['--accent']!, '#2c2c2c'), hex).toBeGreaterThanOrEqual(TEXT_CONTRAST);
            expect(Math.abs(toHsl(t['--accent']!)[0] - toHsl(accent)[0]), hex).toBeLessThan(2);
        }
        // A preset already reads there: one colour for both.
        const t = accentTokens('night', ACCENT_PRESETS.blue);
        expect(t['--accent']).toBe(t['--accent-fill']);
    });

    it("in Day: day's way on the window, ocean's light tint with dark words on the chat side", () => {
        const t = accentTokens('day', ACCENT_PRESETS.purple);
        const accent = t['--accent'] as string;
        // The window: a filled bubble.
        expect(t['--bubble-out']).toBe(accent);
        // The chat side: the same accent, a pale tint for our bubble, its words left to ocean.
        expect(t['--chat-accent']).toBe(accent);
        expect(t['--chat-bubble-out']).not.toBe(accent);
        expect(contrast(t['--chat-bubble-out'] as string, '#ffffff')).toBeLessThan(1.6);
        expect(t['--chat-bubble-out-text']).toBeUndefined();
        expect(contrast(t['--chat-bubble-out'] as string, '#29323d')).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        // The read ticks stand 3:1 off the tint, with no edge.
        expect(contrast(t['--chat-receipt'] as string, t['--chat-bubble-out'] as string)).toBeGreaterThanOrEqual(UI_CONTRAST);
        expect(t['--chat-receipt-edge']).toBe('transparent');
        expect(t['--chat-wallpaper-fill']).toBe(t['--wallpaper-fill']);
        expect(t['--chat-wallpaper-ink']).toBe(accent);
    });
});

describe('the accent in force', () => {
    it('writes a preset on <html> and removes it again for the theme default', async () => {
        const { theme, accent } = await fresh();
        theme.chooseTheme('night');
        accent.startAccent();
        const html = document.documentElement;
        expect(html.style.getPropertyValue('--accent')).toBe('');
        accent.chooseAccent('pink');
        expect(localStorage.getItem('anotherim.accent')).toBe('pink');
        expect(html.style.getPropertyValue('--accent')).toBe(readableAccent(ACCENT_PRESETS.pink, 'night').accent);
        // A theme change writes the accent again for the new theme.
        theme.chooseTheme('day');
        expect(html.style.getPropertyValue('--accent')).toBe(readableAccent(ACCENT_PRESETS.pink, 'day').accent);
        expect(html.style.getPropertyValue('--chat-bubble-out')).not.toBe('');
        accent.chooseAccent('theme');
        expect(localStorage.getItem('anotherim.accent')).toBeNull();
        expect(html.style.getPropertyValue('--accent')).toBe('');
        expect(html.style.getPropertyValue('--chat-bubble-out')).toBe('');
    });

    it('reads the pick back after a restart, and ignores one it does not know', async () => {
        localStorage.setItem('anotherim.accent', 'teal');
        let { accent } = await fresh();
        expect(accent.accentPick()).toBe('teal');
        localStorage.setItem('anotherim.accent', 'chartreuse');
        ({ accent } = await fresh());
        expect(accent.accentPick()).toBe('theme');
    });
});

describe('Auto, from the chat background', () => {
    it("takes the picture's dominant colour through fast-average-color", async () => {
        // Mostly orange with a little blue: the dominant colour is the orange.
        const a = new Uint8ClampedArray([...pixels([230, 110, 40], 48), ...pixels([30, 60, 200], 16)]);
        const hex = (await accentFromPixels(a)) as string;
        expect(hex).toMatch(/^#[0-9a-f]{6}$/);
        const [h] = toHsl(hex);
        expect(h).toBeGreaterThan(10);
        expect(h).toBeLessThan(40);
    });

    it('gives nothing for a grey picture, which leaves the theme default', async () => {
        expect(await accentFromPixels(pixels([120, 122, 121]))).toBeNull();
        expect(toHsl('#7a7c7b')[1]).toBeLessThan(GREY_SATURATION);
    });

    it('falls back to the theme default with no picture', async () => {
        localStorage.setItem('anotherim.accent', 'auto');
        const { theme, accent } = await fresh();
        theme.applyTheme();
        accent.startAccent();
        expect(accent.accentPick()).toBe('auto');
        expect(accent.autoAccent()).toBeNull();
        expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
    });

    it('reads the wallpaper picture, puts its colour in force, keeps it for the next start, and lets go with the picture', async () => {
        localStorage.setItem('anotherim.accent', 'auto');
        const { theme, accent, wallpaper } = await fresh();
        const sampler = vi.fn(async () => pixels([20, 150, 90]));
        accent.setPixelSampler(sampler);
        theme.applyTheme();
        accent.startAccent();
        await wallpaper.chooseWallpaperImage(new Blob(['x']), async () => 'data:image/jpeg;base64,GREENGREEN');
        const html = document.documentElement;
        await vi.waitFor(() => expect(html.style.getPropertyValue('--accent')).not.toBe(''), WAIT);
        const auto = accent.autoAccent() as string;
        expect(toHsl(auto)[0]).toBeGreaterThan(120);
        expect(toHsl(auto)[0]).toBeLessThan(170);
        expect(html.style.getPropertyValue('--accent')).toBe(readableAccent(auto, 'night').accent);
        expect(sampler).toHaveBeenCalledTimes(1);
        const kept = localStorage.getItem('anotherim.accent.auto') as string;
        expect(kept.endsWith(` ${auto}`)).toBe(true);

        // The next start has the colour at once, without reading the picture again.
        const again = await fresh();
        const sampler2 = vi.fn(async () => pixels([0, 0, 0]));
        again.accent.setPixelSampler(sampler2);
        html.removeAttribute('style');
        again.theme.applyTheme();
        again.accent.startAccent();
        expect(html.style.getPropertyValue('--accent')).toBe(readableAccent(auto, 'night').accent);
        expect(sampler2).not.toHaveBeenCalled();

        // The picture forgotten: the theme default again.
        again.wallpaper.clearWallpaperImage();
        expect(html.style.getPropertyValue('--accent')).toBe('');
    });

    it('keeps the theme default when the picture cannot be read', async () => {
        localStorage.setItem('anotherim.accent', 'auto');
        const { theme, accent, wallpaper } = await fresh();
        accent.setPixelSampler(async () => {
            throw new Error('no canvas');
        });
        theme.applyTheme();
        accent.startAccent();
        await wallpaper.chooseWallpaperImage(new Blob(['x']), async () => 'data:image/jpeg;base64,BROKEN');
        await vi.waitFor(() => expect(localStorage.getItem('anotherim.accent.auto')).not.toBeNull(), WAIT);
        expect(accent.autoAccent()).toBeNull();
        expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
    });
});
