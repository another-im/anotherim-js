// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    LANGUAGE_KEY,
    LANGUAGE_NAMES,
    SUPPORTED,
    chooseLanguage,
    detectLanguage,
    formatLocale,
    preferredLanguage,
    setLanguage,
    storedLanguage,
    t,
    tc,
    tn,
} from '../src/i18n/index.js';
import { callSpan, clock, dayLabel, stamp } from '../src/views/format.js';

/*
 * The real catalogues are empty skeletons until a translator fills them, so
 * the packs the runtime imports are replaced here with a few lines each. The
 * runtime itself is not mocked: `setLanguage('ru')` goes through its own
 * `import('./ru.json')`, which resolves to these.
 */
vi.mock('../src/i18n/ru.json', () => ({
    default: {
        Chats: 'Чаты',
        Dismiss: '',
        'Hello, {name}': '{name}, привет',
        Today: 'Сегодня',
        '{n} message': { one: '{n} сообщение', few: '{n} сообщения', many: '{n} сообщений', other: '{n} сообщения' },
        '{n} file': { other: '{n} файлов' },
        '{n} day': { one: '', few: '', many: '', other: '' },
        '{n} minute': { one: '{n} минута', few: '{n} минуты', many: '{n} минут', other: '{n} минуты' },
        '{n} second': { one: '{n} секунда', few: '{n} секунды', many: '{n} секунд', other: '{n} секунд' },
    },
}));
vi.mock('../src/i18n/et.json', () => ({
    default: {
        Chats: 'Vestlused',
        Yesterday: 'Eile',
        Unmute: 'Luba rääkida',
        'chat notifications\u0004Unmute': 'Lülita teavitused sisse',
        'chat notifications\u0004Mute {name}': 'Vaigista: {name}',
    },
}));
vi.mock('../src/i18n/es.json', () => ({
    default: {
        Chats: 'Chats',
        Yesterday: 'Ayer',
        '{n} message': { one: '{n} mensaje', many: '{n} de mensajes', other: '{n} mensajes' },
    },
}));
vi.mock('../src/i18n/uk.json', () => {
    throw new Error('the uk pack is not here');
});

/** `navigator.languages` as a browser would report them. */
function languages(list: string[]): () => void {
    const nav = navigator as { languages: readonly string[] };
    const before = Object.getOwnPropertyDescriptor(nav, 'languages');
    Object.defineProperty(nav, 'languages', { value: list, configurable: true });
    return () => {
        if (before) Object.defineProperty(nav, 'languages', before);
        else delete (nav as { languages?: unknown }).languages;
    };
}

describe('i18n: the languages', () => {
    it('names five, each in itself', () => {
        expect(SUPPORTED).toEqual(['en', 'et', 'uk', 'ru', 'es']);
        expect(SUPPORTED.map((l) => LANGUAGE_NAMES[l])).toEqual(['English', 'Eesti', 'Українська', 'Русский', 'Español']);
    });

    it('detects the first of the browser\u2019s languages it speaks, by primary subtag', () => {
        expect(detectLanguage(['et-EE', 'en'])).toBe('et');
        expect(detectLanguage(['ru-UA'])).toBe('ru');
        expect(detectLanguage(['en-US', 'et'])).toBe('en');
        expect(detectLanguage(['de-DE', 'fr', 'uk-UA'])).toBe('uk');
        expect(detectLanguage(['de-DE', 'fr'])).toBe('en');
        expect(detectLanguage([])).toBe('en');
        // What a system locale looks like when it leaks through unchanged.
        expect(detectLanguage(['uk_UA.UTF-8'])).toBe('uk');
        expect(detectLanguage(['ET'])).toBe('et');
        // Finnish, Latvian and Lithuanian were dropped in 0.7.6: the next language on the list, else English.
        expect(detectLanguage(['fi-FI', 'lv', 'lt_LT.UTF-8'])).toBe('en');
        expect(detectLanguage(['fi-FI', 'ru'])).toBe('ru');
        expect(detectLanguage(['es-MX', 'en'])).toBe('es');
        expect(detectLanguage(['es_ES.UTF-8'])).toBe('es');
    });
});

