import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The palette is the one thing here with no runtime error when it is wrong: a
 * `var(--typo)` resolves to nothing and the element is drawn transparent, or
 * black on black, and no test that reads the DOM notices. So the tokens are
 * checked as text.
 *
 * Two themes (the user, 2026-10-12): Night, which was `twilight`, and Day,
 * which is the old `day` on the window's side and `ocean` on the chat
 * side. Each has to declare all twenty-five tokens, because every view
 * reads all twenty-five; Day declares a chat-side twin of each as well.
 */

const root = join(import.meta.dirname, '..', 'src');
const themeCss = readFileSync(join(root, 'styles', 'theme.css'), 'utf8');

/** Every `--token: value` declared inside the `[data-theme=...]` blocks, a theme's blocks together. */
function themeValues(): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    const re = /\[data-theme='([^']+)'\]\s*\{([^}]*)\}/g;
    for (const [, name, block] of themeCss.matchAll(re)) {
        const values = out.get(name as string) ?? new Map<string, string>();
        for (const m of (block ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) values.set(m[1] as string, (m[2] as string).trim());
        out.set(name as string, values);
    }
    return out;
}

/** The token names each theme declares, its chat-side twins apart. */
function palettes(): Map<string, Set<string>> {
    return new Map([...themeValues()].map(([name, v]) => [name, new Set([...v.keys()].filter((k) => !k.startsWith('--chat-')))]));
}

/** The values of the ten palettes before 2026-10-12, which Day is made of. */
const OLD_DAY = { '--background': '#ffffff', '--surface': '#ffffff', '--hairline': '#e2e2e2', '--bubble-in': '#e9e9e9', '--bubble-out': '#2c6bed', '--accent': '#2c6bed' };
/** Ocean, as styles/theme.css had it at 133080f^: Day's chat side is it token for token (the user, 2026-10-12), but for the ground and the wallpaper, Day's very light ones (DAY_GROUND). */
const OLD_OCEAN = {
    '--surface': '#ffffff',
    '--hairline': '#d7e0ec',
    '--bubble-in': '#ffffff',
    '--bubble-out': '#d7e6fb',
    '--bubble-out-text': '#29323d',
    // Ocean's slate #93a1b3 and red #d9534f, darkened to AA in 0.7.9 (T1, T3).
    '--bubble-out-dim': '#56636f',
    '--receipt': '#2c6aa6',
    '--receipt-edge': 'transparent',
    '--text-primary': '#29323d',
    '--text-dim': '#5f6d7e',
    // Ocean's #3b82c4, darkened to AA in 0.7.9: white on it and it on white 4.5:1.
    '--accent': '#387ab9',
    '--accent2': '#6aa6dd',
    '--accent-deep': '#2c6aa6',
    // Ocean's #2fae8f, darkened in lightness alone to 4.8:1 off white (the owner, 2026-12-12: "online a bit more contrast").
    '--positive': '#238069',
    '--quote': '#2c8a66',
    '--negative': '#c73a36',
    '--warning': '#dda01f',
    '--text-on-accent': '#ffffff',
    '--text-on-negative': '#ffffff',
    '--selection': '#a9cdf2',
    '--menu-hover': '#e8f0f9',
};
/** Day's own ground and wallpaper, and the lighter message field, under the chat side's ocean bubbles. */
const DAY_GROUND = { '--background': '#ffffff', '--background2': '#f6f6f6', '--field': '#f4f7fb', '--wallpaper-fill': '#e8eefb', '--wallpaper-ink': '#2c6bed' };
/** Twilight's (its accent #5b8def a shade lighter in 0.7.9, to 4.5:1 as a link on the incoming bubble, buttons filled with --accent-fill), but for the incoming bubble and the message field a step darker (the user, 2026-10-12: "inputbar and inbound bubble should be A BIT darker"). */
const OLD_TWILIGHT = { '--background': '#121212', '--bubble-in': '#2c2c2c', '--field': '#272727', '--bubble-out': '#2c6bed', '--accent': '#6091ef', '--wallpaper-fill': '#1f1f1f' }; // the wallpaper's ground the kit's #1f1f1f since 2026-12-14 (design dialogs-1214 v3)

