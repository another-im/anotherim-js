/**
 * The colours of a ``` block whose fence names a language (issue #256): the
 * block's text cut into pieces, each with one of six kinds or none. A chunk
 * of its own, fetched by code-highlight.ts when the first such block comes
 * into view.
 *
 * Our own few rules a language, not Prism or highlight.js: a message's text
 * is anyone's, and on 20 KB of crafted text (a word of 20,000 letters is
 * enough) each spends a second or two on a desk, more on a phone, which
 * nothing can stop on the page's thread. Here every rule that opens also
 * consumes what it read (a string or a comment never closed runs to the
 * line's or the text's end), or is bounded, so a text costs time in
 * proportion to its length whatever is in it (test/code-tokens.test.ts).
 * A wrong guess costs a colour, never a character: the pieces joined are
 * the text.
 */

export type CodeKind = 'comment' | 'keyword' | 'string' | 'number' | 'name' | 'key';
/** A piece of the text and its kind, '' for plain. */
export type CodePiece = readonly [kind: CodeKind | '', text: string];

/** What a rule gives: a kind, '' for "read, not coloured", or the rules for the inside of what it matched. */
type Kind = CodeKind | '' | Rules;

interface Rules {
    re: RegExp;
    kinds: Kind[];
    /** Decides a word's kind by itself, after `re` took the whole of it. */
    word: (word: string, next: string) => CodeKind | '';
}

const WORD = String.raw`[\p{L}_$][\p{L}\p{N}_$]*`;
const NUMBER = String.raw`(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][-+]?\d+)?)\w*`;
const SLASHES = String.raw`\/\/.*|\/\*[^]*?(?:\*\/|(?![^]))`;
/** A quoted string with `\` escapes, read to its end, or to `stop` (a line's end) or the text's when never closed. */
const quoted = (q: string, stop = '\\n') => String.raw`${q}[^${q}\\${stop}]*(?:\\[^][^${q}\\${stop}]*)*${q}?`;
const DOUBLE = quoted('"');
const SINGLE = quoted("'");
const words = (list: string) => new Set(list.split(' '));
const NONE = () => '' as const;

/**
 * The rules in order, the first that fits taken. Each is one group of the
 * whole expression, so none may have a capturing group of its own.
 */
function rules(list: Array<[Kind, string]>, word: Rules['word'] = NONE, wordRe = WORD): Rules {
    return { re: new RegExp([...list.map(([, re]) => `(${re})`), `(?:${wordRe})`].join('|'), 'gmu'), kinds: list.map(([k]) => k), word };
}

/** A programming language's words: its keywords, its constants, a name before `(`, a type by its capital. */
function code(keywords: string, constants: string, macro = false): Rules['word'] {
    const kw = words(keywords);
    const lit = words(constants);
    return (w, next) => (kw.has(w) ? 'keyword' : lit.has(w) ? 'number' : next === '(' || (macro && next === '!') || /^\p{Lu}/u.test(w) ? 'name' : '');
}

const JS_WORDS =
    'as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield';
const TS_WORDS = `${JS_WORDS} abstract any asserts boolean declare enum implements infer interface is keyof namespace never number object private protected public readonly satisfies string symbol type unknown`;
const JS_CONSTANTS = 'true false null undefined NaN Infinity';

