import { ReactiveElement, supportsAdoptingStyleSheets, type CSSResultOrNative } from 'lit';
import { signal } from './observable.js';
import { localGet, localSet } from './local.js';

/**
 * Custom CSS (Expert settings, with a page on how to customise): one
 * stylesheet of the user's own, kept in this
 * browser's localStorage like the scale and the accent -- a device's look,
 * never synced -- and put in force everywhere at once: adopted by the
 * document, and appended to every Lit component's styles when its class is
 * finalised, so a selector reaches inside each shadow root. It is one
 * constructable sheet, so a `replaceSync` reaches every root that adopted
 * it, the ones already drawn and the ones made later, with no reload. The
 * two light-DOM components (`createRenderRoot` returning the host) are in
 * the document and get it from there.
 *
 * Nothing in it may load anything (docs/customization.md, "Remote
 * resources"; no phone-home): `@import` and every `url()`, `image-set()`
 * or `src()` reference that is not a `data:` URL (or a `#fragment`) are
 * dropped, with the declaration or rule that holds them, before the sheet
 * sees the text, and what went is listed under the editor. Escapes are
 * decoded before the check, so `\75 rl(` is caught as `url(` is. The text
 * is capped at `CUSTOM_CSS_MAX` characters.
 *
 * Safe mode: `?nocss` in the page's address (the desktop shell adds it for
 * `--no-custom-css` or `ANOTHERIM_NO_CUSTOM_CSS=1`) leaves the sheet empty
 * for that start; the text stays, to be fixed or reset in the editor.
 *
 * `main.ts` imports this module before any view, so the Lit hook is in
 * place before the first component class is defined (finalised).
 */

/** localStorage key of the user's text, as typed. */
export const CUSTOM_CSS_KEY = 'anotherim.custom-css';
/** The most text kept and applied, in characters (64 KB). */
export const CUSTOM_CSS_MAX = 64 * 1024;

/** '1' while "Use custom CSS" is off: the text is kept and nothing applied. Unset, on. */
export const CUSTOM_CSS_OFF_KEY = 'anotherim.custom-css.off';
/** The page's query parameter for a start without custom CSS. */
export const SAFE_MODE_PARAM = 'nocss';

export interface Sanitized {
    /** What is safe to apply. */
    css: string;
    /** What was taken out, short, in order, each once: `@import` or a URL. */
    removed: string[];
}

/** CSS escapes decoded (`\75 ` → `u`, `\;` → `;`), for checking only. */
function unescapeCss(s: string): string {
    return s.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n])/g, (_m, hex: string | undefined, ch: string | undefined) => {
        if (hex) {
            const n = parseInt(hex, 16);
            return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '�';
        }
        return ch ?? '';
    });
}

const SAFE_TARGET = /^(data:|#)/i;

function short(s: string): string {
    const t = s.trim();
    return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

/**
 * What in one piece of CSS would load something: `@import`, and each
 * `url()` / `image-set()` / `src()` target that is not `data:` or
 * `#fragment`. Empty when the piece is safe. Conservative: a `url(` inside
 * a string counts too.
 */
export function remoteRefs(piece: string): string[] {
    const s = unescapeCss(piece);
    const low = s.toLowerCase();
    const out: string[] = [];
    if (low.includes('@import')) out.push('@import');
    for (let i = low.indexOf('url('); i >= 0; i = low.indexOf('url(', i + 4)) {
        let j = i + 4;
        while (j < s.length && /\s/.test(s[j]!)) j++;
        const q = s[j];
        let target: string;
        if (q === '"' || q === "'") {
            const end = s.indexOf(q, j + 1);
            target = s.slice(j + 1, end < 0 ? undefined : end);
        } else {
            const end = s.indexOf(')', j);
            target = s.slice(j, end < 0 ? undefined : end);
        }
        if (!SAFE_TARGET.test(target.trim())) out.push(target.trim() ? short(target) : 'url()');
    }
    // image-set("a.png" 1x) and src("a.png") take a bare string as a URL.
    const fn = /(image-set|src)\(/g;
    for (let m = fn.exec(low); m; m = fn.exec(low)) {
        const rest = s.slice(m.index + m[0].length);
        for (const str of rest.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)) {
            const target = str[1] ?? str[2] ?? '';
            if (!SAFE_TARGET.test(target.trim())) out.push(short(target) || m[1]!);
        }
    }
    return out;
}

/**
 * The text with every remote load taken out. A small scanner splits it at
 * `;`, `{` and `}` outside strings, parentheses and comments; a declaration
 * or statement that loads something is dropped, and a block whose prelude
 * does (`@import url(…) { … }`) goes whole. Comments are dropped, and what
 * is kept is exactly what was checked.
 */
export function sanitizeCss(text: string): Sanitized {
    const removed: string[] = [];
    const note = (refs: string[]) => {
        for (const r of refs) if (!removed.includes(r)) removed.push(r);
    };
    let out = '';
    let seg = '';
    let i = 0;
    const n = text.length;
    // Reads one unit at i into `seg` (an escape, a string, a comment is
    // skipped); returns the delimiter met at depth 0, or '' for none.
    let depth = 0;
    let skip = 0; // > 0: inside a dropped block, its brace depth
    const flush = (end: string) => {
        const refs = remoteRefs(seg);
        if (refs.length) {
            note(refs);
            if (end === '{') skip = 1;
            else if (end === '}') out += '}';
        } else out += seg + end;
        seg = '';
    };
    while (i < n) {
        const c = text[i]!;
        if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? n : end + 2;
            continue;
        }
        if (c === '\\') {
            const piece = text.slice(i, i + 2);
            if (!skip) seg += piece;
            i += piece.length;
            continue;
        }
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
            const piece = text.slice(i, Math.min(j + 1, n));
            if (!skip) seg += piece;
            i += piece.length;
            continue;
        }
        if (skip) {
            if (c === '{') skip++;
            else if (c === '}') skip--;
            i++;
            continue;
        }
        if (c === '(') depth++;
        else if (c === ')' && depth > 0) depth--;
        if (depth === 0 && (c === ';' || c === '{' || c === '}')) {
            flush(c);
            i++;
            continue;
        }
        seg += c;
        i++;
    }
    if (!skip) flush('');
    return { css: out.trim(), removed };
}

