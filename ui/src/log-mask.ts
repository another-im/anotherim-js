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
 * The time goes by the text's length alone, whatever is in it: a contact's
 * words are. A chain that is no code is not walked again from its next group,
 * nor a line looked through again for its next run (`Scan`).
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
const SIGN = /(?:^|[^A-Za-z])ox(?![A-Za-z])|openpgp|back(?:ed)?_?up|restore|sync|(?:^|[^A-Za-z])code(?![A-Za-z])|passphrase|secret_(?:en|de)crypt|takesecret|keyfrom/gi;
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

const LETTER = /[A-Za-z]/;
const oneCase = (s: string) => !/[a-z]/.test(s) || !/[A-Z]/.test(s);

/**
 * The groups from `s` on, joined by a dash, or by a dash or a space (then of
 * one case), and where the last one ends. A chain begun before `next` is the
 * end of this one: where this is no code, neither is that.
 */
function chain(text: string, s: number, spaces: boolean): { groups: string[]; end: number; next: number } {
    const groups: string[] = [];
    let next = s;
    let lower = false;
    let upper = false;
    for (let i = s, end = s; ; ) {
        const g = text.slice(i, i + 4);
        lower ||= /[a-z]/.test(g);
        upper ||= /[A-Z]/.test(g);
        if (spaces && lower && upper && groups.length) return { groups, end, next };
        groups.push(g);
        // From a later group the chain is this one's end; past the last letter it may go on in the other case.
        if (!lower && !upper) next = i;
        else if (LETTER.test(g)) next = i + 1;
        end = i + 4;
        // The second and later: a longer run is the last one's.
        if (i > s && at(RUN_AT, text, i) > end) return { groups, end, next };
        i = at(DASHED, text, end);
        if (i < 0 && spaces) i = at(SPACED, text, end);
        const e = i < 0 ? -1 : at(RUN_AT, text, i);
        if (e < i + 4 || (spaces && e > i + 4)) return { groups, end, next };
    }
}

/** One reading of a text, from its start to its end. */
class Scan {
    /** What begins before these begins no chain that is a code: one walked already had it. */
    #noDashed = 0;
    #noSpaced = 0;
    /** Where the line last looked at begins and ends, and the first word of a backup from there on. */
    #from = 0;
    #to = -1;
    #sign = -1;

    constructor(readonly text: string) {}

    /** Whether the line or lines `s` to `e` stands in speak of a backup. */
    #signed(s: number, e: number): boolean {
        const text = this.text;
        const lineEnd = (i: number) => {
            const to = text.indexOf('\n', i);
            return to < 0 ? text.length : to;
        };
        if (this.#to < 0) this.#to = lineEnd(0);
        while (this.#to < s) this.#to = lineEnd((this.#from = this.#to + 1));
        // The word's own neighbour with it (SIGN).
        const from = Math.max(this.#from, s - LINE);
        if (this.#sign < from) {
            SIGN.lastIndex = Math.max(0, from - 1);
            for (let m = SIGN.exec(text); ; m = SIGN.exec(text)) {
                this.#sign = m ? m.index + (/^[^A-Za-z]/.test(m[0]) ? 1 : 0) : Infinity;
                if (this.#sign >= from) break;
            }
        }
        return this.#sign < Math.min(e > this.#to ? lineEnd(e) : this.#to, e + LINE);
    }

    /** What the run `s` to `e` begins or is: a code to mask, or a fingerprint to step over; null for neither. */
    codeAt(s: number, e: number): { from: number; to: number; code: boolean } | null {
        const text = this.text;
        const own = s + pastEscape(text, s);
        if (e - 4 >= this.#noDashed) {
            // Joined by dashes: whatever stands glued to the first group.
            const { groups, end, next } = chain(text, e - 4, false);
            const all = groups.join('');
            if (groups.length >= GROUPS) {
                if (LETTER.test(all)) return { from: e - 4, to: end, code: !fingerprint(groups) };
                this.#noDashed = next;
            }
            // Cut short: whole groups, a part of the next, an ellipsis.
            if (e - own === 4 && groups.length > 1 && groups.length < GROUPS && LETTER.test(all) && oneCase(all) && text[own - 1] !== '-') {
                const part = at(DASHED, text, end);
                const to = part < 0 ? end : Math.max(part, at(RUN_AT, text, part));
                if (at(ELLIPSIS, text, to) >= 0 && (!/[a-z]/.test(all) || this.#signed(own, to))) return { from: own, to, code: true };
            }
        }
        if (e - own === 4 && own >= this.#noSpaced) {
            const { groups, end, next } = chain(text, own, true);
            const all = groups.join('');
            if (groups.length >= GROUPS && LETTER.test(all)) {
                if (fingerprint(groups)) return { from: own, to: end, code: false };
                if (!/[a-z]/.test(all) || (/\d/.test(all) && this.#signed(own, end))) return { from: own, to: end, code: true };
            }
            this.#noSpaced = next;
        }
        if (e - own === 24) {
            const run = text.slice(own, e);
            if (!LETTER.test(run) || /[_+/=-]/.test(text[e] ?? '')) return null;
            const named = NAMED.test(text.slice(Math.max(0, own - 48), own));
            const glued = own === s && /[_+/-]/.test(text[s - 1] ?? '');
            if (named || (!glued && oneCase(run) && !/[0oO]|^[\da-fA-F]+$/.test(run) && this.#signed(own, e))) return { from: own, to: e, code: true };
        }
        return null;
    }
}

/** `text` with every backup code in it replaced by `CODE_MARK`; what is no string as it is. */
export function maskCodes(text: string): string {
    if (typeof text !== 'string') return text;
    const scan = new Scan(text);
    let out = '';
    let done = 0;
    RUN.lastIndex = 0;
    for (let m = RUN.exec(text); m; m = RUN.exec(text)) {
        const e = m.index + m[0].length;
        if (m[0].length < 4) continue;
        const found = scan.codeAt(m.index, e);
        if (!found) continue;
        RUN.lastIndex = found.to;
        if (!found.code) continue;
        out += text.slice(done, found.from) + CODE_MARK;
        done = found.to;
    }
    return done ? out + text.slice(done) : text;
}

/** How deep a frame's value is read; nothing of the backend's is near it. */
const DEEP = 32;

/** `maskCodes` over every string in a value of a frame. */
export function maskCodesIn<T>(value: T, deep = 0): T {
    if (typeof value === 'string') return maskCodes(value) as T;
    if (!value || typeof value !== 'object') return value;
    if (deep >= DEEP) return CODE_MARK as T;
    if (Array.isArray(value)) return value.map((v) => maskCodesIn(v, deep + 1)) as T;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskCodesIn(v, deep + 1)])) as T;
}
