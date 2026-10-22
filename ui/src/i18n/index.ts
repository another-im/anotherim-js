/**
 * Language packs, in-house and dependency-free.
 *
 * A string is looked up by its English source, as the Qt client's `qsTr`
 * does, so the two clients' catalogues can be compared line for line. The
 * catalogue is a flat JSON object per language under this folder
 * (`et.json`, `ru.json`, ...): `{ "English source": "translation" }`, with a
 * plural entry as an object keyed by CLDR plural categories. An empty value
 * is "not translated yet" and falls back to the English source.
 *
 * One language for the page's life. `setLanguage()` runs in `main.ts` before
 * any view module is evaluated, so a `t()` at module scope sees the right
 * catalogue; changing the pick in Preferences reloads the page, because a
 * rendered lit template holds the string it was given and nothing re-renders
 * a whole application for a language. The pick is this browser's, kept in
 * localStorage like the palette (`state/theme.ts`): two browsers on one
 * profile are two screens, and a language belongs to the screen.
 *
 * `docs/i18n.md` is the manual: what to wrap, what not to, and how a
 * translator fills a catalogue.
 */

export const SUPPORTED = ['en', 'et', 'lv', 'lt', 'uk', 'ru', 'fi'] as const;

export type Language = (typeof SUPPORTED)[number];

/** Each language named in itself, for the picker. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
    en: 'English',
    et: 'Eesti',
    lv: 'Latviešu',
    lt: 'Lietuvių',
    uk: 'Українська',
    ru: 'Русский',
    fi: 'Suomi',
};

/** The localStorage key of the override; "" or missing means "follow the system". */
export const LANGUAGE_KEY = 'anotherim.language';

export type Params = Readonly<Record<string, string | number>>;

/** A plural entry: one string per CLDR category the language has. */
export type PluralEntry = Readonly<Partial<Record<Intl.LDMLPluralRule, string>>>;

export type Catalogue = Readonly<Record<string, string | PluralEntry>>;

/*
 * One `import()` per language, so vite emits one chunk each and a page loads
 * only the pack it shows. English loads nothing: the source is the catalogue.
 * A `switch` rather than a computed path, so the bundler sees seven static
 * specifiers and nothing depends on its dynamic-import heuristics.
 */
async function load(lang: Language): Promise<Catalogue> {
    switch (lang) {
        case 'et':
            return (await import('./et.json')).default as Catalogue;
        case 'lv':
            return (await import('./lv.json')).default as Catalogue;
        case 'lt':
            return (await import('./lt.json')).default as Catalogue;
        case 'uk':
            return (await import('./uk.json')).default as Catalogue;
        case 'ru':
            return (await import('./ru.json')).default as Catalogue;
        case 'fi':
            return (await import('./fi.json')).default as Catalogue;
        default:
            return {};
    }
}

let active: Language = 'en';
let catalogue: Catalogue = {};
let rules: Intl.PluralRules | null = null;

function isSupported(tag: string): tag is Language {
    return (SUPPORTED as readonly string[]).includes(tag);
}

/** The primary subtag of a BCP 47 tag or a POSIX-ish locale: `ru-UA` and `ru_RU.UTF-8` are both `ru`. */
function primary(tag: string): string {
    return tag.toLowerCase().split(/[-_.@]/)[0] ?? '';
}

/**
 * The first of the browser's languages this client speaks, else English.
 * `navigator.languages` is in the user's order of preference, so `['et-EE',
 * 'ru', 'en']` is Estonian and `['de', 'ru-UA']` is Russian.
 */
export function detectLanguage(languages: readonly string[]): Language {
    for (const tag of languages) {
        const p = primary(tag);
        if (isSupported(p)) return p;
    }
    return 'en';
}

/** The language picked by hand in this browser, or null while following the system. */
export function storedLanguage(): Language | null {
    try {
        const v = localStorage.getItem(LANGUAGE_KEY) ?? '';
        return isSupported(v) ? v : null;
    } catch {
        // Storage blocked (a private window, a sandboxed frame): follow the system.
        return null;
    }
}

/**
 * Keep a pick, or `null` to follow the system again. Kept, not applied: the
 * caller reloads the page (Preferences does), since the strings already on
 * screen were rendered in the old language.
 */