// The one sheet, adopted everywhere; a stand-in where the engine has no
// constructable sheets (the hook then adds nothing).
const SHEET: CSSStyleSheet | null = (() => {
    try {
        return supportsAdoptingStyleSheets ? new CSSStyleSheet() : null;
    } catch {
        return null;
    }
})();

let hooked = false;

/**
 * Every Lit class finalised from now on gets the sheet last in its styles,
 * after its own, so the user's rules win a tie. Idempotent.
 */
export function hookLitStyles(): void {
    if (hooked || !SHEET) return;
    hooked = true;
    const base = ReactiveElement as unknown as { finalizeStyles(styles?: unknown): CSSResultOrNative[] };
    const own = base.finalizeStyles;
    base.finalizeStyles = function (this: unknown, styles?: unknown): CSSResultOrNative[] {
        const list = own.call(this, styles);
        return list.includes(SHEET) ? list : [...list, SHEET];
    };
}
hookLitStyles();

/** The shared sheet (tests; null without constructable sheets). */
export function customCssSheet(): CSSStyleSheet | null {
    return SHEET;
}

let safe = false;
let lastRemoved: string[] = [];
const changes = signal();

/** Whether this start runs without custom CSS (`?nocss`). */
export function customCssSafeMode(): boolean {
    return safe;
}

/** Whether a query string asks for safe mode: `nocss` present, unless `nocss=0`. */
export function safeModeAsked(search: string): boolean {
    const p = new URLSearchParams(search);
    return p.has(SAFE_MODE_PARAM) && p.get(SAFE_MODE_PARAM) !== '0';
}

/** The user's text as kept, or ''. */
export function customCss(): string {
    return (localGet(CUSTOM_CSS_KEY) ?? '').slice(0, CUSTOM_CSS_MAX);
}

/** What the last apply took out (the editor's warning). */
export function customCssRemoved(): readonly string[] {
    return lastRemoved;
}

/** Called after each change of the text or of what was removed. */
export const onCustomCss = changes.on;

function apply(text: string): void {
    const { css, removed } = sanitizeCss(text.slice(0, CUSTOM_CSS_MAX));
    lastRemoved = removed;
    if (!SHEET) return;
    try {
        SHEET.replaceSync(safe || !customCssEnabled() ? '' : css);
    } catch {
        // A sheet the engine will not take: nothing applied.
    }
}

/**
 * Keeps the text (an empty one clears the key) and applies it at once.
 * Text past the cap is cut. Returns what was taken out.
 */
export function setCustomCss(text: string): readonly string[] {
    const v = text.slice(0, CUSTOM_CSS_MAX);
    // Not kept when storage is blocked, but in force for this page's life.
    localSet(CUSTOM_CSS_KEY, v.trim() ? v : null);
    apply(v);
    changes.emit();
    return lastRemoved;
}

/** Whether "Use custom CSS" is on (the default): off, the text is kept and nothing applied. */
export function customCssEnabled(): boolean {
    return localGet(CUSTOM_CSS_OFF_KEY) !== '1';
}

/** "Use custom CSS" on or off, applied at once. */
export function setCustomCssEnabled(on: boolean): void {
    localSet(CUSTOM_CSS_OFF_KEY, on ? null : '1');
    apply(customCss());
    changes.emit();
}

/** Back to no custom CSS. */
export function resetCustomCss(): void {
    setCustomCss('');
}

/**
 * At start (`main.ts`): the sheet adopted by the document, safe mode read
 * from the address, the kept text applied.
 */
export function installCustomCss(search: string = typeof location === 'undefined' ? '' : location.search): void {
    safe = safeModeAsked(search);
    if (SHEET && typeof document !== 'undefined' && 'adoptedStyleSheets' in document) {
        if (!document.adoptedStyleSheets.includes(SHEET)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, SHEET];
    }
    apply(customCss());
}
