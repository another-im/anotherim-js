import { describe, expect, it } from 'vitest';
import { codePieces, type CodeKind } from '../src/views/code-tokens.js';

/*
 * Issue #256: a ``` block's text cut into coloured pieces. Whatever the
 * text, the pieces joined are it, and a crafted text takes no more time
 * than its length asks for: a message is anyone's.
 */

const LANGS = ['bash', 'json', 'python', 'js', 'ts', 'rust', 'go', 'sql', 'xml', 'yaml', 'diff'];

const joined = (lang: string, text: string) => codePieces(lang, text).map(([, t]) => t).join('');

/** The kind each of `words` was given, where it first stands. */
function kinds(lang: string, text: string, ...words: string[]): Array<CodeKind | ''> {
    const pieces = codePieces(lang, text);
    return words.map((w) => {
        const start = text.indexOf(w);
        let at = 0;
        for (const [kind, t] of pieces) {
            if (start < at + t.length) return kind;
            at += t.length;
        }
        throw new Error(`no ${w}`);
    });
}

describe('the colours of each language', () => {
    it('bash: keywords, strings, variables, options, comments; a # inside a word is none', () => {
        const text = '#!/bin/sh\nfor f in *.txt; do\n  FOO=1 grep -v "a b" $f a#b # why\ndone';
        expect(kinds('bash', text, '#!/bin', 'for', 'FOO', '-v', '"a b"', '$f', 'a#b', '# why', 'done')).toEqual(['comment', 'keyword', 'key', 'number', 'string', 'key', '', 'comment', 'keyword']);
    });
    it('json: a key is not a value', () => {
        expect(kinds('json', '{"a": "b", "n": -1.5e3, "t": true}', '"a"', '"b"', '-1.5e3', 'true')).toEqual(['key', 'string', 'number', 'number']);
    });
    it('python: a docstring over lines, a decorator, a call, a type', () => {
        const text = '@cache\ndef f(x):\n    """Two\n    lines"""\n    return Foo(x, None)  # done';
        expect(kinds('python', text, '@cache', 'def', 'f(', '"""Two', 'lines', 'return', 'Foo', 'None', '# done')).toEqual(['name', 'keyword', 'name', 'string', 'string', 'keyword', 'name', 'number', 'comment']);
    });
    it('js and ts: template strings, a regular expression and not a division, ts its own words', () => {
        const text = 'const a = `x\n${b}`; // c\nconst r = /[/"]+/g, q = a / 2 / b; interface X {}';
        expect(kinds('js', text, 'const', '`x', '// c', '/[/"]', '/ 2', '2', 'interface')).toEqual(['keyword', 'string', 'comment', 'string', '', 'number', '']);
        expect(kinds('ts', text, 'interface', 'X')).toEqual(['keyword', 'name']);
    });
    it('rust: a lifetime is not a character, raw strings, macros, attributes', () => {
        const text = '#[derive(Debug)]\nfn f<\'a>(s: &\'a str) { println!("{}", r#"a"b"#); let c = \'x\'; }';
        expect(kinds('rust', text, '#[derive', 'fn', "'a", 'println', '"{}"', 'r#', 'let', "'x'")).toEqual(['key', 'keyword', 'key', 'name', 'string', 'string', 'keyword', 'string']);
        expect(codePieces('rust', 'r#"a"b"# x')[0]).toEqual(['string', 'r#"a"b"#']);
    });
    it('go: raw strings, nil', () => {
        expect(kinds('go', 'func f() error { s := `a\n"b`; return nil }', 'func', 'error', '`a', 'return', 'nil')).toEqual(['keyword', 'keyword', 'string', 'keyword', 'number']);
    });
    it('sql: keywords in any case', () => {
        expect(kinds('sql', "Select count(*) FROM t -- all\nwhere a = 'it''s' or b is null", 'Select', 'count', 'FROM', '-- all', "'it''s'", 'null')).toEqual(['keyword', 'name', 'keyword', 'comment', 'string', 'number']);
    });
    it('xml: tags, attributes and their values; an apostrophe in the words is no string', () => {
        const text = '<?xml version="1.0"?><!-- c --><a href="x > y">don\'t &amp; stop</a><br/>';
        expect(kinds('xml', text, '<?xml', '<!--', '<a', 'href', '"x', "don't", '&amp;', 'stop', '</a>', '<br')).toEqual(['keyword', 'comment', 'name', 'key', 'string', '', 'number', '', 'name', 'name']);
    });
    it('yaml: keys, values, comments; a # inside a word is none', () => {
        const text = '- name: "x"\n  url: http://a/#b # c\n  on: true\n  n: 12\n  s: don\'t';
        expect(kinds('yaml', text, 'name', '"x"', 'http://a/#b', '# c', 'true', '12', "don't")).toEqual(['key', 'string', '', 'comment', 'number', 'number', '']);
    });
    it('diff: lines in and out, the places and the files', () => {
        expect(kinds('diff', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same', '---', '+++', '@@', '-old', '+new', ' same')).toEqual(['comment', 'comment', 'name', 'keyword', 'string', '']);
    });
    it('diff: a line out that starts with -- is a line out, not a file', () => {
        expect(kinds('diff', '@@ -1 +1 @@\n--- drop it\n+-- keep it', 'drop', 'keep')).toEqual(['keyword', 'string']);
    });
    it('words of other alphabets are whole words', () => {
        expect(kinds('js', 'какif = 1', 'как', 'if')).toEqual(['', '']);
    });
});

describe('any text', () => {
    const N = 20_000;
    const PARTS = [
        ' ', '\n', '\n  ', '\t', '\r\n', 'a', 'a ', 'a.', 'a,', 'a: ', '- ', '- a: ', '"', "'", '`', '\\', '\\"', '\\"\n', '"\\', '" ', "'\n", '""', '"""', "'''", '`${', '${', '$(', '$', '#', '# ',
        '/', '/a', '(/', '(/[', '(/[/', '(/a', '=/[a]', '(/\\', '[(/', '/*', '*/', '//', '--', '-', '+', '@', '@a', '@@', '<', '<a', '<a ', '<a b=', "<a b='", '<a "', '<!', '<!--', '<![CDATA[', '<?', '</', '>', '&', '&a', '&#', '!', '*a',
        '1', '1.', '1e', '1_', '0x', '-1', 'r#', 'r#"', 'r##"', 'b\'', "'a", "'\\", '#[', '#![', '{', '}', '[', ']', '(', ')', '=', ':', '|', ';', '😀', 'ж', '\u2028', 'a\u2028', 'a \u2029', 'a\r', '\0',
        'function ', 'async a', 'a=>(', 'a<', 'f"{', "f'{", '<<a\n', '"a":', '"a" ', '": ',
    ];
    it.each(LANGS)('%s: the pieces joined are the text, and a crafted one costs what its length does', (lang) => {
        let worst = 0;
        let which = '';
        for (const part of PARTS) {
            for (const text of [part.repeat(Math.ceil(N / part.length)).slice(0, N), `x "${part.repeat(40)}\n${' '.repeat(N / 2)}${part}`]) {
                const at = performance.now();
                const back = joined(lang, text);
                const took = performance.now() - at;
                if (took > worst) [worst, which] = [took, part];
                expect(back === text, `${lang} ${JSON.stringify(part)}`).toBe(true);
            }
        }
        // A few milliseconds each on a desk; a rule gone quadratic takes seconds.
        expect(worst, `${lang} ${JSON.stringify(which)}`).toBeLessThan(200);
    });
    it('random mixes of them too', () => {
        let seed = 7;
        const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
        for (let i = 0; i < 400; i++) {
            const text = Array.from({ length: 60 }, () => PARTS[rnd(PARTS.length)]).join('');
            const lang = LANGS[i % LANGS.length]!;
            expect(joined(lang, text)).toBe(text);
        }
    });
});
