#!/usr/bin/env node
/**
 * The CSS custom properties table of docs/customization.md, from the sources.
 *
 *   node tools/css-vars.mjs           rewrite the table in docs/customization.md
 *   node tools/css-vars.mjs --check   read-only; exit 1 when the table is stale
 *   node tools/css-vars.mjs --print   the table on stdout
 *
 * Plain node, no dependencies (`make css-vars`). A property is listed when a
 * source under ui/src (`.ts`, `.css`, not `vendor/`) reads it with
 * `var(--name` or sets it with `--name:`. Its Night and Day values are
 * ui/src/styles/theme.css's: a rule whose selector names `night` or `day`
 * sets that theme's, `:root` (or `:where(:root)`) both, the theme's own
 * winning. A property theme.css does not set is a component's own, set
 * where it is used ("—" for its values). "Used in" names the files that read
 * it, the first four and a count of the rest.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'ui', 'src');
const THEME = join(SRC, 'styles', 'theme.css');
const DOC = join(ROOT, 'docs', 'customization.md');
const START = '<!-- css-vars:start (tools/css-vars.mjs) -->';
const END = '<!-- css-vars:end -->';

function files(dir) {
    const out = [];
    for (const name of readdirSync(dir).sort()) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
            if (name !== 'vendor') out.push(...files(p));
        } else if (/\.(ts|css)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
    }
    return out;
}

const uncomment = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/** theme.css's values: name → { night, day }. */
function themeValues() {
    const css = uncomment(readFileSync(THEME, 'utf8'));
    const both = new Map();
    const night = new Map();
    const day = new Map();
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const sel = m[1].trim();
        const into = /night/.test(sel) ? [night] : /day/.test(sel) ? [day] : /:root|\[data-theme\]/.test(sel) ? [both] : [];
        for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
            for (const map of into) map.set(d[1], d[2].trim().replace(/\s+/g, ' '));
        }
    }
    const out = new Map();
    for (const k of new Set([...both.keys(), ...night.keys(), ...day.keys()])) {
        out.set(k, { night: night.get(k) ?? both.get(k), day: day.get(k) ?? both.get(k) });
    }
    return out;
}

function scan() {
    const used = new Map();
    const add = (name, file) => {
        if (!used.has(name)) used.set(name, new Set());
        if (file) used.get(name).add(file);
    };
    for (const p of files(SRC)) {
        const text = readFileSync(p, 'utf8');
        const rel = relative(SRC, p);
        for (const m of text.matchAll(/var\(\s*(--[a-zA-Z][\w-]*)/g)) add(m[1], rel);
        for (const m of text.matchAll(/(?:^|[\s{;'"`(])(--[a-zA-Z][\w-]*)\s*:/g)) add(m[1], null);
        // setProperty('--x', …) in code.
        for (const m of text.matchAll(/setProperty\(\s*['"`](--[a-zA-Z][\w-]*)/g)) add(m[1], null);
    }
    return used;
}

/** A value as a code span, a long font stack cut short. */
const cell = (v) => {
    if (v === undefined) return '—';
    const s = v.length > 48 ? `${v.slice(0, 45)}…` : v;
    return `\`${s.replace(/\|/g, '\\|')}\``;
};

export function table() {
    const theme = themeValues();
    const used = scan();
    const names = [...used.keys()].sort();
    const rows = names.map((n) => {
        const t = theme.get(n);
        const where = [...used.get(n)].filter((f) => !f.endsWith('theme.css')).map((f) => basename(f).replace(/\.(ts|css)$/, ''));
        const shown = where.slice(0, 4).join(', ') + (where.length > 4 ? ` +${where.length - 4}` : '');
        return `| \`${n}\` | ${cell(t?.night)} | ${cell(t?.day)} | ${shown || '—'} |`;
    });
    return [`${names.length} properties.`, '', '| Property | Night | Day | Used in |', '|---|---|---|---|', ...rows].join('\n');
}

function main() {
    const args = process.argv.slice(2);
    const t = table();
    if (args.includes('--print')) {
        process.stdout.write(`${t}\n`);
        return;
    }
    const doc = readFileSync(DOC, 'utf8');
    const a = doc.indexOf(START);
    const b = doc.indexOf(END);
    if (a < 0 || b < a) {
        console.error(`${relative(ROOT, DOC)}: no ${START} … ${END} markers`);
        process.exit(1);
    }
    const next = `${doc.slice(0, a + START.length)}\n${t}\n${doc.slice(b)}`;
    if (args.includes('--check')) {
        if (next !== doc) {
            console.error(`${relative(ROOT, DOC)}: the CSS properties table is stale; run make css-vars`);
            process.exit(1);
        }
        return;
    }
    if (next !== doc) writeFileSync(DOC, next);
    console.log(`${relative(ROOT, DOC)}: ${t.split('\n')[0]}`);
}

main();
