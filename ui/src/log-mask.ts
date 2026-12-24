/**
 * A backup code (XEP-0373 5.4: six groups of four, `ABCD-…`) in any text a
 * person may open, copy or send: `CODE_MARK` in its place. Every text of the
 * backend passes here as it comes in (protocol/backend.ts, `logRead`), every
 * line of the page's as it goes into the log (`logWrite`), and a log again
 * as it goes out, for the lines an older build wrote.
 *
 * What is a code:
 * - six groups of four joined by a dash, or more, in either case, with spaces
 *   or line breaks about the dash, the dash or the break written plain or
 *   as JSON, Tcl or a URL escapes it;
 * - the same with only spaces between, in capitals, or in small letters
 *   with a digit where the line speaks of a backup;
 * - the start of one that an ellipsis cuts short, from two whole groups;
 * - 24 characters in a row after `code` or `passphrase`, or of the code's
 *   own alphabet (no 0, no O; not all of them hex digits, as an id's) in a
 *   line that speaks of a backup.
 * Never one with no letter in it, nor eight groups and more of hex digits: a
 * fingerprint.
 *
 * The same rules in src-tauri/src/log_mask.rs and LogMask.kt; all three are
 * tested on ui/test/log-mask-cases.json.
 */
export const CODE_MARK = '[code]';