const js = (keywords: string) =>
    rules(
        [
            ['comment', SLASHES],
            ['string', `${DOUBLE}|${SINGLE}|${quoted('`', '')}`],
            // A regular expression after what a value may follow, on one line and not long.
            [rules([['string', String.raw`\/[^]*`]]), String.raw`[=(,:!&|?[{;]\s?\/(?![*\/\s])(?:[^\\\/\n[]|\\.|\[(?:[^\]\\\n]|\\.){0,40}\]){1,200}\/[a-z]*`],
            ['name', String.raw`@[\w.]+`],
            ['number', NUMBER],
        ],
        code(keywords, JS_CONSTANTS),
    );

const PYTHON = () =>
    rules(
        [
            ['comment', '#.*'],
            ['string', String.raw`[rRbBfFuU]{0,2}(?:"""[^]*?(?:"""|(?![^]))|'''[^]*?(?:'''|(?![^]))|${DOUBLE}|${SINGLE})`],
            ['name', String.raw`@[\w.]+`],
            ['number', NUMBER],
        ],
        code(
            'and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield',
            'True False None',
        ),
    );

const RUST = () =>
    rules(
        [
            ['comment', SLASHES],
            ['string', String.raw`b?r"[^"]*"?|b?r#"[^]*?(?:"#|(?![^]))|b?r##"[^]*?(?:"##|(?![^]))|b?${quoted('"', '')}|b?'(?:[^'\\\n]|\\[^\n][^'\n]{0,9})'`],
            ['key', String.raw`'[a-z_]\w*|#!?\[[^\]\n]*\]?`],
            ['number', NUMBER],
        ],
        code(
            'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self static struct super trait type unsafe use where while bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64',
            'true false',
            true,
        ),
    );

const GO = () =>
    rules(
        [
            ['comment', SLASHES],
            ['string', `${DOUBLE}|${SINGLE}|\`[^\`]*\`?`],
            ['number', NUMBER],
        ],
        code(
            'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var any bool byte error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr',
            'true false nil iota',
        ),
    );

const SQL_WORDS = words(
    'add all alter and any as asc begin between by cascade case check collate column commit constraint create cross database default delete desc distinct drop else end except exists explain foreign from full grant group having if in index inner insert intersect into is join key left like limit natural not offset on or order outer over partition primary references replace returning revoke right rollback select set table then to transaction trigger truncate union unique update using values view when where with bigint binary blob boolean char date datetime decimal double float int integer json jsonb numeric real serial smallint text time timestamp uuid varchar',
);
const SQL = () =>
    rules(
        [
            ['comment', String.raw`--.*|\/\*[^]*?(?:\*\/|(?![^]))`],
            ['string', `'[^']*'?`],
            ['key', String.raw`"[^"\n]*"?` + '|`[^`\\n]*`?'],
            ['number', NUMBER],
        ],
        (w, next) => {
            const lower = w.toLowerCase();
            return SQL_WORDS.has(lower) ? 'keyword' : lower === 'null' || lower === 'true' || lower === 'false' ? 'number' : next === '(' ? 'name' : '';
        },
    );

const SH_WORDS = words(
    'if then else elif fi for while until do done case esac in function select time return exit break continue local export readonly declare unset set shift source alias eval exec trap',
);
const SH_COMMANDS = words('cd echo printf read test sudo');
// A shell's word runs to the next space or quote, so `a#b` and `if.sh` are each one word, no comment and no keyword.
const SH = () =>
    rules(
        [
            ['comment', '#.*'],
            ['string', `${quoted('"', '')}|'[^']*'?`],
            ['key', String.raw`\$(?:\w+|[#?@*!$-]|\{[^}\n]*\}?)|[A-Za-z_]\w*\+?=`],
            ['number', String.raw`--?[A-Za-z][\w-]*|\d+(?![^\s;|&()<>])`],
            ['', String.raw`\\[^]`],
        ],
        (w) => (SH_WORDS.has(w) ? 'keyword' : SH_COMMANDS.has(w) ? 'name' : ''),
        String.raw`[^\s'"\x60$|&;()<>\\#][^\s'"\x60$|&;()<>\\]*`,
    );

const JSON_ = () =>
    rules(
        [
            ['comment', SLASHES],
            ['key', String.raw`"(?:[^"\\\n]|\\.)*"(?=\s*:)`],
            ['string', DOUBLE],
            ['number', `-?${NUMBER}`],
        ],
        code('', 'true false null'),
    );

// A key is looked for at every line's start, and `^` takes a lone \r, U+2028 and U+2029 for a line's end too: so must the
// classes that read on from there, or a text of 10,000 such lines is read to its end from each.
const YAML = () =>
    rules(
        [
            ['key', String.raw`^[ \t]*(?:-[ \t]+)*(?:"[^"\n\r\u2028\u2029]*"|'[^'\n\r\u2028\u2029]*'|[^\s#:'"[\]{}&*!|>%@\x60,-][^\n\r\u2028\u2029:#]*):(?=\s|(?![^]))`],
            ['comment', String.raw`#.*|^(?:---|\.\.\.)$`],
            ['string', `${DOUBLE}|'[^'\n]*'?`],
            ['name', String.raw`[&*!][^\s,\[\]{}]+`],
        ],
        (w) => (/^(?:true|false|null|yes|no|on|off|~|[-+]?\d[\d_.:]*(?:e[-+]?\d+)?)$/i.test(w) ? 'number' : ''),
        String.raw`[^\s"'#,\[\]{}&*!][^\s,\[\]{}]*`,
    );

const XML = () => {
    const tag = rules([
        ['string', `"[^"]*"?|'[^']*'?`],
        ['name', String.raw`^<\/?[^\s<>"'\/]+|\/?>$`],
        ['key', String.raw`[^\s<>"'=\/]+`],
    ]);
    return rules([
        ['comment', String.raw`<!--[^]*?(?:-->|(?![^]))`],
        ['string', String.raw`<!\[CDATA\[[^]*?(?:\]\]>|(?![^]))`],
        ['keyword', String.raw`<[!?][^>]*>?`],
        [tag, String.raw`<\/?[\p{L}_][^<>"']*(?:(?:"[^"]*"?|'[^']*'?)[^<>"']*)*>?`],
        ['number', String.raw`&#?\w{1,32};`],
    ]);
};

const DIFF = () =>
    rules([
        // The two lines that name the files, together: alone, `--- x` is the line `-- x` taken out.
        ['comment', String.raw`^--- .*\r?\n\+\+\+ .*`],
        ['comment', String.raw`^(?:diff|index|new file|deleted file|old mode|new mode|similarity|rename) .*`],
        ['name', '^@@.*'],
        ['string', String.raw`^\+.*`],
        ['keyword', '^-.*'],
    ], NONE, '^.+');

const MAKE: Record<string, () => Rules> = {
    bash: SH,
    json: JSON_,
    python: PYTHON,
    js: () => js(JS_WORDS),
    ts: () => js(TS_WORDS),
    rust: RUST,
    go: GO,
    sql: SQL,
    xml: XML,
    yaml: YAML,
    diff: DIFF,
};
const made = new Map<string, Rules>();

function run(text: string, { re, kinds, word }: Rules, out: Array<[CodeKind | '', string]>): void {
    const put = (kind: CodeKind | '', piece: string) => {
        const last = out[out.length - 1];
        if (last && last[0] === kind) last[1] += piece;
        else if (piece) out.push([kind, piece]);
    };
    let at = 0;
    // One expression serves its language and is never used inside itself, so its place in the text is this loop's.
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        const [whole] = m;
        if (!whole) {
            re.lastIndex++;
            continue;
        }
        if (m.index > at) put('', text.slice(at, m.index));
        at = m.index + whole.length;
        const i = kinds.findIndex((_, n) => m[n + 1] !== undefined);
        const kind = i < 0 ? word(whole, text[at] ?? '') : kinds[i]!;
        if (typeof kind === 'string') put(kind, whole);
        else run(whole, kind, out);
    }
    if (at < text.length) put('', text.slice(at));
}

/** The text's pieces in `lang`, a name code-highlight.ts `codeLang` gives; joined they are the text. */
export function codePieces(lang: string, text: string): CodePiece[] {
    let r = made.get(lang);
    if (!r) made.set(lang, (r = MAKE[lang]!()));
    const out: Array<[CodeKind | '', string]> = [];
    run(text, r, out);
    return out;
}
