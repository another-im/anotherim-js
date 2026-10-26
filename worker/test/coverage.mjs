/*
 * Line coverage of the worker's own JavaScript, from the V8 coverage that
 * NODE_V8_COVERAGE=<dir> makes node write (`make coverage` runs the suites
 * that way and this over the result). No dependency: a few lines over V8's
 * own JSON, which is what c8 reads too.
 *
 *   node test/coverage.mjs <dir> [--min <percent>] [--lines]
 *
 * The files: web/tacky-worker.js and web/store.js as node loaded them, and
 * js/*.js, the Emscripten JS libraries, which are not loaded as files at all
 * but reprinted into tacky.mjs and tclboot.mjs by the link (build/cov's, a
 * -g1 link, or TACKY_BUILD's): their tokens are aligned with the generated
 * code's, and each source line is counted as the code it became.
 *
 * A line counts when it holds code (not blank, not only comment). It is
 * covered unless a range V8 counted zero times spans all of it: a function
 * never called, a branch never taken, the rest of a block after a return.
 * Several processes, and the worker script imported once per simulated
 * worker, are merged: covered anywhere is covered.
 *
 * --lines lists the uncovered lines of each file; --min fails below a total.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--') && !/^\d/.test(a));
const min = args.includes('--min') ? Number(args[args.indexOf('--min') + 1]) : null;
const listLines = args.includes('--lines');
if (!dir) {
    console.error('usage: node test/coverage.mjs <NODE_V8_COVERAGE dir> [--min N] [--lines]');
    process.exit(2);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const OWN = ['web/tacky-worker.js', 'web/store.js'];
const LIBS = ['js/fsync.js', 'js/pthread_stub.js', 'js/opfsfs.js'];
const GENERATED = ['tacky.mjs', 'tclboot.mjs'].map((f) => join(process.env.TACKY_BUILD ?? join(root, 'build/cov'), f));

/* Which lines hold code: not blank, not inside or wholly a comment. */
export function codeLines(text) {
    const lines = text.split('\n');
    const code = [];
    let inBlock = false;
    for (const line of lines) {
        let rest = line;
        let has = false;
        while (rest.length) {
            if (inBlock) {
                const end = rest.indexOf('*/');
                if (end < 0) { rest = ''; break; }
                rest = rest.slice(end + 2);
                inBlock = false;
                continue;
            }
            const t = rest.trimStart();
            if (!t) break;
            if (t.startsWith('//')) break;
            if (t.startsWith('/*')) {
                inBlock = true;
                rest = t.slice(2);
                continue;
            }
            has = true;
            // Code on the line; a comment opened after it is not looked for
            // inside strings, which none of these files has.
            const open = t.indexOf('/*');
            if (open >= 0 && t.indexOf('*/', open + 2) < 0) inBlock = true;
            break;
        }
        code.push(has);
    }
    return code;
}

/* Every script node ran, by URL, with its ranges; one source may have several. */
function load(dir) {
    const byUrl = new Map();
    for (const f of readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        const data = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        for (const script of data.result ?? []) {
            const url = script.url.replace(/\?.*$/, '');
            if (!url.startsWith('file:')) continue;
            const ranges = script.functions.flatMap((fn) => fn.ranges);
            if (!byUrl.has(url)) byUrl.set(url, []);
            byUrl.get(url).push(ranges);
        }
    }
    return byUrl;
}

/* For each line of `text`, true/false (covered or not) under each run's ranges, merged. */
function linesCovered(text, runs) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
    const covered = new Array(starts.length).fill(false);
    for (const ranges of runs) {
        const zeros = ranges.filter((r) => r.count === 0);
        for (let l = 0; l < starts.length; l++) {
            if (covered[l]) continue;
            const end = l + 1 < starts.length ? starts[l + 1] - 1 : text.length;
            const line = text.slice(starts[l], end);
            const a = starts[l] + (line.length - line.trimStart().length);
            const b = starts[l] + line.trimEnd().length;
            if (b <= a) continue;
            if (!zeros.some((r) => r.startOffset <= a && r.endOffset >= b)) covered[l] = true;
        }
    }
    return covered;
}

/*
 * A JavaScript token stream, enough for these files: comments and
 * whitespace dropped, strings by their contents (the link reprints them in
 * double quotes), numbers by their value (0xffffffff comes out 4294967295).
 * Each token keeps its offset.
 */
