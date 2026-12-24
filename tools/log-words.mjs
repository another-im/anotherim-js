#!/usr/bin/env node
/*
 * The words the app's own log calls are written with, for the anonymous
 * report (ui/src/state/report.ts): it keeps the words of a log line only
 * where a whole phrase of the code that writes the log stands, and cuts
 * the rest.
 *
 * Read from the sources, never from a log: libtacky's Tcl and Rust, the
 * shells' Kotlin and Rust, the page's own TypeScript. A value put into a line
 * (`$jid`, `${…}`, `{}`) is a break: the words on its two sides are not
 * neighbours.
 *
 *   node tools/log-words.mjs          writes ui/src/state/report-words.ts
 *   node tools/log-words.mjs --check  fails when that file keeps a word no log call has any more
 *
 * Run it after the libtacky pin moves or a log line is reworded. A list that
 * lacks a new word only cuts more; one that keeps a word the code has dropped
 * lets through a word nothing vouches for, and `make check` fails on it.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'ui/src/state/report-words.ts');
/** Where a value stood in a template. */
const HOLE = '\u0001';

function* files(dir, ext) {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) {
            if (!/^(tests?|node_modules|target|build|_build|generated|mock|fuzz|benches|examples)$/.test(e.name)) yield* files(p, ext);
        } else if (e.name.endsWith(ext) && !/(_tests?|\.test)\.\w+$/.test(e.name)) yield p;
    }
}

const CHECK = process.argv.includes('--check');
if (CHECK && !existsSync(join(ROOT, 'libtacky/tacky'))) {
    console.log('log-words: libtacky is not checked out here, the list is not checked');
    process.exit(0);
}

const phrases = new Set();
const idents = new Set();
const elements = new Set();
const namespaces = new Set();

/** A literal with its values as HOLE: its runs of words, each a phrase. */
function phrase(text, least = 1) {
    for (const seg of text.split(HOLE)) {
        for (const line of seg.split(/\n/)) {
            const s = line.replace(/[^A-Za-z0-9_'’<>:./-]+/g, ' ').trim();
            if (/[A-Za-z]{2}|\b[aA]\b/.test(s) && s.length < 400 && (s.match(/[A-Za-z0-9_]+/g) ?? []).length >= least) phrases.add(s);
        }
    }
}

/** A Tcl string's values cut out: `[command]`, brackets nested, then `$var`, `${var}`, `$arr(key)`. */
function tclHoles(s) {
    let out = '';
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '\\') {
            const n = s[++i];
            if (!depth) out += n === '\n' || n === 'n' || n === 't' ? ' ' : (n ?? '');
        } else if (c === '[') {
            if (!depth++) out += HOLE;
        } else if (c === ']' && depth) depth--;
        else if (!depth) out += c;
    }
    return out.replace(/\$\{[^}]*\}|\$[\w:]+(?:\([^)]*\))?/g, HOLE);
}

/** From `at` (just past an opening quote) to its close, a `[...]` with quotes of its own skipped. */
function tclString(src, at) {
    let depth = 0;
    for (let i = at; i < src.length && i < at + 1500; i++) {
        const c = src[i];
        if (c === '\\') i++;
        else if (c === '[') depth++;
        else if (c === ']' && depth) depth--;
        else if (c === '"' && !depth) return src.slice(at, i);
    }
    return '';
}