describe('i18n: the override', () => {
    afterEach(() => {
        chooseLanguage(null);
    });

    it('keeps a pick in this browser under one key, and "" or rubbish means the system', () => {
        const restore = languages(['uk-UA']);
        try {
            expect(storedLanguage()).toBeNull();
            expect(preferredLanguage()).toBe('uk');
            chooseLanguage('ru');
            expect(localStorage.getItem(LANGUAGE_KEY)).toBe('ru');
            expect(storedLanguage()).toBe('ru');
            expect(preferredLanguage()).toBe('ru');
            chooseLanguage(null);
            expect(localStorage.getItem(LANGUAGE_KEY)).toBeNull();
            expect(preferredLanguage()).toBe('uk');
            localStorage.setItem(LANGUAGE_KEY, 'tlh');
            expect(storedLanguage()).toBeNull();
            localStorage.setItem(LANGUAGE_KEY, '');
            expect(storedLanguage()).toBeNull();
        } finally {
            restore();
        }
    });

    it('a pick of a dropped language (fi, lv, lt, before 0.7.6) follows the system, else English, and starts with whole strings', async () => {
        for (const gone of ['fi', 'lv', 'lt']) {
            localStorage.setItem(LANGUAGE_KEY, gone);
            let restore = languages(['ru-RU', 'en']);
            try {
                expect(storedLanguage()).toBeNull();
                expect(preferredLanguage()).toBe('ru');
                expect(await setLanguage()).toBe('ru');
                expect(t('Chats')).toBe('Чаты');
            } finally {
                restore();
            }
            restore = languages([`${gone}-${gone.toUpperCase()}`]);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            try {
                expect(preferredLanguage()).toBe('en');
                expect(await setLanguage()).toBe('en');
                expect(document.documentElement.lang).toBe('en');
                expect(t('Chats')).toBe('Chats');
                expect(tn('{n} message', '{n} messages', 3)).toBe('3 messages');
                expect(warn).not.toHaveBeenCalled();
                // The stale pick stays until the next choice; it hurts nothing.
                expect(localStorage.getItem(LANGUAGE_KEY)).toBe(gone);
            } finally {
                warn.mockRestore();
                restore();
                await setLanguage('en');
            }
        }
    });
});