const GROUPS = 6;
const SPACE = String.raw`(?:[ \t\r\n\u00a0+]|\\{1,8}(?:[nrt \n]|u00(?:20|09|0[aA]|0[dD]|[aA]0))|%(?:25){0,3}(?:20|09|0[aAdD]))`;
const DASH = String.raw`(?:\\{0,8}[-\u2010-\u2015\u2212]|\\{1,8}(?:u002[dD]|u201[0-5]|x2[dD])|%(?:25){0,3}2[dD]|%[eE]2%80%9[0-5])`;
const DASHED = new RegExp(`${SPACE}{0,12}${DASH}${SPACE}{0,12}`, 'y');
const SPACED = new RegExp(`${SPACE}{1,12}`, 'y');
const RUN = /[0-9A-Za-z]+/g;
const RUN_AT = /[0-9A-Za-z]+/y;
const ELLIPSIS = /\.\.\.|\u2026|\\{1,8}u2026/y;
/** A word of the line by which a bare run in it may be a code. */
const SIGN = /(?:^|[^A-Za-z])ox(?![A-Za-z])|openpgp|back(?:ed)?_?up|restore|sync|(?:^|[^A-Za-z])code(?![A-Za-z])|passphrase|secret_(?:en|de)crypt|takesecret|keyfrom/i;
/** `code` or `passphrase` and what stands between a name and its value. */
const NAMED = /(?:code|passphrase)(?:["'{}[(:=> \t\r\n]|\\{1,8}(?:[nrt"'{ ]|u00[0-9a-fA-F]{2})|%(?:25){0,3}[0-9a-fA-F]{2}){1,16}$/i;
/** How far a line is looked at about a run, each way. */
const LINE = 4096;

const at = (re: RegExp, text: string, i: number): number => {
    re.lastIndex = i;
    return re.test(text) ? re.lastIndex : -1;
};

/** Where the run that begins at `s` begins once an escape's own letters are off it (`\nABCD`, `%20ABCD`, `\u0022ABCD`). */
function pastEscape(text: string, s: number): number {
    const before = text[s - 1];
    if (before === '%') return /^(?:25){0,3}[0-9a-fA-F]{2}/.exec(text.slice(s, s + 8))?.[0].length ?? 0;
    if (before !== '\\') return 0;
    return /^(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[nrt])/.exec(text.slice(s, s + 5))?.[0].length ?? 0;
}

/** A fingerprint in groups of four: eight and more in a row of hex digits, and little else about them. */
function fingerprint(groups: readonly string[]): boolean {
    let row = 0;
    let most = 0;
    let other = 0;
    for (const g of groups) {
        row = /^[0-9a-fA-F]{4}$/.test(g) ? row + 1 : 0;
        if (!row) other++;
        most = Math.max(most, row);
    }
    return most >= 8 && other <= 3;
}

/** Whether the line or lines `s` to `e` stands in speak of a backup. */
function signed(text: string, s: number, e: number): boolean {
    const from = text.lastIndexOf('\n', s - 1) + 1;
    const to = text.indexOf('\n', e);
    return SIGN.test(text.slice(Math.max(from, s - LINE), Math.min(to < 0 ? text.length : to, e + LINE)));
}

const LETTER = /[A-Za-z]/;
const oneCase = (s: string) => !/[a-z]/.test(s) || !/[A-Z]/.test(s);

/** The groups from `s` on, joined by a dash, or by a dash or a space (then of one case); where each ends. */
function chain(text: string, s: number, spaces: boolean): { groups: string[]; ends: number[] } {
    const groups = [text.slice(s, s + 4)];
    const ends = [s + 4];
    for (let end = s + 4; ; ) {
        let i = at(DASHED, text, end);
        if (i < 0 && spaces) i = at(SPACED, text, end);
        if (i < 0) break;
        const e = at(RUN_AT, text, i);
        if (e < i + 4 || (spaces && e > i + 4)) break;
        const g = text.slice(i, i + 4);
        if (spaces && !oneCase(groups.join('') + g)) break;
        end = i + 4;
        groups.push(g);
        ends.push(end);
        if (e > end) break;
    }
    return { groups, ends };
}

/** What the run `s` to `e` begins or is: a code to mask, or a fingerprint to step over; null for neither. */
function codeAt(text: string, s: number, e: number): { from: number; to: number; code: boolean } | null {
    const own = s + pastEscape(text, s);
    // Joined by dashes: whatever stands glued to the first group.
    const dashed = chain(text, e - 4, false);
    const all = dashed.groups.join('');
    let to = dashed.ends.at(-1)!;
    if (dashed.groups.length >= GROUPS && LETTER.test(all)) return { from: e - 4, to, code: !fingerprint(dashed.groups) };
    if (e - own === 4) {
        // Cut short: whole groups, a part of the next, an ellipsis.
        if (dashed.groups.length > 1 && LETTER.test(all) && oneCase(all) && text[own - 1] !== '-') {
            const next = at(DASHED, text, to);
            if (next >= 0) to = Math.max(next, at(RUN_AT, text, next));
            if (at(ELLIPSIS, text, to) >= 0 && (!/[a-z]/.test(all) || signed(text, own, to))) return { from: own, to, code: true };
        }
        const spaced = chain(text, own, true);
        const some = spaced.groups.join('');
        const end = spaced.ends.at(-1)!;
        if (spaced.groups.length >= GROUPS && LETTER.test(some)) {
            if (fingerprint(spaced.groups)) return { from: own, to: end, code: false };
            if (!/[a-z]/.test(some) || (/\d/.test(some) && signed(text, own, end))) return { from: own, to: end, code: true };
        }
    }
    if (e - own === 24) {
        const run = text.slice(own, e);
        if (!LETTER.test(run) || /[_+/=-]/.test(text[e] ?? '')) return null;
        const named = NAMED.test(text.slice(Math.max(0, own - 48), own));
        const glued = own === s && /[_+/-]/.test(text[s - 1] ?? '');
        if (named || (!glued && oneCase(run) && !/[0oO]|^[\da-fA-F]+$/.test(run) && signed(text, own, e))) return { from: own, to: e, code: true };
    }
    return null;
}

/** `text` with every backup code in it replaced by `CODE_MARK`. */
export function maskCodes(text: string): string {
    let out = '';
    let done = 0;
    RUN.lastIndex = 0;
    for (let m = RUN.exec(text); m; m = RUN.exec(text)) {
        const e = m.index + m[0].length;
        if (m[0].length < 4) continue;
        const found = codeAt(text, m.index, e);
        if (!found) continue;
        RUN.lastIndex = found.to;
        if (!found.code) continue;
        out += text.slice(done, found.from) + CODE_MARK;
        done = found.to;
    }
    return done ? out + text.slice(done) : text;
}

/** `maskCodes` over every string in a value of a frame. */
export function maskCodesIn<T>(value: T): T {
    if (typeof value === 'string') return maskCodes(value) as T;
    if (Array.isArray(value)) return value.map(maskCodesIn) as T;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskCodesIn(v)])) as T;
    return value;
}
