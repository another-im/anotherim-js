import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The bundled faces (styles/fonts.css, public/fonts/): PT Sans for the
 * roster and the chat, PT Sans Narrow for the bars (the user, 2026-10-01:
 * "PT Sans Narrow in header bar, and PT Sans in roster/chat?"). A face
 * whose file is missing, or a token that no longer names it first, fails
 * silently -- the system face is drawn and nothing errors -- so both are
 * checked as text here.
 */

const ui = join(import.meta.dirname, '..');
const read = (...p: string[]) => readFileSync(join(ui, ...p), 'utf8');
const themeCss = read('src', 'styles', 'theme.css');
const fontsCss = read('src', 'styles', 'fonts.css');
const fontsDir = join(ui, 'public', 'fonts');

/** The value of `--name:` in theme.css's :root. */
function token(name: string): string {
    const m = new RegExp(`${name}:\\s*([^;]+);`).exec(themeCss);
    return m?.[1]?.trim() ?? '';
}

/** Every @font-face rule as {family, style, weight, url, range}. */
function faces() {
    return [...fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
        family: /font-family:\s*'([^']+)'/.exec(body!)?.[1],
        style: /font-style:\s*(\w+)/.exec(body!)?.[1],
        weight: /font-weight:\s*(\d+)/.exec(body!)?.[1],
        display: /font-display:\s*(\w+)/.exec(body!)?.[1],
        url: /url\('([^']+)'\)/.exec(body!)?.[1],
        range: /unicode-range:\s*([^;]+);/.exec(body!)?.[1],
    }));
}

describe('bundled fonts', () => {
    it('names PT Sans first for the body and PT Sans Narrow first for the bars', () => {
        expect(token('--font').split(',')[0]).toBe('"PT Sans"');
        expect(token('--font-narrow').split(',')[0]).toBe('"PT Sans Narrow"');
        // The roster follows the body face unless it is switched to the narrow one.
        expect(token('--font-roster')).toBe('var(--font)');
    });

    it('has every @font-face url in public/fonts, and every file there in a rule', () => {
        const all = faces();
        expect(all.length).toBe(24);
        for (const f of all) {
            expect(f.url, JSON.stringify(f)).toMatch(/^\/fonts\/[\w-]+\.woff2$/);
            expect(existsSync(join(fontsDir, f.url!.replace('/fonts/', ''))), f.url).toBe(true);
            expect(f.display).toBe('block');
            expect(f.range).toBeTruthy();
        }
        const named = new Set(all.map((f) => f.url!.replace('/fonts/', '')));
        const onDisk = readdirSync(fontsDir).filter((n) => n.endsWith('.woff2'));
        expect(onDisk.sort()).toEqual([...named].sort());
    });

    it('carries regular, italic, bold and bold italic PT Sans and regular and bold PT Sans Narrow, in four subsets each', () => {
        const key = (f: ReturnType<typeof faces>[number]) => `${f.family} ${f.weight} ${f.style}`;
        const counts = new Map<string, number>();
        for (const f of faces()) counts.set(key(f), (counts.get(key(f)) ?? 0) + 1);
        expect(Object.fromEntries(counts)).toEqual({
            'PT Sans 400 normal': 4,
            'PT Sans 400 italic': 4,
            'PT Sans 700 normal': 4,
            'PT Sans 700 italic': 4,
            'PT Sans Narrow 400 normal': 4,
            'PT Sans Narrow 700 normal': 4,
        });
    });

    it('covers every character of the language packs with some subset of the body face', () => {
        const ranges = faces()
            .filter((f) => f.family === 'PT Sans' && f.weight === '400' && f.style === 'normal')
            .flatMap((f) => f.range!.split(',').map((r) => r.trim().replace(/^U\+/, '').split('-')))
            .map(([a, b]) => [parseInt(a!, 16), parseInt(b ?? a!, 16)] as const);
        const i18n = join(ui, 'src', 'i18n');
        const missing = new Set<string>();
        for (const file of readdirSync(i18n).filter((n) => n.endsWith('.json'))) {
            for (const ch of readFileSync(join(i18n, file), 'utf8')) {
                const cp = ch.codePointAt(0)!;
                if (cp < 0x20) continue;
                if (!ranges.some(([a, b]) => cp >= a && cp <= b)) missing.add(`${file}: U+${cp.toString(16)}`);
            }
        }
        expect([...missing]).toEqual([]);
    });

    it('ships the licence, and preloads files the rules name', () => {
        const ofl = readFileSync(join(fontsDir, 'OFL.txt'), 'utf8');
        expect(ofl).toContain('ParaType');
        expect(ofl).toContain('SIL OPEN FONT LICENSE Version 1.1');
        const html = read('index.html');
        const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="font"[^>]*crossorigin/g)].map((m) => m[1]);
        expect(preloads.length).toBe(2);
        const urls = new Set(faces().map((f) => f.url));
        for (const p of preloads) expect(urls.has(p)).toBe(true);
    });
});
