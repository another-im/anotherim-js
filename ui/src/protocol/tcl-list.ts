/*
 * A Tcl list read as Tcl reads one (`lindex`, `dict get`): words split on
 * white space, a word in braces taken as it is (nested braces counted, a
 * backslash-newline left alone), a word in quotes or bare with its
 * backslash substitutions done. Only for values libtacky 1.2 wrote into
 * an account's settings (state/secret-carry.ts); null for one that is no
 * well-formed list.
 */

const SPACE = /[ \t\n\r\f\v]/;

const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

/** One backslash sequence at `s[i]` (the backslash): its text and where reading goes on. */
function backslash(s: string, i: number): [string, number] {
    const c = s[i + 1];
    if (c === undefined) return ['\\', i + 1];
    if (c in ESCAPES) return [ESCAPES[c]!, i + 2];
    if (c === '\n') {
        let j = i + 2;
        while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
        return [' ', j];
    }
    if (c === 'u' || c === 'x' || c === 'U') {
        const max = c === 'u' ? 4 : c === 'U' ? 8 : 2;
        let j = i + 2;
        while (j < s.length && j < i + 2 + max && /[0-9a-fA-F]/.test(s[j]!)) j++;
        if (j === i + 2) return [c, i + 2];
        return [String.fromCodePoint(parseInt(s.slice(i + 2, j), 16)), j];
    }
    if (/[0-7]/.test(c)) {
        let j = i + 1;
        while (j < s.length && j < i + 4 && /[0-7]/.test(s[j]!)) j++;
        return [String.fromCharCode(parseInt(s.slice(i + 1, j), 8) & 0xff), j];
    }
    return [c, i + 2];
}

export function tclList(s: string): string[] | null {
    const out: string[] = [];
    let i = 0;
    for (;;) {
        while (i < s.length && SPACE.test(s[i]!)) i++;
        if (i >= s.length) return out;
        if (s[i] === '{') {
            let depth = 1;
            let j = i + 1;
            for (; j < s.length && depth; j++) {
                if (s[j] === '\\') j++;
                else if (s[j] === '{') depth++;
                else if (s[j] === '}') depth--;
            }
            if (depth) return null;
            out.push(s.slice(i + 1, j - 1));
            i = j;
        } else if (s[i] === '"') {
            let word = '';
            let j = i + 1;
            while (j < s.length && s[j] !== '"') {
                if (s[j] === '\\') {
                    const [t, n] = backslash(s, j);
                    word += t;
                    j = n;
                } else word += s[j++];
            }
            if (j >= s.length) return null;
            out.push(word);
            i = j + 1;
        } else {
            let word = '';
            let j = i;
            while (j < s.length && !SPACE.test(s[j]!)) {
                if (s[j] === '\\') {
                    const [t, n] = backslash(s, j);
                    word += t;
                    j = n;
                } else word += s[j++];
            }
            out.push(word);
            i = j;
            continue;
        }
        // A braced or quoted word ends at white space or the end.
        if (i < s.length && !SPACE.test(s[i]!)) return null;
    }
}

/** A Tcl dict (an even list) as pairs; null for one that is not. */
export function tclDict(s: string): Array<[string, string]> | null {
    const l = tclList(s);
    if (!l || l.length % 2) return null;
    const out: Array<[string, string]> = [];
    for (let i = 0; i < l.length; i += 2) out.push([l[i]!, l[i + 1]!]);
    return out;
}
