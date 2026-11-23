#!/usr/bin/env node
/**
 * The language packs' extractor and checker (docs/i18n.md).
 *
 *   node tools/i18n-extract.mjs                 rewrite ui/src/i18n/en.json, report the rest
 *   node tools/i18n-extract.mjs --check         read-only; exit 1 on a stale en.json,
 *                                               an untranslatable call or a bad placeholder
 *   node tools/i18n-extract.mjs --check --strict  ... and on any missing or empty translation
 *   node tools/i18n-extract.mjs --fill          also add every missing key to the other
 *                                               catalogues, empty, for a translator to fill
 *   node tools/i18n-extract.mjs --prune         also drop obsolete keys from the other catalogues
 *
 *   --src <dir>         the sources to scan (default: ui/src beside this file's folder)
 *   --catalogues <dir>  the catalogue folder (default: <src>/i18n)
 *
 * Plain node, no dependencies, so it runs wherever the build does (the
 * container's node 20). It reads every `.ts` under the source folder but
 * `vendor/`, with a small scanner that knows strings, template literals,
 * comments and regex literals well enough not to be fooled by a `t(` inside
 * one, and finds
 *
 *     t('English source')            t("...", { params })
 *     tn('singular', 'plural', n)    tn("...", "...", n, { params })
 *     tc('context', 'English source')  keyed "context\u0004English source"
 *
 * A call whose text is not a plain string literal -- a variable, a template
 * literal, a ternary -- is reported with file:line: the extractor cannot
 * see it, so no catalogue will ever hold it.
 *
 * en.json is written from the sources: a plain string maps to "" (the key is
 * the text), a plural maps to `{ "one": singular, "other": plural }` so a
 * translator sees the English plural, which is otherwise only in the code.
 * Every other catalogue is compared with en.json: MISSING (in en.json, not
 * there), EMPTY (there, but ""), OBSOLETE (there, not in en.json), and each
 * translation's `{placeholders}` must be a subset of the source's.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Arguments

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, dflt) => {
    const at = args.indexOf(name);
    return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : dflt;
};

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(option('--src', join(here, '..', 'ui', 'src')));
const catDir = resolve(option('--catalogues', join(srcDir, 'i18n')));
const check = flag('--check');
const strict = flag('--strict');
const fill = flag('--fill');
const prune = flag('--prune');

if (!existsSync(srcDir) || !statSync(srcDir).isDirectory()) {
    console.error(`i18n: no source folder at ${srcDir}`);
    process.exit(2);
}

// ---------------------------------------------------------------------------
// The scanner

/** Every .ts file under `dir`, `vendor/` and `.d.ts` files left out. */
function sources(dir) {
    const out = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        if (e.isDirectory()) {
            if (e.name !== 'vendor' && e.name !== 'node_modules') out.push(...sources(path));
        } else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) {
            out.push(path);
        }
    }
    return out.sort();
}

/** The value of a quoted literal's body: the few escapes a UI string uses. */
function unescape(body) {
    return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, e) => {
        switch (e[0]) {
            case 'n':
                return '\n';
            case 't':
                return '\t';
            case 'r':
                return '\r';
            case '0':
                return '\0';
            case 'u':
                return String.fromCodePoint(parseInt(e.replace(/^u\{?|\}$/g, ''), 16));
            case 'x':
                return String.fromCharCode(parseInt(e.slice(1), 16));
            default:
                return e;
        }
    });
}

