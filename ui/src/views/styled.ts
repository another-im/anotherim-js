import { css, html, nothing, type TemplateResult } from 'lit';
import type { StyledBlock, StyledRun } from '../protocol/model.js';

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
 * No link detection, as `markup.ts` has none: what the bubble did with a
 * URL before it does with one inside a run.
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

/** One block: a line of runs, a preformatted frame, or a quotation of blocks. */
export function styledBlock(b: StyledBlock): TemplateResult {
    switch (b.kind) {
        case 'pre':
            return html`<pre class="pre">${b.lang ? html`<span class="lang">${b.lang}</span>` : nothing}<code>${b.text}</code></pre>`;
        case 'quote':
            return html`<blockquote class="bq" data-depth=${b.depth ?? 1}>${(b.blocks ?? []).map(styledBlock)}</blockquote>`;
        default:
            return html`<div class="line">${(b.runs ?? []).map(styledRun)}</div>`;
    }
}

/** The whole body, block by block. */
export function styled(blocks: StyledBlock[]): TemplateResult {
    return html`${blocks.map(styledBlock)}`;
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
