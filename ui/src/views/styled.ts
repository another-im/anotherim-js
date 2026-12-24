import { css, html, nothing, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import type { StyledBlock, StyledRun, TextRange } from '../protocol/model.js';
import { codeLang, highlighted } from './code-highlight.js';
import { icon } from './icon.js';
import { cut, link, linkRanges, spanRanges, type LinkRange, type SpanLike } from './linkify.js';

/**
 * XEP-0393 message styling, drawn from the tree tacky sends as a row's
 * `styled` (another-tacky/lib/taco/modules/styling.tcl): the parser runs
 * once, in the backend, and every client renders the same blocks and runs.
 * Nothing here reads the body for directives.
 *
 * A run is a piece of one line with the spans over it, so each becomes a
 * `<span>` with one class per style -- nested spans accumulate classes, the
 * same picture as `markup.ts` gets from cutting the legacy offsets. A
 * directive character is its own run with `marker` set: the XEP recommends
 * it stays visible (§8), so it is dimmed (`.marker`), never dropped -- the
 * text a reader selects and copies is the text that was sent.
 *
 * A preformatted block is a `<pre>` in a frame with the language as a small
 * label; the fences are not in the text, the frame stands for them. A
 * quotation is a `<blockquote>` with a left rule, and its blocks are drawn
 * by the same function, so quotes nest as deep as the sender wrote them.
 *
 * A block has a Copy button (issue #256) when the caller gives `copy`: it
 * hands over the block's own text from the tree, the text the `<code>`
 * draws, with no fence, no language and nothing of the message around it.
 * The block takes the focus on a click (`tabindex=-1`, no tab stop), and
 * while it has it Ctrl+A (Cmd+A) picks the block's text alone (`preKey`);
 * Esc or a click elsewhere takes the focus and gives Ctrl+A back. Typing
 * and Ctrl+V (Cmd+V) still go to the message (chat-view's `#onStrayKey`).
 *
 * A block whose fence names a language we know is coloured once in view
 * (code-highlight.ts), the same words in spans, on the chat side's field
 * colour in either bubble so the six colours read whatever the accent.
 *
 * Addresses become links line by line (`styledLine`, over `linkify.ts`),
 * never inside a code span or a preformatted block: a URL in code is code.
 */

const STYLE_CLASS: Record<string, string> = {
    bold: 's-bold',
    italic: 's-italic',
    strike: 's-strike',
    mono: 's-mono',
};

/** The search's marks in each line's and block's own text (`marksIn`): UTF-16 [start, end) pairs, in order. */
export type StyledMarks = ReadonlyMap<StyledBlock, ReadonlyArray<readonly [number, number]>>;

/** What stands before a quoted line's own text in the body. */
const QUOTED = /^[>\s]*$/;
const FENCE = /^[>\s]*```/;

/**
 * `marks`, which count code points into the body as sent, as ranges in the
 * tree's own texts (issue #261). The tree has no offsets, but its lines are
 * the body's in order, less the quote marks before them and the fences, so
 * each is found again by walking the body's lines beside it.
 */
export function marksIn(blocks: readonly StyledBlock[], body: string, marks: readonly TextRange[]): StyledMarks {
    const at: number[] = [0];
    for (const ch of body) at.push(at[at.length - 1]! + ch.length);
    const unit = (n: number) => at[Math.min(Math.max(Number(n) || 0, 0), at.length - 1)]!;
    const ranges = marks.map((m) => [unit(m.offset), unit(Number(m.offset) + Number(m.length))] as const).sort((a, b) => a[0] - b[0]);
    const lines: Array<{ text: string; at: number }> = [];
    let start = 0;
    for (const text of body.split('\n')) {
        lines.push({ text, at: start });
        start += text.length + 1;
    }
    const out = new Map<StyledBlock, Array<readonly [number, number]>>();
    let next = 0;
    // The body line ending in `text`: its marks, moved to `base` in the block's text.
    const take = (b: StyledBlock, text: string, base: number) => {
        const i = lines.findIndex((l, n) => n >= next && l.text.endsWith(text) && QUOTED.test(l.text.slice(0, l.text.length - text.length)));
        if (i < 0) return;
        next = i + 1;
        const from = lines[i]!.at + lines[i]!.text.length - text.length;
        for (const [s, e] of ranges) {
            const a = Math.max(s, from) - from;
            const z = Math.min(e, from + text.length) - from;
            if (a >= z) continue;
            const list = out.get(b) ?? [];
            const last = list.at(-1);
            // Marks that overlap are one wash.
            if (last && base + a < last[1]) list[list.length - 1] = [last[0], Math.max(last[1], base + z)];
            else list.push([base + a, base + z]);
            out.set(b, list);
        }
    };
    const walk = (b: StyledBlock) => {
        if (b.kind === 'quote') (b.blocks ?? []).forEach(walk);
        else if (b.kind === 'pre') {
            const fence = lines.findIndex((l, n) => n >= next && FENCE.test(l.text));
            if (fence >= 0) next = fence + 1;
            let base = 0;
            for (const text of (b.text ?? '').split('\n')) {
                take(b, text, base);
                base += text.length + 1;
            }
            if (FENCE.test(lines[next]?.text ?? '')) next++;
        } else take(b, (b.runs ?? []).map((r) => r.text).join(''), 0);
    };
    blocks.forEach(walk);
    return out;
}

/** `text`, which stands at `from` in its line, with the marks over it washed. */
function washed(text: string, from: number, marks: ReadonlyArray<readonly [number, number]> = []): TemplateResult | string {
    const out: Array<TemplateResult | string> = [];
    let at = 0;
    for (const [s, e] of marks) {
        const a = Math.max(s - from, at);
        const z = Math.min(e - from, text.length);
        if (a >= z) continue;
        if (a > at) out.push(text.slice(at, a));
        out.push(html`<span class="m-match">${text.slice(a, z)}</span>`);
        at = z;
    }
    if (!out.length) return text;
    if (at < text.length) out.push(text.slice(at));
    return html`${out}`;
}

/** One run: plain text, or a span carrying the classes of every style over it; `marks` washed, the run standing at `from` in its line. */
export function styledRun(r: StyledRun, from = 0, marks?: ReadonlyArray<readonly [number, number]>): TemplateResult | string {
    const text = washed(r.text, from, marks);
    const classes = (r.styles ?? []).map((s) => STYLE_CLASS[s]).filter((c): c is string => !!c);
    if (r.marker) classes.push('marker');
    if (!classes.length) return text;
    return html`<span class=${classes.join(' ')}>${text}</span>`;
}

/**
 * A mention to find in a styled body: the words its range covers in the
 * body as sent and the chip's fields. The tree has no offsets into the
 * body (its fences and markers are not where the body has them), so a
 * mention is found again by its words, in a line's text outside code.
 */
export type StyledMention = Omit<LinkRange, 'start' | 'end' | 'kind'> & { text: string; kind?: LinkRange['kind'] };

/**
 * The row's hidden links and spoilers (https://ns.another.im/spans/0) to find in a
 * styled body as the mentions are, by their words: `spans` count code
 * points into `text`, the body as sent.
 */
export function styledSpans(text: string, spans: ReadonlyArray<SpanLike>): StyledMention[] {
    return spanRanges(text, spans).map(({ start, end, ...rest }) => ({ ...rest, text: text.slice(start, end) }));
}

/** Whether a code unit carries a word on, so a mention's words that run into it are not the mention. */
function wordChar(ch: string | undefined): boolean {
    return !!ch && /[\p{L}\p{N}\p{M}_]/u.test(ch);
}

/** Where the mentions' words stand in a line's text (code blanked), each once, the first fitting place first. */
export function mentionRangesIn(plain: string, mentions: readonly StyledMention[]): LinkRange[] {
    const out: LinkRange[] = [];
    for (const m of mentions) {
        if (!m.text) continue;
        let from = 0;
        for (;;) {
            const i = plain.indexOf(m.text, from);
            if (i < 0) break;
            const end = i + m.text.length;
            from = i + 1;
            if (wordChar(plain[i - 1]) || wordChar(plain[end])) continue;
            if (out.some((r) => i < r.end && r.start < end)) continue;
            const { text: _text, kind, ...rest } = m;
            // A person's `@Nick`: the chip is the nick, the `@` not drawn (linkify.ts `elide`).
            if ((kind ?? 'mention') === 'mention' && !m.everyone && !m.group && m.text.length > 1 && m.text[0] === '@') {
                out.push({ href: m.href, start: i, end: i + 1, kind: 'mention', elide: true });
                out.push({ ...rest, start: i + 1, end, kind: 'mention' });
            } else out.push({ ...rest, start: i, end, kind: kind ?? 'mention' });
        }
    }
    return out.sort((a, b) => a.start - b.start);
}

/** What a preformatted block's Copy button does with the block's text. */
export type CopyBlock = (text: string) => void;

/**
 * Ctrl+A (Cmd+A) with the focus in a block, on it or on its Copy button:
 * the block's text alone is picked, not the page, so Ctrl+C copies the
 * block. Esc lets the focus go, and Ctrl+A means the page again.
 */
export function preKey(e: KeyboardEvent): void {
    const pre = e.currentTarget as HTMLElement;
    if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const code = pre.querySelector('code');
        if (!code) return;
        e.preventDefault();
        e.stopPropagation();
        pre.ownerDocument.getSelection()?.setBaseAndExtent(code, 0, code, code.childNodes.length);
    } else if (e.key === 'Escape') {
        pre.blur();
    }
}

/** One block: a line of runs, a preformatted frame, or a quotation of blocks. */
function styledBlock(b: StyledBlock, mentions: readonly StyledMention[], copy?: CopyBlock, marks?: StyledMarks): TemplateResult {
    switch (b.kind) {
        case 'pre': {
            const text = b.text ?? '';
            // On one line: the frame keeps its white space.
            const button = copy
                ? html`<button class="tool pre-copy" type="button" aria-label=${t('Copy code')} title=${t('Copy code')} @click=${(e: Event) => {
                      e.stopPropagation();
                      copy(text);
                  }}>${icon('contentCopy', 16)}</button>`
                : nothing;
            // A search's hit in the block keeps its wash; else a known language's colours.
            const hit = marks?.get(b);
            const known = !hit && !!codeLang(b.lang);
            return html`<pre class="pre ${known ? 'pre--code' : ''} ${copy ? 'pre--copy' : ''}" tabindex="-1" @keydown=${preKey}>${b.lang ? html`<span class="lang">${b.lang}</span>` : nothing}<code>${known ? highlighted(b) : washed(text, 0, hit)}</code>${button}</pre>`;
        }
        case 'quote':
            return html`<blockquote class="bq" data-depth=${b.depth ?? 1}>${(b.blocks ?? []).map((x) => styledBlock(x, mentions, copy, marks))}</blockquote>`;
        default:
            return html`<div class="line">${styledLine(b.runs ?? [], mentions, marks?.get(b))}</div>`;
    }
}

/**
 * A line's runs with the addresses in it as links (`linkify.ts`). They are
 * looked for over the line's whole text, so an address that runs through a
 * styled span is still one address; a `mono` run (a code span) and a
 * directive character are blanked first, so an address never reaches into
 * code or swallows the `*` that closes a span. A run an address crosses is
 * drawn in pieces, the link's inside the run's span.
 */
function styledLine(runs: StyledRun[], mentions: readonly StyledMention[] = [], marks?: ReadonlyArray<readonly [number, number]>): Array<TemplateResult | string> {
    const plain = runs.map((r) => (r.marker || r.styles?.includes('mono') ? ' '.repeat(r.text.length) : r.text)).join('');
    const found = mentions.length ? mentionRangesIn(plain, mentions) : [];
    const web = linkRanges(plain);
    const links = found.length ? [...web.filter((l) => !found.some((m) => l.start < m.end && m.start < l.end)), ...found].sort((a, b) => a.start - b.start) : web;
    let at = 0;
    return runs.map((r) => {
        let from = at;
        at += r.text.length;
        const pieces = cut(r.text, from, links);
        if (pieces.length === 1 && !pieces[0]!.link) return styledRun(r, from, marks);
        return pieces.map((p) => {
            const drawn = styledRun({ ...r, text: p.text }, from, marks);
            from += p.text.length;
            return p.link ? link(drawn, p.link) : drawn;
        });
    }).flat();
}

/** The whole body, block by block, its mentions as chips; `copy` gives each preformatted block a Copy button; `marks` are the search's (`marksIn`). */
export function styled(blocks: StyledBlock[], mentions: readonly StyledMention[] = [], copy?: CopyBlock, marks?: StyledMarks): TemplateResult {
    return html`${blocks.map((b) => styledBlock(b, mentions, copy, marks))}`;
}

/** The classes `styled` puts out, for the element that draws a body. */
export const styledStyles = css`
    .s-bold {
        font-weight: 700;
    }

    .s-italic {
        font-style: italic;
    }

    .s-strike {
        text-decoration: line-through;
    }

    .s-mono {
        font-family: var(--font-mono, monospace);
        font-size: 0.94em;
    }

    /* The directive, kept but stepped back; the text keeps its own weight. */
    .marker {
        opacity: 0.55;
    }

    /* An empty line still takes a line. */
    .line:empty::before {
        content: '\\00a0';
    }

    .pre {
        margin: 4px 0;
        padding: 6px 8px;
        border-radius: var(--radius-control);
        background: var(--field);
        border: var(--hairline-width) solid var(--hairline);
        font-family: var(--font-mono, monospace);
        font-size: 0.94em;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        position: relative;
    }

    /* A block in colours: the incoming bubble's ground and words in ours and
       the red one too, whose own fill is any accent's. */
    .pre--code {
        --field: var(--chat-field);
        --text-primary: var(--chat-text-primary);
        --text-dim: var(--chat-text-dim);
        color: var(--text-primary);
    }

    .c-comment {
        color: var(--code-comment);
    }

    .c-keyword {
        color: var(--code-keyword);
    }

    .c-string {
        color: var(--code-string);
    }

    .c-number {
        color: var(--code-number);
    }

    .c-name {
        color: var(--code-name);
    }

    .c-key {
        color: var(--code-key);
    }

    /* It takes the focus for Ctrl+A on a click, with no ring of its own. */
    .pre:focus {
        outline: none;
    }

    /* Over the block's corner, out of its text's way and out of a selection;
       on a desk shown on hover and focus, on a touch screen always. */
    .pre-copy {
        position: absolute;
        top: 2px;
        inset-inline-end: 2px;
        background: inherit;
        user-select: none;
        -webkit-user-select: none;
    }

    /* Its own room at the line's end: over a short line it hid the last letters. */
    .pre--copy {
        padding-inline-end: 34px;
    }

    @media (hover: hover) {
        .pre-copy {
            opacity: 0;
        }

        .pre:hover .pre-copy,
        .pre:focus-within .pre-copy {
            opacity: 1;
        }
    }

    .pre .lang {
        display: block;
        font-family: inherit;
        font-size: var(--font-size-tiny);
        color: var(--text-dim);
        margin-bottom: 2px;
        user-select: none;
    }

    .bq {
        margin: 2px 0;
        padding: 0 0 0 8px;
        border-left: 3px solid var(--quote);
    }
`;
