import { css, html, type TemplateResult } from 'lit';

/**
 * Addresses in a message's words, made into links the reader can follow.
 *
 * What is found: `http://` and `https://` URLs, a bare `www.` host (linked
 * as https), `mailto:` and `xmpp:` URIs. Nothing else -- a `javascript:`,
 * `data:`, `file:` or `geo:` (there is no map in the app) stays text, since
 * the scanner only ever starts at one of those five prefixes and the href it
 * builds is checked again by `URL` before it is used.
 *
 * Where a link ends: at whitespace, or a character a URL never carries raw
 * (`<`, `>`, `"`, a control); then trailing sentence punctuation is given
 * back to the sentence (`.`, `,`, `:`, `;`, `!`, `?`, quotes, `…`) and a
 * closing bracket is kept only when the link opened one of its own, so
 * `(see https://en.wikipedia.org/wiki/Tcl_(language))` keeps the inner
 * pair and gives back the outer one. Unicode hosts are taken as written
 * (`https://пример.рф`) and shown as written; the href is the URL parser's,
 * punycode and all.
 *
 * Nothing here builds HTML from text: a link is a lit template whose text
 * and href are bound values, so a body can never become markup. The ranges
 * are plain data (`linkRanges`) so `markup.ts` and `styled.ts` can each lay
 * them over what they already draw -- a search hit's wash, a styled run --
 * and keep a code span or a preformatted block out of it.
 *
 * A link's text is its own target here, so there is no "text says one
 * address, the link goes to another" to warn about; the full address is the
 * title, for an address cut short by the bubble's width.
 */

/**
 * One address found in a text: UTF-16 offsets into it, and where it goes.
 * A `mention` is no address but a XEP-0372 mention the row carries
 * (`markup.ts`, `styled.ts`), cut the same way and drawn as a chip: `href`
 * is its xmpp: URI, `nick` and `occupantId` whom tapping it opens (no nick:
 * nothing to open, as for `everyone`, the whole room).
 */
export interface LinkRange {
    start: number;
    end: number;
    href: string;
    kind: 'web' | 'mailto' | 'xmpp' | 'mention';
    nick?: string;
    occupantId?: string;
    everyone?: boolean;
    /** The mention names the reader. */
    me?: boolean;
}

/** The schemes a link may have once built. */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'xmpp:']);

/** Where an address may begin, case-insensitively. */
const START = /(?:https?:\/\/|www\.|mailto:|xmpp:)/giu;

