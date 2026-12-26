import { css, html, type TemplateResult } from 'lit';
import type { TextRange } from '../protocol/model.js';
import { bodyLinks, cut, link, linkify, overlay, spanRanges, type LinkRange, type SpanLike } from './linkify.js';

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

/**
 * One XEP-0372 mention to draw over a body: code points into it, as the
 * row's `mentions` count them, and what the chip says and opens
 * (`linkify.ts` `LinkRange`'s mention fields).
 */
export interface MentionSpan {
    begin: number;
    end: number;
    uri: string;
    nick?: string;
    occupantId?: string;
    everyone?: boolean;
    /** A group mention's who (`mentionGroup`): the chip's title. */
    group?: string;
}

/**
 * The mentions as ranges `cut` takes: UTF-16 offsets, read off the body's
 * code points. One outside the body, empty, or overlapping one before it
 * is left out.
 */
export function mentionRanges(body: string, spans: readonly MentionSpan[]): LinkRange[] {
    if (!spans.length) return [];
    const at: number[] = [0];
    for (const ch of body) at.push(at[at.length - 1]! + ch.length);
    const n = at.length - 1;
    const out: LinkRange[] = [];
    for (const s of [...spans].sort((a, b) => Number(a.begin) - Number(b.begin))) {
        const b = Number(s.begin);
        const e = Number(s.end);
        if (!Number.isInteger(b) || !Number.isInteger(e) || b < 0 || e <= b || e > n) continue;
        let start = at[b]!;
        if (out.length && start < out[out.length - 1]!.end) continue;
        // A person's `@Nick`: the chip is the nick, the `@` not drawn (linkify.ts `elide`).
        if (!s.everyone && !s.group && e - b > 1 && body[start] === '@') {
            out.push({ start, end: start + 1, href: s.uri, kind: 'mention', elide: true });
            start += 1;
        }
        out.push({
            start,
            end: at[e]!,
            href: s.uri,
            kind: 'mention',
            ...(s.nick ? { nick: s.nick, occupantId: s.occupantId ?? '' } : {}),
            ...(s.everyone ? { everyone: true } : {}),
            ...(s.group ? { group: s.group } : {}),
        });
    }
    return out;
}

/** Links and mentions in one ordered list; a link a mention overlaps gives way to it. */
export function withMentions(links: LinkRange[], mentions: LinkRange[]): LinkRange[] {
    if (!mentions.length) return links;
    const kept = links.filter((l) => !mentions.some((m) => l.start < m.end && m.start < l.end));
    return [...kept, ...mentions].sort((a, b) => a.start - b.start);
}

/**
 * The body with its marks, mentions and links, or the plain string when it
 * has none of them. `spans` are the row's hidden links and spoilers
 * (https://ns.another.im/spans/0), code points into `body` as the mentions are; a
 * mention wins over one it overlaps, as it does over an address.
 */
export function markup(
    body: string,
    matches: TextRange[] = [],
    mentions: readonly MentionSpan[] = [],
    spans: ReadonlyArray<SpanLike> = [],
): TemplateResult | string {
    const chips = mentionRanges(body, mentions);
    const over = spanRanges(body, spans);
    if (!matches.length && !chips.length && !over.length) return linkify(body);
    const links = withMentions(overlay(bodyLinks(body), over), chips);
    if (!matches.length) return linkify(body, links);
    const pieces = runs(body, matches);
    if (!pieces.some((r) => r.marked)) return linkify(body, links);
    // The links' offsets are UTF-16 units into the body; each piece's is
    // the sum of the pieces before it.
    let at = 0;
    // A link's pieces stay in one link: a mention the search found part of
    // is one chip, not a chip a piece with a gap between (issue #261).
    const out: Array<{ link: LinkRange | null; parts: Array<TemplateResult | string> }> = [];
    for (const r of pieces) {
        for (const p of cut(r.text, at, links)) {
            const text = r.marked ? html`<span class="m-match">${p.text}</span>` : p.text;
            const last = out.at(-1);
            if (last && p.link && last.link === p.link) last.parts.push(text);
            else out.push({ link: p.link, parts: [text] });
        }
        at += r.text.length;
    }
    return html`${out.map((o) => (o.link ? link(html`${o.parts}`, o.link) : o.parts))}`;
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