for (const dir of ['libtacky/tacky', 'libtacky/embed']) {
    for (const f of files(dir, '.tcl')) {
        const src = readFileSync(join(ROOT, f), 'utf8').replace(/^\s*#.*$/gm, '');
        idents.add(basename(f));
        idents.add(basename(f, '.tcl'));
        for (const m of src.matchAll(/(?:jlog \w+|\bLog \$\w+ \w+|\berror|throw (?:\{[^}]*\}|\S+)|-code error(?: -errorcode (?:\{[^}]*\}|\S+))?|\$self (?:Log|Warn|Note|Debug|Fail|Refuse|Error)\w*)\s+(?:\\\n\s*)?"/g)) {
            phrase(tclHoles(tclString(src, m.index + m[0].length)));
        }
        // A line's words are often put together before the call (`set why "..."`, a reason handed on): every
        // other literal of three words and more, whole. Shorter ones would make a word of the log of any word.
        for (const m of src.matchAll(/(?<=[\s[{(])"(?=[^"\n]*[A-Za-z]{2} [^"\n]*")/g)) phrase(tclHoles(tclString(src, m.index + 1)), 3);
        for (const m of src.matchAll(/^\s*(?:tacky)?(?:method|proc|typemethod|type|option|namespace eval)\s+\{?([\w:.-]+)/gm)) for (const part of m[1].split('::')) if (part) idents.add(part);
        for (const m of src.matchAll(/<([A-Z][a-z][A-Za-z]*)>/g)) idents.add(`<${m[1]}>`);
        for (const m of src.matchAll(/(?:^|[\s[{;])j ([a-z][\w-]*)/g)) elements.add(m[1]);
        for (const m of src.matchAll(/\bxsearch \$?[\w()]+((?: (?:[a-z][\w-]*|-ns \S+))+)/g)) {
            for (const w of m[1].replace(/-ns \S+/g, '').trim().split(/\s+/)) if (w) elements.add(w);
        }
        for (const m of src.matchAll(/(?<![\w/:])((?:urn:[a-z][\w-]*|jabber|https?:\/\/(?:jabber\.org|ns\.another\.im|etherx\.jabber\.org)|eu\.siacs\.conversations|vcard-temp|http:\/\/www\.w3\.org)[:/.][\w:/.#+-]*[\w#])/g)) {
            namespaces.add(m[1]);
        }
        for (const m of src.matchAll(/\b(vcard-temp(?::x:update)?)\b/g)) namespaces.add(m[1]);
    }
}

/** A quoted literal of Rust, Kotlin or TypeScript from `at`, past its opening quote `q`. */
function quoted(src, at, q) {
    let depth = 0;
    let out = '';
    for (let i = at; i < src.length && i < at + 1500; i++) {
        const c = src[i];
        if (!depth && c === '\\') {
            i++;
            out += /\w/.test(src[i] ?? '') && src[i] !== '"' ? ' ' : (src[i] ?? '');
        } else if (!depth && c === q) return out;
        else if (c === '$' && src[i + 1] === '{' && !depth) {
            depth = 1;
            i++;
            out += HOLE;
        } else if (depth) {
            if (c === '{') depth++;
            else if (c === '}') depth--;
        } else out += c;
    }
    return '';
}

/** Every string literal within `len` characters of each call `re` matches. */
function calls(src, re, len, holes) {
    for (const m of src.matchAll(re)) {
        const from = m.index + m[0].length;
        // The call's own arguments: to its closing parenthesis.
        let depth = 1;
        for (let i = from; i < src.length && i < from + len && depth; i++) {
            const c = src[i];
            if (c === '(' || c === '{' || c === '[') depth++;
            else if (c === ')' || c === '}' || c === ']') depth--;
            else if (c === '"' || c === '`' || (c === "'" && holes !== 'rust')) {
                const s = quoted(src, i + 1, c);
                let t = s;
                if (holes === 'rust') t = s.replace(/\{[^{}]*\}/g, HOLE);
                if (holes === 'kotlin') t = s.replace(/\$\w+/g, HOLE);
                phrase(t);
                // Past the literal in the source, escapes and holes counted.
                let j = i + 1;
                for (let d = 0; j < src.length; j++) {
                    if (!d && src[j] === '\\') j++;
                    else if (!d && src[j] === c) break;
                    else if (c !== "'" && holes !== 'rust' && src[j] === '$' && src[j + 1] === '{') d++, j++;
                    else if (d && src[j] === '{') d++;
                    else if (d && src[j] === '}') d--;
                }
                i = j;
            }
        }
    }
}

/**
 * Rust without its tests: each item under `#[cfg(test)]` goes, to its `;` or
 * its closing brace. A test's literals name its made-up people (`juliet`),
 * and no log line of the app has them.
 */
function noTests(src) {
    let out = '';
    let at = 0;
    for (;;) {
        const m = src.indexOf('#[cfg(test)]', at);
        if (m < 0) return out + src.slice(at);
        out += src.slice(at, m);
        let i = m + 12;
        let depth = 0;
        for (; i < src.length; i++) {
            const c = src[i];
            if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i);
            else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i) + 1;
            else if (c === '"') {
                // A raw string ends at its quote and hashes, any other at a quote no backslash stands before.
                const raw = /r(#*)$/.exec(src.slice(Math.max(0, i - 8), i));
                if (raw) i = src.indexOf(`"${raw[1]}`, i + 1) + raw[1].length;
                else for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === '\\') i++;
            } else if (c === "'" && /^'(?:\\.[^']*|[^\\'])'/.test(src.slice(i, i + 12))) i += /^'(?:\\.[^']*|[^\\'])'/.exec(src.slice(i, i + 12))[0].length - 1;
            else if (c === '{') depth++;
            else if (c === '}' && !--depth) break;
            else if (c === ';' && !depth) break;
            if (i < 0) return out;
        }
        at = i + 1;
    }
}

const RUST = /\b(?:log::\w+!|tracing::\w+!|(?:warn|info|debug|error|trace)!|anyhow!|bail!|Err|error|map_err|ok_or|ok_or_else|format!)\s*\(/g;
for (const crate of readdirSync(join(ROOT, 'libtacky')).filter((n) => n.startsWith('tacky-'))) {
    for (const f of files(`libtacky/${crate}`, '.rs')) calls(noTests(readFileSync(join(ROOT, f), 'utf8')).replace(/^\s*\/\/.*$/gm, ''), RUST, 600, 'rust');
}
calls(noTests(readFileSync(join(ROOT, 'src-tauri/src/webapp_log.rs'), 'utf8')), RUST, 600, 'rust');
for (const f of files('src-tauri/gen/android/app/src', '.kt')) {
    const src = readFileSync(join(ROOT, f), 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
    for (const m of src.matchAll(/\b(?:class|object|interface|fun|TAG =) "?([A-Za-z][\w-]*)/g)) idents.add(m[1]);
    calls(src, /\b(?:PushLog\.\w+|ShellLog\.\w+|WebAppLog\.\w+)\s*\(/g, 900, 'kotlin');
}
for (const f of files('ui/src', '.ts')) {
    const src = readFileSync(join(ROOT, f), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');
    calls(src, /\b(?:trace|console\.(?:warn|error)|logWrite|new Error|mark|startMark|bootMark|bootLine|line|report|sink\??\.?|event)\s*\(/g, 900, 'ts');
}

// The request API's module and method names, and its options.
const api = readFileSync(join(ROOT, 'ui/src/protocol/generated/api.ts'), 'utf8');
for (const m of api.matchAll(/^\s*['"]?([a-z][a-z0-9_]+)['"]?\??\s*[:(]/gm)) idents.add(m[1]);

const list = (set, sep) => JSON.stringify([...set].filter((x) => !/@|\\/.test(x)).sort().join(sep));
const text = `/* Written by tools/log-words.mjs (make log-words) from the sources: do not edit. */

/** Runs of words the log calls are written with, one a line. */
export const PHRASES = ${list(phrases, '\n')};

/** Names of the code: methods, types, options, events, files. */
export const IDENTS = ${list(idents, ' ')};

/** XML element names. */
export const ELEMENTS = ${list(elements, ' ')};

/** XML namespaces. */
export const NAMESPACES = ${list(namespaces, ' ')};
`;
if (CHECK) {
    const lists = (t) => Object.fromEntries([...t.matchAll(/^export const (\w+) = (".*");$/gm)].map((m) => [m[1], new Set(JSON.parse(m[2]).split(m[1] === 'PHRASES' ? '\n' : ' '))]));
    const kept = lists(existsSync(OUT) ? readFileSync(OUT, 'utf8') : '');
    const now = lists(text);
    let stale = 0;
    let fresh = 0;
    for (const [name, set] of Object.entries(now)) {
        const gone = [...(kept[name] ?? [])].filter((x) => !set.has(x));
        fresh += [...set].filter((x) => !kept[name]?.has(x)).length;
        stale += gone.length;
        for (const x of gone.slice(0, 20)) console.error(`log-words: ${name} keeps ${JSON.stringify(x)}, which no log call has any more`);
    }
    if (Object.keys(kept).length !== Object.keys(now).length) stale++;
    if (stale) {
        console.error(`log-words: ui/src/state/report-words.ts is stale (${stale} kept that the sources no longer have): run make log-words`);
        process.exit(1);
    }
    console.log(`log-words: nothing kept that the sources lack${fresh ? `; ${fresh} new in the sources are cut until make log-words is run` : ''}`);
    process.exit(0);
}
writeFileSync(OUT, text);
console.log(`${OUT.slice(ROOT.length + 1)}: ${phrases.size} phrases, ${idents.size} names, ${elements.size} elements, ${namespaces.size} namespaces, ${(text.length / 1024).toFixed(0)} KB`);