const IDENT = /[A-Za-z0-9_$]/;
/** After one of these a `/` starts a regex, not a division. */
const BEFORE_REGEX = /[(,=:[!&|?{};+\-*%<>~^]|^$/;

/**
 * Walk one file. Returns `{ calls: [{kind, args: [text...], line}], dynamic:
 * [{kind, line}] }` -- `kind` is 't' or 'tn'. Strings the scanner passes over
 * (a `t(` inside a comment, a string, a regex) are not calls.
 */
function scan(text) {
    const calls = [];
    const dynamic = [];
    let i = 0;
    const n = text.length;
    // The last significant token's final character, for the regex heuristic.
    let lastSig = '';

    const lineAt = (pos) => {
        // Cheap enough: files are small and this only runs for a hit.
        let l = 1;
        for (let k = 0; k < pos; k++) if (text.charCodeAt(k) === 10) l++;
        return l;
    };

    /** Skip a quoted string starting at `i` (which holds the quote); returns its body or null. */
    function readQuoted() {
        const q = text[i];
        let j = i + 1;
        let body = '';
        while (j < n) {
            const c = text[j];
            if (c === '\\') {
                body += c + (text[j + 1] ?? '');
                j += 2;
                continue;
            }
            if (c === q) {
                i = j + 1;
                return body;
            }
            if (c === '\n') break; // an unterminated string; give up on it
            body += c;
            j++;
        }
        i = j;
        return null;
    }

    /** Skip a template literal starting at `i` (the backtick), scanning `${}` holes as code. */
    function skipTemplate() {
        i++; // the backtick
        while (i < n) {
            const c = text[i];
            if (c === '\\') {
                i += 2;
                continue;
            }
            if (c === '`') {
                i++;
                return;
            }
            if (c === '$' && text[i + 1] === '{') {
                i += 2;
                scanCode(true);
                continue;
            }
            i++;
        }
    }

    /** Skip whitespace and comments; returns false at end of input. */
    function skipBlank() {
        for (;;) {
            if (i >= n) return false;
            const c = text[i];
            if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
                i++;
                continue;
            }
            if (c === '/' && text[i + 1] === '/') {
                while (i < n && text[i] !== '\n') i++;
                continue;
            }
            if (c === '/' && text[i + 1] === '*') {
                const end = text.indexOf('*/', i + 2);
                i = end < 0 ? n : end + 2;
                continue;
            }
            return true;
        }
    }

    /** At `t(` or `tn(` with `i` just past the `(`: read the literal arguments. */
    function readCall(kind, at) {
        const wanted = kind === 'tn' || kind === 'tc' ? 2 : 1;
        const texts = [];
        for (let k = 0; k < wanted; k++) {
            if (!skipBlank()) break;
            if (k > 0) {
                if (text[i] !== ',') break;
                i++;
                if (!skipBlank()) break;
            }
            const c = text[i];
            if (c !== "'" && c !== '"') break;
            const body = readQuoted();
            if (body === null) break;
            texts.push(unescape(body));
        }
        if (texts.length === wanted) calls.push({ kind, args: texts, line: lineAt(at) });
        else dynamic.push({ kind, line: lineAt(at) });
    }

    /**
     * Scan code from `i`. `inHole` stops at the `}` closing a template hole.
     */
    function scanCode(inHole) {
        let depth = 0;
        while (i < n) {
            const c = text[i];
            if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
                i++;
                continue;
            }
            if (c === '/' && text[i + 1] === '/') {
                while (i < n && text[i] !== '\n') i++;
                continue;
            }
            if (c === '/' && text[i + 1] === '*') {
                const end = text.indexOf('*/', i + 2);
                i = end < 0 ? n : end + 2;
                continue;
            }
            if (c === "'" || c === '"') {
                readQuoted();
                lastSig = c;
                continue;
            }
            if (c === '`') {
                skipTemplate();
                lastSig = '`';
                continue;
            }
            if (c === '/') {
                // A regex literal, by what came before it; a division otherwise.
                if (BEFORE_REGEX.test(lastSig) || /\b(return|typeof|case|in|of|do|else)$/.test(lastWord)) {
                    let j = i + 1;
                    let cls = false;
                    while (j < n && text[j] !== '\n') {
                        const d = text[j];
                        if (d === '\\') {
                            j += 2;
                            continue;
                        }
                        if (cls) {
                            if (d === ']') cls = false;
                        } else if (d === '[') cls = true;
                        else if (d === '/') break;
                        j++;
                    }
                    i = j + 1;
                    while (i < n && /[a-z]/.test(text[i])) i++; // flags
                    lastSig = '/';
                    continue;
                }
                lastSig = '/';
                i++;
                continue;
            }
            if (inHole) {
                if (c === '{') depth++;
                if (c === '}') {
                    if (depth === 0) {
                        i++;
                        return;
                    }
                    depth--;
                }
            }
            if (IDENT.test(c)) {
                let j = i;
                while (j < n && IDENT.test(text[j])) j++;
                const word = text.slice(i, j);
                const prev = text[i - 1] ?? '';
                // `t(` / `tn(` as a bare call: not `.t(`, not `foo.t(`, not a
                // `$t(`, and not the definition `function t(` itself.
                if ((word === 't' || word === 'tn' || word === 'tc') && prev !== '.' && text[j] === '(' && lastWord !== 'function') {
                    const at = i;
                    i = j + 1;
                    readCall(word, at);
                    lastSig = ')';
                    lastWord = '';
                    continue;
                }
                lastWord = word;
                lastSig = word[word.length - 1];
                i = j;
                continue;
            }
            lastSig = c;
            lastWord = '';
            i++;
        }
    }
    let lastWord = '';
    scanCode(false);
    return { calls, dynamic };
}

