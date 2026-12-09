import { css, html, nothing, type TemplateResult } from 'lit';
import type { StyledBlock, StyledRun } from '../protocol/model.js';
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
 * Addresses become links line by line (`styledLine`, over `linkify.ts`),
 * never inside a code span or a preformatted block: a URL in code is code.
 */

const STYLE_CLASS: Record<string, string> = {
    bold: 's-bold',
    italic: 's-italic',
    strike: 's-strike',
    mono: 's-mono',
};

/** One run: plain text, or a span carrying the classes of every style over it. */
export function styledRun(r: StyledRun): TemplateResult | string {
    const classes = (r.styles ?? []).map((s) => STYLE_CLASS[s]).filter((c): c is string => !!c);
    if (r.marker) classes.push('marker');
    if (!classes.length) return r.text;
    return html`<span class=${classes.join(' ')}>${r.text}</span>`;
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

/** One block: a line of runs, a preformatted frame, or a quotation of blocks. */
function styledBlock(b: StyledBlock, mentions: readonly StyledMention[]): TemplateResult {
    switch (b.kind) {
        case 'pre':
            return html`<pre class="pre">${b.lang ? html`<span class="lang">${b.lang}</span>` : nothing}<code>${b.text}</code></pre>`;
        case 'quote':
            return html`<blockquote class="bq" data-depth=${b.depth ?? 1}>${(b.blocks ?? []).map((x) => styledBlock(x, mentions))}</blockquote>`;
        default:
            return html`<div class="line">${styledLine(b.runs ?? [], mentions)}</div>`;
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
function styledLine(runs: StyledRun[], mentions: readonly StyledMention[] = []): Array<TemplateResult | string> {
    const plain = runs.map((r) => (r.marker || r.styles?.includes('mono') ? ' '.repeat(r.text.length) : r.text)).join('');
    const found = mentions.length ? mentionRangesIn(plain, mentions) : [];
    const web = linkRanges(plain);
    const links = found.length ? [...web.filter((l) => !found.some((m) => l.start < m.end && m.start < l.end)), ...found].sort((a, b) => a.start - b.start) : web;
    if (!links.length) return runs.map(styledRun);
    let at = 0;
    return runs.map((r) => {
        const from = at;
        at += r.text.length;
        const pieces = cut(r.text, from, links);
        if (pieces.length === 1 && !pieces[0]!.link) return styledRun(r);
        return pieces.map((p) => {
            const drawn = styledRun({ ...r, text: p.text });
            return p.link ? link(drawn, p.link) : drawn;
        });
    }).flat();
}

/** The whole body, block by block, its mentions as chips. */
export function styled(blocks: StyledBlock[], mentions: readonly StyledMention[] = []): TemplateResult {
    return html`${blocks.map((b) => styledBlock(b, mentions))}`;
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