/**
 * Every `--token:` declared anywhere -- the stylesheets, and the components
 * themselves, which legitimately set a few of their own (`--size` on an
 * avatar, `--tint` on a nickname). A token declared nowhere is the typo this
 * test is for.
 */
function declared(): Set<string> {
    const all = new Set<string>();
    for (const dir of ['styles', 'views']) {
        for (const file of files(join(root, dir))) {
            const text = readFileSync(file, 'utf8');
            for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) all.add(m[1] as string);
        }
    }
    return all;
}

/** Every file under a directory, sheets/ and the like included. */
function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
    );
}

/**
 * Every `var(--token)` a component asks for without a fallback. One with a
 * fallback (`var(--sheet-width, 480px)`) is a knob a caller may set, not a
 * token anyone has to declare.
 */
function used(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const file of files(join(root, 'views'))) {
        if (!file.endsWith('.ts')) continue;
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(/var\((--[\w-]+)\s*\)/g)) {
            const token = m[1] as string;
            out.set(token, [...(out.get(token) ?? []), file.slice(root.length + 1)]);
        }
    }
    return out;
}

describe('theme', () => {
    it('carries two themes, Night and Day', () => {
        expect([...palettes().keys()]).toEqual(['night', 'day']);
    });

    it('gives both themes the same thirty-six tokens, and Day a chat-side twin of each', () => {
        const all = palettes();
        const reference = [...(all.get('night') as Set<string>)].sort();
        expect(reference).toHaveLength(36);
        expect(reference).toContain('--accent-strong');
        expect(reference).toContain('--nick-l');
        expect(reference).toContain('--nick-c');
        expect(reference).toContain('--fingerprint-l');
        expect(reference).toContain('--text-on-negative');
        expect(reference).toContain('--accent-fill');
        expect(reference).toContain('--text-selection');
        expect(reference).toContain('--text-selection-text');
        expect(reference).toContain('--bubble-danger');
        expect(reference).toContain('--bubble-danger-text');
        expect(reference).toContain('--bubble-out-text');
        expect(reference).toContain('--receipt-edge');
        expect(reference).toContain('--wallpaper-fill');
        expect(reference).toContain('--wallpaper-ink');
        for (const [name, tokens] of all) {
            expect([...tokens].sort(), `theme ${name}`).toEqual(reference);
        }
        const day = themeValues().get('day') as Map<string, string>;
        const twins = [...day.keys()].filter((k) => k.startsWith('--chat-')).map((k) => k.replace('--chat-', '--')).sort();
        expect(twins).toEqual(reference);
    });

    it('defaults every chat-side twin to its own token, so Night is one palette on both sides', () => {
        const at = themeCss.indexOf(':where(:root),');
        expect(at).toBeGreaterThanOrEqual(0);
        const block = themeCss.slice(at, themeCss.indexOf('}', at));
        const names = [...(palettes().get('night') as Set<string>)];
        for (const n of names) expect(block, n).toContain(`--chat-${n.slice(2)}: var(${n});`);
        // Before the themes, so a theme's own declaration wins (and :where weighs nothing).
        expect(at).toBeLessThan(themeCss.indexOf("[data-theme='night']"));
    });

    it('keeps Night as the twilight palette was, the window and the chat alike', () => {
        const night = themeValues().get('night') as Map<string, string>;
        for (const [k, v] of Object.entries(OLD_TWILIGHT)) expect(night.get(k), k).toBe(v);
        expect([...night.keys()].some((k) => k.startsWith('--chat-'))).toBe(false);
    });

    it("draws Day's window from the old day palette and its chat side from ocean", () => {
        const day = themeValues().get('day') as Map<string, string>;
        // The list side: day's values on the tokens themselves.
        for (const [k, v] of Object.entries(OLD_DAY)) expect(day.get(k), k).toBe(v);
        // The chat side: ocean's on the twins.
        for (const [k, v] of Object.entries(OLD_OCEAN)) expect(day.get(k.replace('--', '--chat-')), k).toBe(v);
    });

    it("makes Day's chat side Ocean on Day's ground, all twenty-six twins", () => {
        const day = themeValues().get('day') as Map<string, string>;
        const want = { ...OLD_OCEAN, ...DAY_GROUND };
        expect(Object.keys(want)).toHaveLength(26);
        for (const [k, v] of Object.entries(want)) expect(day.get(k.replace('--', '--chat-')), k).toBe(v);
    });

    it("changes only the accent's own places on Day's chat side when another accent is picked", async () => {
        const { ACCENT_PRESETS, accentTokens } = await import('../src/state/accent.js');
        // What follows the accent on Ocean's side: the accent family, our
        // bubble's tint and its read ticks, the selection, a menu's hover
        // and the pattern wallpaper. Everything else stays Ocean's.
        const follows = ['--accent', '--accent2', '--accent-deep', '--accent-fill', '--accent-strong', '--text-on-accent', '--bubble-out', '--receipt', '--receipt-edge', '--selection', '--menu-hover', '--wallpaper-fill', '--wallpaper-ink'];
        for (const hex of Object.values(ACCENT_PRESETS)) {
            const chat = Object.keys(accentTokens('day', hex)).filter((k) => k.startsWith('--chat-')).map((k) => k.replace('--chat-', '--'));
            expect(chat.sort(), hex).toEqual([...follows].sort());
        }
    });

    it('reads every token back from its twin on the chat side (chat view, details panel)', () => {
        const views = join(root, 'views');
        const side = readFileSync(join(views, 'chat-side.ts'), 'utf8');
        for (const n of palettes().get('night') as Set<string>) expect(side, n).toContain(`'${n.slice(2)}'`);
        expect(readFileSync(join(views, 'chat-view.ts'), 'utf8')).toMatch(/chatSide\(\)/);
        expect(readFileSync(join(views, 'app-shell.ts'), 'utf8')).toMatch(/chatSide\('\.details'\)/);
    });

    it('mixes "Last seen recently" from the chat side\'s own green and amber, as Ocean did', async () => {
        const { chatSide } = await import('../src/views/chat-side.js');
        expect(String(chatSide())).toContain('--presence-recent: color-mix(in srgb, var(--chat-positive) 50%, var(--chat-warning));');
    });

    // The avatar corner badge (the owner, 2026-12-14): a thin ring of the surface, scaled with the picture, the chat side's surface there.
    it('rings every circle on an avatar\'s corner in a thin ring of the surface, the chat side\'s own there', async () => {
        expect(themeCss).toMatch(/--ring-width: 1px;\s*--ring: var\(--surface\);/);
        const { chatSide } = await import('../src/views/chat-side.js');
        expect(String(chatSide())).toContain('--ring: var(--chat-surface);');
        const ring = 'box-shadow: 0 0 0 var(--ring-width) var(--ring);';
        const views = join(root, 'views');
        // The dot and the badge take theirs from the one corner-mark box.
        expect(readFileSync(join(views, 'corner-mark.ts'), 'utf8')).toContain('box-shadow: var(--mark-inset, 0 0 transparent), 0 0 0 var(--corner-ring) var(--ring);');
        expect(readFileSync(join(views, 'chat-row-styles.ts'), 'utf8')).toContain('${cornerMark}');
        expect(readFileSync(join(views, 'avatar.ts'), 'utf8')).toContain('${cornerMark}');
        expect(readFileSync(join(views, 'chat-list.ts'), 'utf8').split(ring).length - 1).toBe(1);
    });

    it('writes on the red bubble at 4.5:1 at the least, in Night, Day and Day\'s chat side', () => {
        const lum = (hex: string) => {
            const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
            return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
        };
        const ratio = (a: string, b: string) => {
            const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
            return (x! + 0.05) / (y! + 0.05);
        };
        const night = themeValues().get('night') as Map<string, string>;
        const day = themeValues().get('day') as Map<string, string>;
        const pairs: Array<[string, string, string]> = [
            ['night', night.get('--bubble-danger')!, night.get('--bubble-danger-text')!],
            ['day', day.get('--bubble-danger')!, day.get('--bubble-danger-text')!],
            ['day chat', day.get('--chat-bubble-danger')!, day.get('--chat-bubble-danger-text')!],
        ];
        for (const [name, bg, fg] of pairs) {
            expect(bg, name).toMatch(/^#[0-9a-f]{6}$/);
            expect(ratio(bg, fg), name).toBeGreaterThanOrEqual(4.5);
        }
        // And red: the red channel leads.
        for (const [name, bg] of pairs) expect(parseInt(bg.slice(1, 3), 16), name).toBeGreaterThan(parseInt(bg.slice(3, 5), 16));
    });

    /*
     * #24 (0.6.0, Windows): selected text was all but invisible in Night's
     * incoming bubbles and message field (the selection #2e2e2e on #2c2c2c
     * and #272727) and in Day's message field (WebView2's pale default, or
     * #a9cdf2 on #f4f7fb). The mark must stand 3:1 off every ground it sits
     * on, and the selected words 4.5:1 off the mark, in every theme and on
     * both of Day's sides.
     */
    it('marks selected text 3:1 off every ground and keeps its words 4.5:1 off the mark, in every theme', async () => {
        const { contrast } = await import('../src/state/accent.js');
        const { THEMES } = await import('../src/state/theme.js');
        const grounds = ['--background', '--background2', '--surface', '--field', '--bubble-in', '--bubble-danger'];
        const failing: string[] = [];
        for (const theme of THEMES) {
            const v = themeValues().get(theme) as Map<string, string>;
            for (const side of ['', 'chat-']) {
                const token = (k: string) => v.get(`--${side}${k.slice(2)}`) ?? v.get(k)!;
                const mark = token('--text-selection');
                const words = token('--text-selection-text');
                const where = `${theme}${side ? ' chat side' : ''}`;
                expect(mark, where).toMatch(/^#[0-9a-f]{6}$/);
                expect(words, where).toMatch(/^#[0-9a-f]{6}$/);
                if (contrast(mark, words) < 4.5) failing.push(`${where}: words ${words} on ${mark}`);
                for (const g of grounds) {
                    if (contrast(mark, token(g)) < 3) failing.push(`${where}: ${mark} on ${g} ${token(g)} is ${contrast(mark, token(g)).toFixed(2)}:1`);
                }
            }
        }
        expect(failing).toEqual([]);
    });

    it('draws selected text in those colours in the page and in every component, and swapped on our own bubble', () => {
        const rule = /::selection\s*\{\s*background:\s*var\(--text-selection\);\s*color:\s*var\(--text-selection-text\);\s*\}/;
        expect(readFileSync(join(root, 'styles', 'app.css'), 'utf8')).toMatch(rule);
        expect(readFileSync(join(root, 'views', 'shared-styles.ts'), 'utf8')).toMatch(rule);
        const own = readFileSync(join(root, 'views', 'bubble-styles.ts'), 'utf8').match(/\.row--own \.bubble \{([^}]*)\}/)?.[1] ?? '';
        expect(own).toContain('--text-selection: var(--bubble-out-text);');
        expect(own).toContain('--text-selection-text: var(--bubble-out);');
    });

    /*
     * 0.7.9 UI audit T1-T3: Day's chat side wrote its timestamps, subtitles
     * and hints in ocean's #93a1b3 (2.1-2.6:1), a code block's language tag
     * at 1.5:1, and every red fill carried a literal white, 2.9:1 on Night's
     * light red. Dim words 4.5:1 off every ground of their side, our own
     * bubble's meta line 4.5:1 off it and 3:1 off a code block in it, and
     * the words on red 4.5:1, in every theme and on both of Day's sides.
     */
    it('keeps dim words, the meta line and the words on red readable, in every theme and on both sides', async () => {
        const { contrast, mix } = await import('../src/state/accent.js');
        const { THEMES } = await import('../src/state/theme.js');
        const failing: string[] = [];
        const need = (where: string, fg: string, bg: string, ratio: number) => {
            const got = contrast(fg, bg);
            if (got < ratio) failing.push(`${where}: ${fg} on ${bg} is ${got.toFixed(2)}:1`);
        };
        for (const theme of THEMES) {
            const v = themeValues().get(theme) as Map<string, string>;
            for (const side of ['', 'chat-']) {
                const token = (k: string) => v.get(`--${side}${k.slice(2)}`) ?? v.get(k)!;
                const where = `${theme}${side ? ' chat side' : ''}`;
                // Bubbles are drawn on the chat side only (Night's is its window's).
                const bubbles = theme === 'night' || side ? ['--bubble-in'] : [];
                for (const g of ['--background', '--background2', '--surface', '--field', '--menu-hover', ...bubbles]) {
                    need(`${where} dim on ${g}`, token('--text-dim'), token(g), 4.5);
                }
                need(`${where} dim on the wallpaper`, token('--text-dim'), token('--wallpaper-fill'), 4.5);
                need(`${where} words on red`, token('--text-on-negative'), token('--negative'), 4.5);
                // Our own bubble: its meta line is the dim colour there; a
                // code block in it is the bubble under 14% black (bubble-styles.ts).
                const out = token('--bubble-out');
                need(`${where} meta on our own bubble`, token('--bubble-out-dim'), out, 3);
                need(`${where} code tag in our own bubble`, token('--bubble-out-dim'), mix('#000000', out, 0.14), 3);
            }
            // Day's chat side, ocean's pale bubble: its meta line 4.5:1.
            if (theme === 'day') need('day chat side meta on our own bubble', v.get('--chat-bubble-out-dim')!, v.get('--chat-bubble-out')!, 4.5);
        }
        expect(failing).toEqual([]);
    });

    it('writes on a red fill in the on-red colour, never a literal white', () => {
        for (const file of files(join(root, 'views'))) {
            if (!file.endsWith('.ts') || /call-view|media-|video-note/.test(file)) continue;
            const text = readFileSync(file, 'utf8');
            for (const m of text.matchAll(/background:\s*var\(--negative\);\s*color:\s*([^;]+);/g)) {
                expect(m[1], file.slice(root.length + 1)).toBe('var(--text-on-negative)');
            }
        }
    });

    it('declares every token a component reads', () => {
        const have = declared();
        const missing = [...used()].filter(([token]) => !have.has(token));
        expect(missing.map(([t, files]) => `${t} (used in ${files.join(', ')})`)).toEqual([]);
    });

    it('follows the system at first, Night where the system says nothing, and following the system means Day or Night', async () => {
        const { DEFAULT_THEME, SYSTEM_DARK, SYSTEM_LIGHT, THEMES, currentTheme, followsSystem } = await import('../src/state/theme.js');
        expect([...THEMES]).toEqual([...palettes().keys()]);
        expect(DEFAULT_THEME).toBe('night');
        expect(SYSTEM_DARK).toBe('night');
        expect(SYSTEM_LIGHT).toBe('day');
        // No storage and no pick here (a node environment, no matchMedia):
        // the system followed, which says nothing, so Night.
        expect(followsSystem()).toBe(true);
        expect(currentTheme()).toBe('night');
    });

    it('reads a stored pick of one of the old palettes as the theme of its kind', async () => {
        const { themeNamed } = await import('../src/state/theme.js');
        for (const light of ['day', 'duck', 'ocean', 'sage', 'wechat', 'mallard', 'rose', 'conversations']) {
            expect(themeNamed(light), light).toBe('day');
        }
        for (const dark of ['twilight', 'midnight', 'slate', 'forest', 'plum', 'night']) {
            expect(themeNamed(dark), dark).toBe('night');
        }
        expect(themeNamed('nope')).toBeNull();
        expect(themeNamed(null)).toBeNull();
    });
});
