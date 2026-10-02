import { css, html, type TemplateResult } from 'lit';
import type { TextRange } from '../protocol/model.js';
import { bodyLinks, cut, link, linkify } from './linkify.js';

/**
 * The search's marks washed over a message body: the Qt client's
 * `messageMarkup`. The body is the text as sent, directives and all; XEP-0393
 * styling is drawn from the row's `styled` tree by `styled.ts`, never from
 * spans over the body, and this is the only markup ever built over it.
 *
 * **Offsets count code points**, as tacky counts them; a JS string indexes
 * UTF-16 units, so one emoji ahead of a mark would shift every one after it.
 * The body is split into code points first and every offset read against that.
 * Marks that touch or overlap become one wash rather than a span inside a
 * span. Addresses become links (`linkify.ts`, code left alone), and a mark
 * inside one is a wash inside the link: the address is still one target.
 */

/** The body as pieces of text, each saying whether a mark covers it. */
export function runs(body: string, matches: TextRange[]): Array<{ text: string; marked: boolean }> {
    const cps = Array.from(body);
    const n = cps.length;
    const marked = new Array<boolean>(n).fill(false);
    for (const m of matches) {
        const start = clamp(Number(m.offset) || 0, 0, n);
        const end = clamp(start + (Number(m.length) || 0), start, n);
        for (let i = start; i < end; i++) marked[i] = true;
    }
    const out: Array<{ text: string; marked: boolean }> = [];
    let from = 0;
    while (from < n) {
        let to = from;
        while (to < n && marked[to] === marked[from]) to++;
        out.push({ text: cps.slice(from, to).join(''), marked: marked[from]! });
        from = to;
    }
    return out;
}

/** The body with its marks and links, or the plain string when it has neither. */
export function markup(body: string, matches: TextRange[] = []): TemplateResult | string {
    if (!matches.length) return linkify(body);
    const pieces = runs(body, matches);
    if (!pieces.some((r) => r.marked)) return linkify(body);
    // The links' offsets are UTF-16 units into the body; each piece's is
    // the sum of the pieces before it.
    const links = bodyLinks(body);
    let at = 0;
    return html`${pieces.map((r) => {
        const from = at;
        at += r.text.length;
        return cut(r.text, from, links).map((p) => {
            const text = r.marked ? html`<span class="m-match">${p.text}</span>` : p.text;
            return p.link ? link(text, p.link) : text;
        });
    })}`;
}

/** The class `markup` puts out, for the element that draws a body. */
export const markupStyles = css`
    .m-match {
        background: var(--selection);
        border-radius: 2px;
    }
`;

function clamp(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v));
}