/** A character no address in prose runs through: space of any kind, `<`, `>`, `"`, a backtick, a control. */
const STOP = /[\s<>"`\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}]/u;

/** Characters given back to the sentence when they end an address (with the closing quotes and the ellipsis). */
const TRAILING = new Set(['.', ',', ':', ';', '!', '?', "'", '"', '’', '”', '»', '…', '*', '_', '~']);

const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** A letter or digit in any script, or a joiner that sits inside a word or an address. */
const WORDISH = /[\p{L}\p{N}_@./-]/u;

/**
 * The longest address taken. A run of non-space characters longer than this
 * is not linked at all: no address in prose is that long, and every look at
 * a candidate costs its length, so this is what keeps a body built to stall
 * the scanner (60 KB of `(www.`) a single pass.
 */
const MAX_LINK = 2048;

/** Every address in `text`, in order and never overlapping. */
export function linkRanges(text: string): LinkRange[] {
    const out: LinkRange[] = [];
    const start = new RegExp(START.source, START.flags);
    // Where the current run of non-stop characters ends: every start inside
    // one run shares it, so the text is walked once, not once per start.
    let runEnd = -1;
    let m: RegExpExecArray | null;
    while ((m = start.exec(text))) {
        const from = m.index;
        // Inside a word or another address (`foohttp://`, `a.www.b`): not a start.
        if (from > 0 && WORDISH.test(text[from - 1]!)) continue;
        if (runEnd < from + m[0].length) {
            runEnd = from + m[0].length;
            while (runEnd < text.length && !STOP.test(text[runEnd]!)) runEnd++;
        }
        if (runEnd - from > MAX_LINK) continue;
        const end = trim(text, from, runEnd);
        const found = build(text.slice(from, end), m[0].toLowerCase());
        if (found) {
            out.push({ start: from, end, ...found });
            start.lastIndex = end;
        }
    }
    return out;
}

/** Give trailing punctuation and unmatched closing brackets back to the sentence. */
function trim(text: string, start: number, end: number): number {
    // The brackets are counted once, the first time one ends the candidate,
    // and the count kept as characters come off the end.
    let counts: Record<string, number> | null = null;
    while (end > start) {
        const ch = text[end - 1]!;
        if (TRAILING.has(ch)) {
            end--;
            continue;
        }
        const open = PAIRS[ch];
        if (open) {
            counts ??= tally(text, start, end);
            if (counts[ch]! > counts[open]!) {
                counts[ch]!--;
                end--;
                continue;
            }
        }
        break;
    }
    return end;
}

/** How many of each bracket `text` has between `start` and `end`. */
function tally(text: string, start: number, end: number): Record<string, number> {
    const n: Record<string, number> = { '(': 0, ')': 0, '[': 0, ']': 0, '{': 0, '}': 0 };
    for (let i = start; i < end; i++) {
        const c = text[i]!;
        if (c in n) n[c]!++;
    }
    return n;
}

/** The href for one candidate, or null when it is not an address after all. */
function build(raw: string, prefix: string): Omit<LinkRange, 'start' | 'end'> | null {
    if (prefix === 'mailto:') {
        // A local part and a domain of two labels or more.
        if (!/^mailto:[^@\s/]+@[^@\s.]+(?:\.[^@\s.]+)+$/iu.test(raw)) return null;
        return checked(raw, 'mailto');
    }
    if (prefix === 'xmpp:') {
        // `xmpp:host` or `xmpp:user@host`, with a resource or a query or not (RFC 5122).
        if (!/^xmpp:(?:[^@/?#\s]+@)?[^@/?#\s.]+(?:\.[^@/?#\s.]+)+(?:[/?#]\S*)?$/iu.test(raw)) return null;
        return checked(raw, 'xmpp');
    }
    const href = prefix === 'www.' ? `https://${raw}` : raw;
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        return null;
    }
    // A host of two labels or more, localhost, or an IPv6 literal:
    // `http://x` alone, or `www.` with nothing after it, is a word.
    const host = url.hostname;
    if (!(host === 'localhost' || host.startsWith('[') || /^[^.]+(?:\.[^.]+)+$/u.test(host))) return null;
    return SAFE_PROTOCOLS.has(url.protocol) ? { href: url.href, kind: 'web' } : null;
}

function checked(raw: string, kind: 'mailto' | 'xmpp'): Omit<LinkRange, 'start' | 'end'> | null {
    return isSafeHref(raw) ? { href: raw, kind } : null;
}

/** Whether `href` is one this module would ever have built: what the click path checks again. */
function isSafeHref(href: string): boolean {
    try {
        return SAFE_PROTOCOLS.has(new URL(href).protocol);
    } catch {
        return false;
    }
}

/** One link: its text as found, the full target as its title. */
export function link(text: string | TemplateResult, r: Pick<LinkRange, 'href' | 'kind'> & Partial<LinkRange>): TemplateResult {
    if (r.kind === 'mention') return mentionChip(text, r);
    // `target` for the browser edition, should a click ever get past the
    // guard (state/links.ts) that hands a web address to a tab of its own;
    // an `xmpp:` link stays in the app, so it has none. A web address in a
    // message is somebody else's word, so `data-ask` has the guard ask
    // before it leaves the app (the user, 2026-10-05).
    if (r.kind === 'xmpp') return html`<a class="link" href=${r.href} title=${r.href}>${text}</a>`;
    if (r.kind === 'web')
        return html`<a class="link" href=${r.href} title=${r.href} target="_blank" rel="noopener noreferrer" data-ask="">${text}</a>`;
    return html`<a class="link" href=${r.href} title=${r.href} target="_blank" rel="noopener noreferrer">${text}</a>`;
}

/**
 * A mention as a chip: a button-like span when there is someone to open
 * (the row's click handler finds it by `data-nick`), a plain chip for the
 * whole room. Not an `<a>`: the link guard (state/links.ts) would take an
 * xmpp: address to a chat, and a tap here opens the occupant's card.
 */
function mentionChip(text: string | TemplateResult, r: Partial<LinkRange>): TemplateResult {
    const cls = `mention${r.everyone ? ' mention--all' : ''}${r.me ? ' mention--me' : ''}`;
    if (!r.nick) return html`<span class=${cls}>${text}</span>`;
    return html`<span class=${cls} role="button" tabindex="0" data-nick=${r.nick} data-occupant=${r.occupantId ?? ''}>${text}</span>`;
}

/**
 * Cut `text` at the links over it, `ranges` being UTF-16 offsets from
 * `base` (where this piece begins in the text the ranges were found in):
 * what each piece is, a link's pieces carrying the link.
 */
export function cut(text: string, base: number, ranges: LinkRange[]): Array<{ text: string; link: LinkRange | null }> {
    const out: Array<{ text: string; link: LinkRange | null }> = [];
    const end = base + text.length;
    let at = base;
    for (const r of ranges) {
        if (r.end <= at || r.start >= end) continue;
        const s = Math.max(r.start, at);
        const e = Math.min(r.end, end);
        if (s > at) out.push({ text: text.slice(at - base, s - base), link: null });
        out.push({ text: text.slice(s - base, e - base), link: r });
        at = e;
    }
    if (at < end) out.push({ text: text.slice(at - base), link: null });
    return out;
}

/** Plain text with its addresses as links, or the string itself when it has none. */
export function linkify(text: string, ranges: LinkRange[] = bodyLinks(text)): TemplateResult | string {
    if (!ranges.length) return text;
    return html`${cut(text, 0, ranges).map((p) => (p.link ? link(p.text, p.link) : p.text))}`;
}

/**
 * The parts of a plain body that are code as the sender wrote it -- a
 * fenced block between two ```` ``` ```` lines, a `` `span` `` on one line
 * -- blanked out (same length, so offsets hold) before addresses are looked
 * for: a URL in a command someone pasted is part of the command. Only for
 * the plain body (no tree from tacky, or styling turned off); the styled
 * body knows its code from the tree.
 */
function withoutCode(text: string): string {
    const blank = (s: string) => s.replace(/[^\n]/g, ' ');
    return text.replace(/^```[^\n]*\n[\s\S]*?(?:^```[^\n]*$|(?![\s\S]))/gmu, blank).replace(/`[^`\n]+`/gu, blank);
}

/** Addresses of a plain body, outside its code. */
export function bodyLinks(text: string): LinkRange[] {
    return linkRanges(withoutCode(text));
}

/** The classes `link` puts out, for the element that draws a body. */
export const linkStyles = css`
    /* A mention: the accent's own colour on a wash of it, so it reads as a
       name and not as an address; in our own bubble the accent is the
       bubble's text (message-row.ts), so the chip follows it there. */
    .mention {
        color: var(--accent);
        background: color-mix(in srgb, var(--accent) 14%, transparent);
        border-radius: 4px;
        padding: 0 2px;
        font-weight: 600;
        overflow-wrap: anywhere;
    }

    .mention[role='button'] {
        cursor: pointer;
    }

    .mention[role='button']:hover {
        background: color-mix(in srgb, var(--accent) 24%, transparent);
    }

    .mention:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
    }

    .link {
        color: var(--accent);
        text-decoration: underline;
        text-underline-offset: 2px;
        overflow-wrap: anywhere;
        word-break: break-word;
        cursor: pointer;
    }
`;