function tokens(text) {
    const out = [];
    const regexAfter = new Set(['(', ',', '=', ':', '[', '!', '&&', '||', '?', '{', '}', ';', 'return', '=>']);
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (/\s/.test(c)) { i++; continue; }
        if (text.startsWith('//', i)) { i = text.indexOf('\n', i); if (i < 0) break; continue; }
        if (text.startsWith('/*', i)) { i = text.indexOf('*/', i + 2) + 2; continue; }
        const at = i;
        if (c === '"' || c === "'" || c === '`') {
            let j = i + 1;
            while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
            out.push({ t: 's:' + text.slice(i + 1, j).replace(/\\(.)/g, '$1'), at });
            i = j + 1;
            continue;
        }
        if (c === '/' && (!out.length || regexAfter.has(out.at(-1).t))) {
            let j = i + 1;
            let cls = false;
            while (j < text.length && (text[j] !== '/' || cls)) {
                if (text[j] === '\\') j++;
                else if (text[j] === '[') cls = true;
                else if (text[j] === ']') cls = false;
                j++;
            }
            j++;
            while (/[a-z]/.test(text[j] ?? '')) j++;
            out.push({ t: 'r:' + text.slice(i, j), at });
            i = j;
            continue;
        }
        const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(i, i + 200));
        if (word) { out.push({ t: word[0], at }); i += word[0].length; continue; }
        const num = /^(0[xX][0-9a-fA-F]+|0[oO][0-7]+|\d[\d_]*(\.\d+)?([eE][-+]?\d+)?)/.exec(text.slice(i, i + 40));
        if (num) { out.push({ t: 'n:' + Number(num[0].replace(/_/g, '')), at }); i += num[0].length; continue; }
        const punct = /^(>>>=|===|!==|\.\.\.|>>>|<<=|>>=|\*\*|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\+\+|--|\+=|-=|\*=|\/=|\|=|&=|\^=|<<|>>)/.exec(text.slice(i, i + 4));
        const p = punct ? punct[0] : c;
        out.push({ t: p, at });
        i += p.length;
    }
    return out;
}

/* The longest common subsequence of two token lists: for each of `a`, the index in `b` it matched, or -1. */
function align(a, b) {
    const n = a.length, m = b.length;
    const dp = new Array(n + 1);
    for (let i = 0; i <= n; i++) dp[i] = new Uint16Array(m + 1);
    for (let i = n - 1; i >= 0; i--) {
        const row = dp[i], next = dp[i + 1];
        for (let j = m - 1; j >= 0; j--) {
            row[j] = a[i].t === b[j].t ? next[j + 1] + 1 : Math.max(next[j], row[j + 1]);
        }
    }
    const match = new Array(n).fill(-1);
    for (let i = 0, j = 0; i < n && j < m; ) {
        if (a[i].t === b[j].t) { match[i] = j; i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
    }
    return match;
}

/*
 * Where a library's symbols are in a generated file: `$NAME` became
 * `var NAME = ...;`, a plain `name` became `var _name = ...;`, each up to
 * the `;` that closes it at depth 0.
 */
function generatedBlocks(srcText, genText) {
    const keys = [...srcText.matchAll(/^ {4}(\$?[A-Za-z_]\w*):/gm)].map((m) => m[1]).filter((k) => !k.includes('__'));
    const blocks = [];
    for (const key of keys) {
        const name = key.startsWith('$') ? key.slice(1) : `_${key}`;
        const at = genText.search(new RegExp(`^var ${name.replace('$', '\\$')} = `, 'm'));
        if (at < 0) continue;
        const toks = tokens(genText.slice(at, at + 200000));
        let depth = 0;
        let k = 0;
        for (; k < toks.length; k++) {
            const t = toks[k].t;
            if (t === '{' || t === '(' || t === '[') depth++;
            else if (t === '}' || t === ')' || t === ']') depth--;
            else if (t === ';' && depth === 0) break;
        }
        blocks.push(...toks.slice(0, k + 1).map((x) => ({ t: x.t, at: x.at + at })));
    }
    return blocks;
}

/*
 * A library source's lines against one generated file: the tokens of the
 * source (from `addToLibrary({` on, with its {{{ }}} macros left out) are
 * aligned with those of its symbols in the generated file, and a line is
 * covered there when one of its tokens that matched is outside every
 * zero-count range. Null for a line none of whose tokens matched.
 */
function libraryLines(srcText, genText, genRuns) {
    const masked = srcText.replace(/\{\{\{[^}]*\}\}\}/g, (m) => ' '.repeat(m.length));
    const body = masked.indexOf('addToLibrary(');
    const src = tokens(masked).filter((x) => x.at > body + 'addToLibrary('.length);
    const gen = generatedBlocks(masked, genText);
    const match = align(src, gen);
    const lineOf = (() => {
        const starts = [0];
        for (let i = 0; i < srcText.length; i++) if (srcText[i] === '\n') starts.push(i + 1);
        return (off) => {
            let lo = 0, hi = starts.length - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (starts[mid] <= off) lo = mid; else hi = mid - 1;
            }
            return lo;
        };
    })();
    const zeros = genRuns.map((ranges) => ranges.filter((r) => r.count === 0));
    const result = new Map(); // line -> covered
    src.forEach((tok, i) => {
        if (match[i] < 0) return;
        const off = gen[match[i]].at;
        const line = lineOf(tok.at);
        const covered = genRuns.length > 0 && zeros.some((z) => !z.some((r) => r.startOffset <= off && r.endOffset > off));
        result.set(line, (result.get(line) ?? false) || covered);
    });
    return result;
}