describe('i18n: t() and the catalogue', () => {
    afterEach(async () => {
        await setLanguage('en');
    });

    it('is the identity in English, placeholders filled', async () => {
        await setLanguage('en');
        expect(document.documentElement.lang).toBe('en');
        expect(t('Chats')).toBe('Chats');
        expect(t('Hello, {name}', { name: 'Ann' })).toBe('Hello, Ann');
        expect(t('{n} of {total}', { n: 3, total: 12 })).toBe('3 of 12');
        // A placeholder with no value is left as written, not blanked.
        expect(t('Hello, {name}')).toBe('Hello, {name}');
        expect(t('Hello, {name}', { other: 'x' })).toBe('Hello, {name}');
    });

    it('looks the source up, falls back to it when the entry is missing or empty, fills after the lookup', async () => {
        expect(await setLanguage('ru')).toBe('ru');
        expect(t('Chats')).toBe('Чаты');
        expect(t('Never seen')).toBe('Never seen');
        expect(t('Dismiss')).toBe('Dismiss');
        // The translation reorders the placeholder.
        expect(t('Hello, {name}', { name: 'Аня' })).toBe('Аня, привет');
    });

    it('tc(): one English word with a context of its own, apart from the plain one; English and a missing entry show the source', async () => {
        await setLanguage('en');
        expect(tc('chat notifications', 'Unmute')).toBe('Unmute');
        await setLanguage('et');
        expect(t('Unmute')).toBe('Luba rääkida');
        expect(tc('chat notifications', 'Unmute')).toBe('Lülita teavitused sisse');
        expect(tc('chat notifications', 'Mute {name}', { name: 'Reed' })).toBe('Vaigista: Reed');
        expect(tc('chat notifications', 'Mute')).toBe('Mute');
        expect(tc('elsewhere', 'Unmute')).toBe('Unmute');
    });

    it('marks the document; English is the default', async () => {
        await setLanguage('et');
        expect(document.documentElement.lang).toBe('et');
        expect(t('Chats')).toBe('Vestlused');
        await setLanguage('en');
        expect(document.documentElement.lang).toBe('en');
        expect(t('Chats')).toBe('Chats');
    });

    it('stays English when a pack fails to load, rather than failing to start', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(await setLanguage('uk')).toBe('en');
            expect(document.documentElement.lang).toBe('en');
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it('takes the pick, else the system, when called with no argument', async () => {
        const restore = languages(['et-EE', 'en']);
        try {
            expect(await setLanguage()).toBe('et');
            chooseLanguage('ru');
            expect(await setLanguage()).toBe('ru');
        } finally {
            chooseLanguage(null);
            restore();
        }
    });
});

describe('i18n: tn() and the plural rules', () => {
    afterEach(async () => {
        await setLanguage('en');
    });

    it('English: the singular for exactly one, the plural otherwise, {n} always at hand', async () => {
        await setLanguage('en');
        expect(tn('{n} message', '{n} messages', 1)).toBe('1 message');
        expect(tn('{n} message', '{n} messages', 0)).toBe('0 messages');
        expect(tn('{n} message', '{n} messages', 2)).toBe('2 messages');
        expect(tn('{n} message', '{n} messages', 21)).toBe('21 messages');
        expect(tn('One file from {who}', '{n} files from {who}', 3, { who: 'Ann' })).toBe('3 files from Ann');
    });

    it('Russian: one / few / many by Intl.PluralRules', async () => {
        await setLanguage('ru');
        expect(tn('{n} message', '{n} messages', 1)).toBe('1 сообщение');
        expect(tn('{n} message', '{n} messages', 2)).toBe('2 сообщения');
        expect(tn('{n} message', '{n} messages', 5)).toBe('5 сообщений');
        expect(tn('{n} message', '{n} messages', 11)).toBe('11 сообщений');
        expect(tn('{n} message', '{n} messages', 21)).toBe('21 сообщение');
        expect(tn('{n} message', '{n} messages', 22)).toBe('22 сообщения');
    });

    it('Spanish: one / many / other, many for the round millions', async () => {
        await setLanguage('es');
        expect(tn('{n} message', '{n} messages', 1)).toBe('1 mensaje');
        expect(tn('{n} message', '{n} messages', 0)).toBe('0 mensajes');
        expect(tn('{n} message', '{n} messages', 2)).toBe('2 mensajes');
        expect(tn('{n} message', '{n} messages', 21)).toBe('21 mensajes');
        const million = new Intl.PluralRules('es').select(1_000_000);
        expect(tn('{n} message', '{n} messages', 1_000_000)).toBe(million === 'many' ? '1000000 de mensajes' : '1000000 mensajes');
    });

    it('falls back within the entry to `other`, and to English when the entry is empty or missing', async () => {
        await setLanguage('ru');
        expect(tn('{n} file', '{n} files', 1)).toBe('1 файлов');
        expect(tn('{n} day', '{n} days', 1)).toBe('1 day');
        expect(tn('{n} day', '{n} days', 3)).toBe('3 days');
        expect(tn('{n} chat', '{n} chats', 2)).toBe('2 chats');
    });
});

describe('i18n: the formatters follow the language', () => {
    afterEach(async () => {
        await setLanguage('en');
    });

    it('uses the browser\u2019s own tag when it speaks the active language, else the bare language', async () => {
        const restore = languages(['en-GB', 'et-EE']);
        try {
            await setLanguage('en');
            expect(formatLocale()).toBe('en-GB');
            await setLanguage('et');
            expect(formatLocale()).toBe('et-EE');
            await setLanguage('ru');
            expect(formatLocale()).toBe('ru');
        } finally {
            restore();
        }
    });

    it('stamps in the active locale, and translates Today / Yesterday and a call\u2019s length', async () => {
        const nowMs = Date.UTC(2026, 8, 18, 12, 0, 0);
        const now = new Date(nowMs);
        const yesterday = new Date(nowMs - 86_400_000);
        const restore = languages(['en-US']);
        try {
            await setLanguage('en');
            expect(dayLabel(nowMs * 1000, now)).toBe('Today');
            expect(dayLabel(yesterday.getTime() * 1000, now)).toBe('Yesterday');
            expect(dayLabel(Date.UTC(2026, 8, 3, 12) * 1000, now)).toMatch(/September/);
            expect(callSpan(17 * 60_000)).toBe('17 minutes');
            const enClock = clock(nowMs * 1000);
            const enStamp = stamp(Date.UTC(2026, 7, 1, 12) * 1000, nowMs);
            expect(enStamp).toMatch(/Aug/);

            await setLanguage('ru');
            expect(dayLabel(nowMs * 1000, now)).toBe('Сегодня');
            // Not in the pack: English stays.
            expect(dayLabel(yesterday.getTime() * 1000, now)).toBe('Yesterday');
            expect(dayLabel(Date.UTC(2026, 8, 3, 12) * 1000, now)).toMatch(/сентября/);
            expect(callSpan(17 * 60_000)).toBe('17 минут');
            expect(callSpan(22_000)).toBe('22 секунды');
            expect(stamp(Date.UTC(2026, 7, 1, 12) * 1000, nowMs)).toMatch(/авг/);
            expect(clock(nowMs * 1000)).toMatch(/\d/);

            await setLanguage('et');
            expect(dayLabel(yesterday.getTime() * 1000, now)).toBe('Eile');
            await setLanguage('en');
            expect(clock(nowMs * 1000)).toBe(enClock);
        } finally {
            restore();
        }
    });
});

// ---------------------------------------------------------------------------
// The extractor, on a fixture tree and on the real one.

const TOOL = join(import.meta.dirname, '..', '..', 'tools', 'i18n-extract.mjs');

function run(dir: string, ...flags: string[]) {
    const r = spawnSync(process.execPath, [TOOL, '--src', join(dir, 'src'), '--catalogues', join(dir, 'i18n'), ...flags], {
        encoding: 'utf8',
    });
    return { code: r.status, out: r.stdout + r.stderr };
}

const FIXTURE = `import { t, tn } from '../i18n/index.js';
// A comment saying t('Not this one') is not a call.
const text = "and a string holding t('nor this') is not either";
const re = /t\\('nor this'\\)/;
export const labels = [t('Chats'), t("Close"), t('It\\'s {name}', { name: 'x' })];
export function count(n: number) {
    return tn('{n} message', '{n} messages', n) + tn("One file", "Several files", n);
}
export const inTemplate = \`\${t('In a hole')} and \${tn('{n} chat', '{n} chats', 2)}\`;
`;

function fixture(extra = ''): string {
    const dir = mkdtempSync(join(tmpdir(), 'i18n-'));
    mkdirSync(join(dir, 'src', 'views'), { recursive: true });
    mkdirSync(join(dir, 'src', 'vendor'));
    mkdirSync(join(dir, 'i18n'));
    writeFileSync(join(dir, 'src', 'views', 'a.ts'), FIXTURE + extra);
    writeFileSync(join(dir, 'src', 'vendor', 'lib.ts'), "export const v = t('Vendored, skipped');\n");
    writeFileSync(join(dir, 'src', 'types.d.ts'), "declare function t(s: string): string; const x = t('Declared, skipped');\n");
    writeFileSync(join(dir, 'i18n', 'et.json'), JSON.stringify({ Chats: 'Vestlused', Old: 'vana', Close: '' }, null, 2));
    writeFileSync(join(dir, 'i18n', 'ru.json'), '{}\n');
    return dir;
}

describe('i18n: the extractor', () => {
    const dirs: string[] = [];
    afterEach(() => {
        for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    });

    it('writes en.json from the sources: sorted keys, plurals as objects, nothing from comments, strings, vendor/ or .d.ts', () => {
        const dir = fixture();
        dirs.push(dir);
        const { code, out } = run(dir);
        expect(code).toBe(0);
        const en = JSON.parse(readFileSync(join(dir, 'i18n', 'en.json'), 'utf8'));
        expect(Object.keys(en)).toEqual(['Chats', 'Close', 'In a hole', "It's {name}", 'One file', '{n} chat', '{n} message']);
        expect(en['{n} message']).toEqual({ one: '{n} message', other: '{n} messages' });
        expect(en['One file']).toEqual({ one: 'One file', other: 'Several files' });
        expect(en.Chats).toBe('');
        expect(out).toContain('en.json written');
        // et: Chats translated, Close empty, Old obsolete, five missing.
        expect(out).toMatch(/et: 1 translated, 5 missing, 1 empty, 1 obsolete/);
        expect(out).toContain('obsolete: "Old"');
        expect(out).toMatch(/ru: 0 translated, 7 missing, 0 empty, 0 obsolete/);
        // Running again changes nothing and says so.
        expect(run(dir).out).toContain('en.json up to date');
    });

    it('reports a t() or tn() whose text is not a literal, with file:line, and fails on it', () => {
        const dir = fixture(`const dyn = 'x';\nexport const bad = [t(dyn), t(\`tpl\`), tn('{n} a', plural, 2)];\n`);
        dirs.push(dir);
        const { code, out } = run(dir);
        expect(code).toBe(1);
        const lines = out.split('\n').filter((l) => l.includes('non-literal argument'));
        expect(lines).toHaveLength(3);
        expect(lines[0]).toMatch(/views[/\\]a\.ts:11: t\(\)/);
        expect(lines[1]).toMatch(/a\.ts:11: t\(\)/);
        expect(lines[2]).toMatch(/a\.ts:11: tn\(\)/);
        // The literal calls on the same tree are still extracted.
        expect(existsSync(join(dir, 'i18n', 'en.json'))).toBe(true);
    });

    it('--check writes nothing and fails on a stale en.json; --strict fails on missing and empty translations too', () => {
        const dir = fixture();
        dirs.push(dir);
        expect(run(dir, '--check').code).toBe(1);
        expect(existsSync(join(dir, 'i18n', 'en.json'))).toBe(false);
        expect(run(dir).code).toBe(0);
        expect(run(dir, '--check').code).toBe(0);
        const strict = run(dir, '--check', '--strict');
        expect(strict.code).toBe(1);
        expect(strict.out).toContain('et.json: missing "In a hole"');
        expect(strict.out).toContain('et.json: not translated: "Close"');
        // A new string in the sources makes en.json stale until the extractor runs.
        writeFileSync(join(dir, 'src', 'views', 'b.ts'), "export const x = t('Newer');\n");
        const stale = run(dir, '--check');
        expect(stale.code).toBe(1);
        expect(stale.out).toContain('does not match the sources');
        expect(stale.out).toContain('en.json STALE');
    });

    it('checks placeholders and shapes in a translation', () => {
        const dir = fixture();
        dirs.push(dir);
        writeFileSync(
            join(dir, 'i18n', 'ru.json'),
            JSON.stringify({
                "It's {name}": 'Это {nom}',
                '{n} message': '{n} сообщений',
                Chats: { one: 'x', other: 'y' },
                '{n} chat': { one: '{n} чат', other: '{n} чатов' },
            }),
        );
        const r = run(dir);
        expect(r.code).toBe(1);
        expect(r.out).toContain('ru.json: "It\'s {name}" names {nom}, which the English source has not');
        expect(r.out).toContain('ru.json: "{n} message" is a plural in the sources but a plain string here');
        expect(r.out).toContain('ru.json: "Chats" is a plain string in the sources but a plural object here');
        // A wrong placeholder is a problem, not an untranslated entry: it still counts.
        expect(r.out).toMatch(/ru: 2 translated/);
    });

    it('--fill adds the missing keys empty, with the language\u2019s plural categories; --prune drops the obsolete', () => {
        const dir = fixture();
        dirs.push(dir);
        expect(run(dir, '--fill', '--prune').code).toBe(0);
        const et = JSON.parse(readFileSync(join(dir, 'i18n', 'et.json'), 'utf8'));
        expect(et.Old).toBeUndefined();
        expect(et.Chats).toBe('Vestlused');
        expect(et['In a hole']).toBe('');
        expect(et['{n} message']).toEqual({ one: '', other: '' });
        const ru = JSON.parse(readFileSync(join(dir, 'i18n', 'ru.json'), 'utf8'));
        expect(ru['{n} message']).toEqual({ one: '', few: '', many: '', other: '' });
        expect(Object.keys(ru)).toEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'i18n', 'en.json'), 'utf8'))));
        const after = run(dir, '--check');
        expect(after.code).toBe(0);
        expect(after.out).toMatch(/et: 1 translated, 0 missing, 6 empty, 0 obsolete/);
    });

    it('keys tc() by its context, U+0004 and the source, apart from the same source in t(), and checks its placeholders', () => {
        const dir = fixture(`export const ctx = [tc('chat notifications', 'Close'), tc('chat', 'Hi {name}', { name: 'x' }), tc('a', dyn)];\n`);
        dirs.push(dir);
        const r = run(dir);
        expect(r.out).toMatch(/a\.ts:10: tc\(\) with a non-literal argument/);
        const en = JSON.parse(readFileSync(join(dir, 'i18n', 'en.json'), 'utf8'));
        expect(en.Close).toBe('');
        expect(en['chat notifications\u0004Close']).toBe('');
        expect(en['chat\u0004Hi {name}']).toBe('');
        writeFileSync(join(dir, 'src', 'views', 'a.ts'), FIXTURE + `export const ctx = [tc('chat notifications', 'Close'), tc('chat', 'Hi {name}', { name: 'x' })];\n`);
        writeFileSync(join(dir, 'i18n', 'ru.json'), JSON.stringify({ 'chat notifications\u0004Close': 'Закрыть чат', 'chat\u0004Hi {name}': 'Привет, {nom}' }));
        const checked = run(dir);
        expect(checked.out).toContain('ru.json: "chat\u0004Hi {name}" names {nom}, which the English source has not');
        expect(checked.out).toMatch(/ru: 2 translated/);
    });

    it('passes on the real tree: en.json is current and every t() takes a literal', () => {
        const r = spawnSync(process.execPath, [TOOL, '--check'], { encoding: 'utf8' });
        expect(r.stdout + r.stderr).toContain('en.json up to date');
        expect(r.status).toBe(0);
    });
});