export function chooseLanguage(lang: Language | null): void {
    try {
        if (lang) localStorage.setItem(LANGUAGE_KEY, lang);
        else localStorage.removeItem(LANGUAGE_KEY);
    } catch {
        // Not kept; the next start follows the system.
    }
}

/** What the browser's own list says, for the picker's "System default" line. */
export function systemLanguage(): Language {
    return detectLanguage(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]);
}

/** The pick if there is one, else the system's: what `main.ts` starts with. */
export function preferredLanguage(): Language {
    return storedLanguage() ?? systemLanguage();
}

/**
 * The locale the formatters use: the browser's own tag when it speaks the
 * active language (so `en-GB` keeps its 24-hour clock and `et-EE` its
 * separators), else the bare language (a Russian pick on an English system
 * is `ru`). `Intl` takes it as the first argument.
 */
export function formatLocale(): string {
    if (typeof navigator === 'undefined') return active;
    const tags = navigator.languages ?? [navigator.language];
    return tags.find((tag) => primary(tag) === active) ?? active;
}

/**
 * Put a language in force: load its catalogue, mark the document. Never
 * throws -- a pack that fails to load (offline, a stale
 * cache without the chunk) leaves the page in English rather than blank.
 * `main.ts` awaits this before it imports a single view.
 */
export async function setLanguage(lang: Language = preferredLanguage()): Promise<Language> {
    let loaded: Catalogue = {};
    if (lang !== 'en') {
        try {
            loaded = await load(lang);
        } catch (err) {
            console.warn(`anotherim: the ${lang} language pack did not load`, err);
            lang = 'en';
        }
    }
    active = lang;
    catalogue = loaded;
    rules = null;
    if (typeof document !== 'undefined') document.documentElement.lang = lang;
    return lang;
}

/** `{name}` placeholders, filled after the lookup; one with no value is left as written. */
function fill(text: string, params?: Params): string {
    if (!params) return text;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
        const v = params[name];
        return v === undefined ? whole : String(v);
    });
}

/**
 * Translate an English source string. Usable in a lit template (`${t('Chats')}`),
 * an attribute (`aria-label=${t('Close')}`) and plain TypeScript (a toast, a
 * confirm dialog's text). The source must be a string literal so the
 * extractor (`tools/i18n-extract.mjs`) finds it; `{name}` placeholders take
 * their values from `params`, after the lookup, so a translation may reorder
 * them.
 */
export function t(source: string, params?: Params): string {
    const hit = catalogue[source];
    const text = typeof hit === 'string' && hit !== '' ? hit : source;
    return fill(text, params);
}

/**
 * The context's separator in a catalogue key: gettext's msgctxt, the
 * context, U+0004, then the English source.
 */
export const CONTEXT_SEPARATOR = '\u0004';

/**
 * Translate an English source that means two things: the same word on two
 * buttons that each language may have to word apart. Lithuanian has no one
 * word for a chat's "Unmute" (its notifications back on) and a call's
 * "Unmute" (the microphone back on), so the chat's is
 * `tc('chat notifications', 'Unmute')`. The catalogue's key is the context,
 * U+0004 and the source (`"chat notifications\u0004Unmute"` in the JSON);
 * English, and a language with no entry yet, shows the source. Both are
 * string literals, as for `t()`.
 */
export function tc(context: string, source: string, params?: Params): string {
    const hit = catalogue[context + CONTEXT_SEPARATOR + source];
    return fill(typeof hit === 'string' && hit !== '' ? hit : source, params);
}

/**
 * A counted string. The catalogue's key is the *singular* English source;
 * its entry is an object keyed by the language's CLDR categories (`one`,
 * `few`, `many`, `other`, and `zero` where the language has it), picked with
 * `Intl.PluralRules`. English, or an entry not translated yet, is the
 * singular for exactly 1 and the plural otherwise. `{n}` is always available
 * as a placeholder; other params are filled the same way as in `t()`.
 *
 *     tn('{n} message', '{n} messages', count)
 */
export function tn(singular: string, plural: string, n: number, params?: Params): string {
    const hit = catalogue[singular];
    let text = '';
    if (hit && typeof hit === 'object') {
        rules ??= new Intl.PluralRules(active);
        text = hit[rules.select(n)] || hit.other || '';
    } else if (typeof hit === 'string') {
        // A translator wrote one form for every count; take them at their word.
        text = hit;
    }
    if (!text) text = n === 1 ? singular : plural;
    return fill(text, { n, ...params });
}