const runs = load(dir);
const report = [];
const urlOf = (rel) => new URL(rel, `file://${root}`).href;

for (const rel of OWN) {
    const text = readFileSync(join(root, rel), 'utf8');
    const code = codeLines(text);
    const cov = linesCovered(text, runs.get(urlOf(rel)) ?? []);
    const lines = code.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    report.push({ file: rel, total: lines.length, missed: lines.filter((i) => !cov[i]).map((i) => i + 1) });
}

const generated = GENERATED.map((rel) => {
    let text = null;
    try { text = readFileSync(rel, 'utf8'); } catch { /* not built */ }
    return { rel, text, runs: runs.get(urlOf(rel)) ?? [] };
}).filter((g) => g.text);

for (const rel of LIBS) {
    const text = readFileSync(join(root, rel), 'utf8');
    const code = codeLines(text);
    const lines = code.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    // Covered in either binary counts; a line found in neither is unmapped.
    const covered = new Map();
    for (const g of generated) {
        for (const [line, cov] of libraryLines(text, g.text, g.runs)) covered.set(line, (covered.get(line) ?? false) || cov);
    }
    report.push({
        file: rel,
        // Lines none of whose tokens are in the build are its settings
        // (`fd_sync__async: false`, the `__deps`) and the wrapper, not code
        // that runs; they are listed, and left out of the count.
        total: lines.filter((i) => covered.has(i)).length,
        missed: lines.filter((i) => covered.has(i) && !covered.get(i)).map((i) => i + 1),
        unmapped: lines.filter((i) => !covered.has(i)).map((i) => i + 1),
    });
}

let total = 0;
let missed = 0;
console.log('line coverage of the worker\'s own JavaScript\n');
for (const r of report) {
    total += r.total;
    missed += r.missed.length;
    const pct = r.total ? (100 * (r.total - r.missed.length)) / r.total : 100;
    console.log(`  ${r.file.padEnd(22)} ${pct.toFixed(1).padStart(6)} %  ${String(r.total - r.missed.length).padStart(4)}/${r.total}`);
    if (r.unmapped?.length) console.log(`    not found in the build: ${ranges(r.unmapped)}`);
    if (listLines && r.missed.length) console.log(`    uncovered: ${ranges(r.missed)}`);
}
const pct = (100 * (total - missed)) / total;
console.log(`  ${'all'.padEnd(22)} ${pct.toFixed(1).padStart(6)} %  ${String(total - missed).padStart(4)}/${total}`);
if (min !== null && pct < min) {
    console.log(`\nbelow ${min} %`);
    process.exit(1);
}

function ranges(nums) {
    const out = [];
    for (let i = 0; i < nums.length; i++) {
        let j = i;
        while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
        out.push(i === j ? `${nums[i]}` : `${nums[i]}-${nums[j]}`);
        i = j;
    }
    return out.join(' ');
}
