import { css, html, type TemplateResult } from 'lit';
import type { TextRange } from '../protocol/model.js';

/**
 * XEP-0393 message styling, drawn from the spans tacky sends in
 * `content.formatting` over a body that already has its styling characters
 * removed: the Qt client's `messageMarkup`.
 *
 * **Offsets count code points**, as tacky counts them; a JS string indexes
 * UTF-16 units, so one emoji ahead of a span would shift every one after it.
 * The body is split into code points first and every offset read against that.
 *
 * Qt builds nested HTML tags and has to close and reopen them where spans
 * overlap. Here each style is a class, so the body is cut at every span edge
 * and each piece carries the classes of every span over it -- the same
 * picture, with no nesting to get wrong. A quote is a colour rather than an
 * indent, since tacky leaves the "> " markers in the body; preformatted keeps
 * its whitespace, which the bubble's `pre-wrap` already does for all text.
 *
 * A search hit is one more span (`match`) over the same string. A type this
 * does not know draws as plain text, so a kind added to tacky later degrades
 * instead of vanishing. No link detection, as in Qt.
 */

const KNOWN = new Set(['bold', 'italic', 'overstrike', 'monospace', 'preformatted', 'quote', 'match']);

export interface Span extends TextRange {
    type: string;
}

/** The body as pieces of text, each with the span types over it. */
export function runs(body: string, spans: Span[]): Array<{ text: string; types: string[] }> {
    const cps = Array.from(body);
    const n = cps.length;
    const live = spans
        .filter((s) => KNOWN.has(s.type))
        .map((s) => {
            const start = clamp(Number(s.offset) || 0, 0, n);
            return { type: s.type, start, end: clamp(start + (Number(s.length) || 0), start, n) };
        })
        .filter((s) => s.end > s.start);
    if (!live.length) return n ? [{ text: body, types: [] }] : [];
    const cuts = new Set<number>([0, n]);
    for (const s of live) {
        cuts.add(s.start);
        cuts.add(s.end);
    }
    const edges = [...cuts].sort((a, b) => a - b);
    const out: Array<{ text: string; types: string[] }> = [];
    for (let i = 0; i + 1 < edges.length; i++) {
        const a = edges[i]!;
        const b = edges[i + 1]!;
        const types = [...new Set(live.filter((s) => s.start <= a && s.end >= b).map((s) => s.type))];
        out.push({ text: cps.slice(a, b).join(''), types });
    }
    return out;
}

/** The body, styled: plain text when there is nothing to draw. */
export function markup(body: string, formatting: Span[] = [], matches: TextRange[] = []): TemplateResult | string {
    const spans = [...formatting, ...matches.map((m) => ({ ...m, type: 'match' }))];
    if (!spans.length) return body;
    return html`${runs(body, spans).map((r) =>
        r.types.length ? html`<span class=${r.types.map((t) => `m-${t}`).join(' ')}>${r.text}</span>` : r.text,
    )}`;
}

/** The classes `markup` puts out, for the element that draws a body. */
export const markupStyles = css`
    .m-bold {
        font-weight: 700;
    }

    .m-italic {
        font-style: italic;
    }

    .m-overstrike {
        text-decoration: line-through;
    }

    .m-monospace,
    .m-preformatted {
        font-family: var(--font-mono, monospace);
        font-size: 0.94em;
    }

    .m-quote {
        color: var(--quote);
    }

    .m-match {
        background: var(--selection);
        border-radius: 2px;
    }
`;

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}