// ---------------------------------------------------------------------------
// The catalogues

function readCatalogue(path) {
    const raw = readFileSync(path, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not a JSON object');
    // JSON.parse keeps the last of a key written twice; a catalogue (two-space indent) names each once.
    const seen = new Set();
    const twice = new Set();
    for (const m of raw.matchAll(/^ {2}("(?:[^"\\]|\\.)*")\s*:/gm)) {
        const key = JSON.parse(m[1]);
        if (seen.has(key)) twice.add(key);
        seen.add(key);
    }
    if (twice.size) throw new Error(`written twice: ${[...twice].map((k) => `"${k}"`).join(', ')}`);
    return data;
}

/** Sorted by code point, two-space indent, newline at the end: one text per content. */
function serialize(cat) {
    const out = {};
    for (const key of Object.keys(cat).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const v = cat[key];
        if (v && typeof v === 'object') {
            const entry = {};
            for (const c of ['zero', 'one', 'two', 'few', 'many', 'other']) if (c in v) entry[c] = v[c];
            out[key] = entry;
        } else out[key] = v;
    }
    return JSON.stringify(out, null, 2) + '\n';
}

function placeholders(s) {
    return new Set([...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
}

/** The plural categories a language uses, for an empty plural entry. */
function categories(lang) {
    try {
        return new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
    } catch {
        return ['one', 'other'];
    }
}

// ---------------------------------------------------------------------------
// Run

let failed = false;
const problems = [];
const problem = (text) => {
    problems.push(text);
    failed = true;
};

const files = sources(srcDir);
/** key -> '' | { one, other } */
const wanted = {};
/** key -> where first seen, for a plural/singular clash */
const seenAs = new Map();
let callCount = 0;
let filesWithCalls = 0;

for (const file of files) {
    const rel = relative(process.cwd(), file);
    const { calls, dynamic } = scan(readFileSync(file, 'utf8'));
    if (calls.length) filesWithCalls++;
    callCount += calls.length;
    for (const d of dynamic) {
        problem(`${rel}:${d.line}: ${d.kind}() with a non-literal argument: the extractor cannot see it, write the English text as a plain quoted string`);
    }
    for (const c of calls) {
        // A context's key is gettext's: the context, U+0004, the source (i18n/index.ts tc()).
        const key = c.kind === 'tc' ? `${c.args[0]}\u0004${c.args[1]}` : c.args[0];
        const entry = c.kind === 'tn' ? { one: key, other: c.args[1] } : '';
        const kind = c.kind === 'tn' ? 'plural' : 'string';
        const before = seenAs.get(key);
        if (before && before.kind !== kind) {
            problem(`${rel}:${c.line}: "${key}" is used both by t() and as tn()'s singular (${before.where}); one key, one shape`);
            continue;
        }
        if (!before) seenAs.set(key, { kind, where: `${rel}:${c.line}` });
        if (c.kind === 'tn' && wanted[key] && wanted[key].other !== entry.other) {
            problem(`${rel}:${c.line}: tn("${key}", ...) has two different plurals ("${wanted[key].other}" at ${before.where})`);
        }
        if (!(key in wanted)) wanted[key] = entry;
    }
}

const enPath = join(catDir, 'en.json');
const enText = serialize(wanted);
let enStatus;
if (!existsSync(catDir)) mkdirSync(catDir, { recursive: true });
const enBefore = existsSync(enPath) ? readFileSync(enPath, 'utf8') : null;
if (enBefore === enText) {
    enStatus = 'up to date';
} else if (check) {
    enStatus = 'STALE';
    problem(`${relative(process.cwd(), enPath)} does not match the sources; run the extractor (make i18n-extract)`);
} else {
    writeFileSync(enPath, enText);
    enStatus = enBefore === null ? 'written' : 'rewritten';
}

console.log(`i18n: ${callCount} calls, ${Object.keys(wanted).length} keys in ${filesWithCalls} of ${files.length} files; en.json ${enStatus}`);

const others = readdirSync(catDir)
    .filter((f) => f.endsWith('.json') && f !== 'en.json')
    .sort();
const enKeys = Object.keys(wanted);
for (const name of others) {
    const lang = name.replace(/\.json$/, '');
    const path = join(catDir, name);
    let cat;
    try {
        cat = readCatalogue(path);
    } catch (err) {
        problem(`${relative(process.cwd(), path)}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
    }
    const missing = enKeys.filter((k) => !(k in cat));
    const obsolete = Object.keys(cat).filter((k) => !(k in wanted));
    const empty = [];
    let translated = 0;
    for (const key of enKeys) {
        if (!(key in cat)) continue;
        const v = cat[key];
        const source = wanted[key];
        const isPlural = typeof source === 'object';
        const forms = v && typeof v === 'object' ? Object.values(v) : [v];
        if (forms.every((f) => f === '' || f === undefined)) {
            empty.push(key);
            continue;
        }
        if (isPlural && !(v && typeof v === 'object')) {
            problem(`${name}: "${key}" is a plural in the sources but a plain string here; write { "one": ..., "other": ... }`);
            continue;
        }
        if (!isPlural && v && typeof v === 'object') {
            problem(`${name}: "${key}" is a plain string in the sources but a plural object here`);
            continue;
        }
        const allowed = isPlural ? new Set([...placeholders(source.one), ...placeholders(source.other), 'n']) : placeholders(key);
        for (const form of forms) {
            if (typeof form !== 'string') {
                problem(`${name}: "${key}" has a non-string value`);
                continue;
            }
            for (const ph of placeholders(form)) {
                if (!allowed.has(ph)) problem(`${name}: "${key}" names {${ph}}, which the English source has not`);
            }
        }
        translated++;
    }
    if (strict) {
        for (const k of missing) problem(`${name}: missing "${k}"`);
        for (const k of empty) problem(`${name}: not translated: "${k}"`);
    }
    let changed = false;
    if (fill && !check) {
        for (const k of missing) {
            const source = wanted[k];
            if (typeof source === 'object') {
                const entry = {};
                for (const c of categories(lang)) entry[c] = '';
                cat[k] = entry;
            } else cat[k] = '';
            changed = true;
        }
    }
    if (prune && !check) {
        for (const k of obsolete) {
            delete cat[k];
            changed = true;
        }
    }
    if (changed) writeFileSync(path, serialize(cat));
    // Counted before --fill/--prune moved anything, so the line says what was found.
    console.log(
        `  ${lang}: ${translated} translated, ${missing.length} missing, ${empty.length} empty, ${obsolete.length} obsolete${changed ? ' (updated)' : ''}`,
    );
    for (const k of obsolete) console.log(`    obsolete: "${k}"`);
}

for (const p of problems) console.error(`i18n: ${p}`);
if (failed) {
    console.error(`i18n: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
    process.exit(1);
}
