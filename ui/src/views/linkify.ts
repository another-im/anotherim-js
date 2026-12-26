import { css, html, nothing, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import { isTg, parseTelegramLink, telegramHere } from '../state/telegram-link.js';
import { touchWords } from './pointer-words.js';

/**
 * Addresses in a message's words, made into links the reader can follow.
 *
 * What is found: `http://` and `https://` URLs, a bare `www.` host (linked
 * as https), `mailto:` and `xmpp:` URIs, while Telegram is
 * linked a `tg://` one the app can open (state/telegram-link.ts), and a scheme-less address that
 * plainly names a site (`web.telegram.org`, linked as https; see `BARE`
 * for how little that takes in). Nothing else -- a `javascript:`, `data:`,
 * `file:` or `geo:` (there is no map in the app) stays text, since the
 * scanner only ever starts at one of those prefixes or at a host, and the
 * href it builds is checked again by `URL` before it is used.
 *
 * Where a link ends: at whitespace of any kind, a blank that draws as one
 * (`STOP`), or a character a URL never carries raw (`<`, `>`, `"`, a
 * control); then trailing sentence punctuation is given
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
    /** `xmpp` is any address the app opens itself, a `tg:` one too. */
    kind: 'web' | 'mailto' | 'xmpp' | 'mention' | 'spoiler';
    nick?: string;
    occupantId?: string;
    everyone?: boolean;
    /** A group mention (the room, a role, an affiliation, a hat): whom it names, the chip's title. */
    group?: string;
    /**
     * A hidden link (https://ns.another.im/spans/0): words standing for
     * an address that is not them, so the address is the title and the
     * link guard asks before it leaves the app, showing it.
     */
    hidden?: boolean;
    /**
     * The `@` a person's mention starts with (a typed `@Nick`, a sender of
     * old): not drawn, so the chip shows the nick alone, as a mention that
     * is the plain nick (XEP-0513's example) is shown.
     */
    elide?: boolean;
}

/** The schemes a link may have once built. */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'xmpp:', 'tg:']);

/** Where an address may begin, case-insensitively. */
const START = /(?:https?:\/\/|www\.|mailto:|xmpp:|tg:\/\/)/giu;

/**
 * A character no address in prose runs through: space of any kind (a line
 * break, a no-break or a thin one), `<`, `>`, `"`, a backtick, a control or
 * a format character (a zero-width space or joiner), and the blanks that
 * are letters or marks by their class but draw as a gap or as nothing --
 * the Hangul fillers, the Braille blank, the combining grapheme joiner, the
 * Khmer inherent vowels. Typed for a space, any of those would otherwise
 * run an address on into the words after it.
 */
const STOP = /[\s<>"`\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\u034F\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]/u;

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
    return withBare(text, out, bareHosts(text));
}

/**
 * The scheme links and the scheme-less ones in one ordered list, in one
 * walk of both (each is in order already). Where a scheme link starts
 * inside a scheme-less one's path (`e.com/?u=http://y.com`), the scheme-less
 * one ends where it starts, trimmed again; one a scheme link starts in or
 * before is dropped.
 */
function withBare(text: string, out: LinkRange[], bare: LinkRange[]): LinkRange[] {
    if (!bare.length) return out;
    const merged: LinkRange[] = [];
    let j = 0;
    for (const b0 of bare) {
        let b: LinkRange | null = b0;
        while (j < out.length && out[j]!.end <= b.start) merged.push(out[j++]!);
        const r = out[j];
        if (r && r.start < b.end) {
            if (r.start <= b.start) continue;
            const end = trim(text, b.start, r.start);
            const found = end > b.start ? bareAt(text, b.start, end) : null;
            b = found && { start: b.start, end, ...found };
        }
        if (b) merged.push(b);
    }
    while (j < out.length) merged.push(out[j++]!);
    return merged;
}

/**
 * A scheme-less web address (like web.telegram.org), taken in only where
 * it plainly is one:
 *
 * - a host of two labels or more, each of ASCII letters, digits and inner
 *   hyphens, not every label before the last all digits (`5.pm`, `1.2.3`),
 *   the last one 2 to 24 letters and a top-level domain sites are found
 *   under (`SITE_TLDS`); the whole host in capitals, or its last label in
 *   small letters (`Mr.Smith`, `end.Next`: a missing space);
 * - then a `:port` or not, then a path, query or fragment or not, trimmed
 *   like any address;
 * - standing on its own: nothing word-like and none of `@ : / .` and the
 *   like right before it (an email, a JID, a scheme link's own host), and
 *   nothing word-like, no `@`, no `(` and no further label right after
 *   (`user@x.org`, `Object.is(a, b)`);
 * - a last label that is also an everyday word or an identifier's tail
 *   (`AMBIGUOUS_TLDS`: `ok.so`, `what.is`, `user.id`, `logger.info`) only
 *   with a path, a port, `www.` or three labels or more, or as one of the
 *   few hosts everybody writes so (`WELL_KNOWN`: `t.me`, `notion.so`);
 * - a last label that is a file's extension (`FILE_EXTENSIONS`: `main.rs`,
 *   `lib.so`, `main.rs:12`) only with a path or `www.`, or as
 *   a well-known host.
 *
 * The match is checked for plain ASCII as well (`/u` with `i` would let
 * the Kelvin sign and the long s pass for `k` and `s`). Unicode hosts need
 * their scheme: words run together in prose are too easily taken for one.
 */
const BARE = /(?<![\p{L}\p{N}\p{M}_@./\\:#$%&+=~-])((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+([A-Za-z]{2,24}))(?::\d{1,5})?(?![:.]?[\p{L}\p{N}\p{M}_@(-])/gu;

/**
 * The top-level domains a scheme-less address may end in: the countries'
 * (`t.me`, `youtu.be`, `ya.ru`) and the common generic ones. Words that end
 * an identifier in code or run into the next word in prose (`.link`,
 * `.top`, `.one`, `.name`, `.cookie`) are left out on purpose: with
 * `https://` they still link.
 */
const SITE_TLDS = new Set(
    (
        'com org net edu gov mil int info biz app dev page xyz online site website store shop tech blog cloud news ' +
        'club pro mobi asia travel museum aero coop jobs tel cat moe wiki social digital agency studio design guru onion eus gal ' +
        'ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ' +
        'ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu ' +
        'fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu ' +
        'id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ' +
        'ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om ' +
        'pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su sv sx sy sz ' +
        'tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw'
    ).split(' '),
);

/**
 * Last labels that are also English words, a field or a method's name
 * (`what.is`, `ok.so`, `user.id`, `this.store`, `logger.info`): a two-label
 * host ending in one is taken only with more to say it is a site.
 */
const AMBIGUOUS_TLDS = new Set(
    (
        'id info is it at to do so no am pm in me be us my as by ' +
        'rs cc pl mo ac pt tf gd ml ai ' +
        'app page dev store shop site website online blog cloud news tech club pro cat moe wiki social digital agency studio design guru'
    ).split(' '),
);

/**
 * Last labels that are far more often a file's extension in a message
 * (`README.md`, `main.py`, `main.rs`, `lib.so`, `Makefile.am`): such a host is a file name unless a path follows, even
 * with a "port" (`main.rs:12` is a line). (`notes.txt`, `image.png`,
 * `archive.tar.gz` end in no domain at all.)
 */
const FILE_EXTENSIONS = new Set('md py sh ps rs cc pl pm mo am in ac so ml gd tf pt'.split(' '));

/** Two-label hosts everybody writes without a scheme, whose last label alone would not do. */
const WELL_KNOWN = new Set(['t.me', 'youtu.be', 'notion.so', 'docs.rs', 'vk.com', 'go.dev', 'mastodon.social']);

/** The scheme-less web addresses of `text` (see `BARE`). */
function bareHosts(text: string): LinkRange[] {
    const out: LinkRange[] = [];
    const re = new RegExp(BARE.source, BARE.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        const from = m.index;
        let end = from + m[0].length;
        const host = m[1]!;
        const rest = text[end];
        const hasPath = rest === '/' || rest === '?' || rest === '#';
        if (!hostTaken(host, m[0].length > host.length, hasPath)) continue;
        if (hasPath) {
            let runEnd = end;
            while (runEnd < text.length && !STOP.test(text[runEnd]!)) runEnd++;
            if (runEnd - from > MAX_LINK) {
                re.lastIndex = runEnd;
                continue;
            }
            end = trim(text, from, runEnd);
        }
        const found = bareAt(text, from, end);
        if (!found) continue;
        out.push({ start: from, end, ...found });
        re.lastIndex = end;
    }
    return out;
}

/** Whether a host `BARE` matched is a site (see `BARE`): `port` and `path` say what follows it. */
function hostTaken(host: string, port: boolean, path: boolean): boolean {
    const labels = host.split('.');
    const tld = labels[labels.length - 1]!;
    const low = tld.toLowerCase();
    if (!SITE_TLDS.has(low)) return false;
    if (tld !== low && host !== host.toUpperCase()) return false;
    if (labels.slice(0, -1).every((l) => /^[0-9]+$/.test(l))) return false;
    const known = WELL_KNOWN.has(host.toLowerCase());
    const www = labels[0]!.toLowerCase() === 'www';
    if (FILE_EXTENSIONS.has(low) && !path && !www && !known) return false;
    if (AMBIGUOUS_TLDS.has(low) && !(path || port || www || known || labels.length >= 3)) return false;
    return true;
}

/** The link for `text` from `start` to `end`, a scheme-less address, or null: plain ASCII, and what `URL` makes of it with https://. */
function bareAt(text: string, start: number, end: number): Omit<LinkRange, 'start' | 'end'> | null {
    const raw = text.slice(start, end);
    if (!/^[\x21-\x7e]+$/.test(raw)) return null;
    return build(`https://${raw}`, 'https://');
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
        // A local part and a domain of two labels or more, and nothing
        // after it: a query (?cc=, &body=) is never linked.
        if (!/^mailto:[^@\s/?&=]+@[^@\s.?&=/]+(?:\.[^@\s.?&=/]+)+$/iu.test(raw)) return null;
        return checked(raw, 'mailto');
    }
    if (prefix === 'xmpp:') {
        // `xmpp:host` or `xmpp:user@host`, with a resource or a query or not (RFC 5122).
        if (!/^xmpp:(?:[^@/?#\s]+@)?[^@/?#\s.]+(?:\.[^@/?#\s.]+)+(?:[/?#]\S*)?$/iu.test(raw)) return null;
        return checked(raw, 'xmpp');
    }
    if (prefix === 'tg://') return checked(raw, 'xmpp');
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
    // Telegram's own links beyond a chat's (a login code, a proxy) stay
    // words, and all of them while no account here is linked to it.
    if (isTg(href)) return telegramHere() && !!parseTelegramLink(href);
    try {
        return SAFE_PROTOCOLS.has(new URL(href).protocol);
    } catch {
        return false;
    }
}

/** One link: its text as found, the full target as its title. */
export function link(text: string | TemplateResult, r: Pick<LinkRange, 'href' | 'kind'> & Partial<LinkRange>): TemplateResult {
    if (r.elide) return html``;
    if (r.kind === 'mention') return mentionChip(text, r);
    // A spoiler (https://ns.another.im/spans/0): the words veiled until tapped (message-row.ts reveals it).
    if (r.kind === 'spoiler') return html`<span class="spoiler" role="button" tabindex="0" title=${touchWords() ? t('Spoiler: tap to show') : t('Spoiler: click to show')}>${text}</span>`;
    // A hidden link always asks first, the address it goes to in the
    // question; an xmpp: one too, in the app, so words standing for an
    // ?register or ?message;body= link never open it at once.
    if (r.hidden && r.kind === 'xmpp') return html`<a class="link link--hidden" href=${r.href} title=${r.href} data-ask="">${text}</a>`;
    if (r.hidden)
        return html`<a class="link link--hidden" href=${r.href} title=${r.href} target="_blank" rel="noopener noreferrer" data-ask="">${text}</a>`;
    // `target` for the browser edition, should a click ever get past the
    // guard (state/links.ts) that hands a web address to a tab of its own;
    // an `xmpp:` link stays in the app, so it has none. A web address in a
    // message is somebody else's word, so `data-ask` has the guard ask
    // before it leaves the app.
    if (r.kind === 'xmpp') return html`<a class="link" href=${r.href} title=${r.href}>${text}</a>`;
    // A mail address asks too: it starts a mail to somebody else's word (U9).
    if (r.kind === 'web' || r.kind === 'mailto')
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
    const cls = `mention${r.everyone || r.group ? ' mention--all' : ''}`;
    if (!r.nick) return html`<span class=${cls} title=${r.group || nothing}>${text}</span>`;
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
export function withoutCode(text: string): string {
    const blank = (s: string) => s.replace(/[^\n]/g, ' ');
    return text.replace(/^```[^\n]*\n[\s\S]*?(?:^```[^\n]*$|(?![\s\S]))/gmu, blank).replace(/`[^`\n]+`/gu, blank);
}

/** Addresses of a plain body, outside its code. */
export function bodyLinks(text: string): LinkRange[] {
    return linkRanges(withoutCode(text));
}

/** A span over a body, code points into it: a hidden link or a spoiler. */
export interface SpanLike {
    kind: string;
    begin: number;
    end: number;
    href?: string;
}

/**
 * The hidden links and spoilers of https://ns.another.im/spans/0, as
 * ranges `cut` takes: `spans` count code points into `text`, as the row's
 * `spans` do. A link whose address is not one `link` would ever build
 * (anything but http, https, mailto, xmpp and a chat's tg) stays words; a range outside
 * the text, empty, or overlapping one before it is left out.
 */
export function spanRanges(text: string, spans: ReadonlyArray<SpanLike>): LinkRange[] {
    if (!spans.length) return [];
    const at: number[] = [0];
    for (const ch of text) at.push(at[at.length - 1]! + ch.length);
    const n = at.length - 1;
    const out: LinkRange[] = [];
    for (const s of [...spans].sort((a, b) => Number(a.begin) - Number(b.begin))) {
        const b = Number(s.begin);
        const e = Number(s.end);
        if (!Number.isInteger(b) || !Number.isInteger(e) || b < 0 || e <= b || e > n) continue;
        const start = at[b]!;
        if (out.length && start < out[out.length - 1]!.end) continue;
        if (s.kind === 'spoiler') out.push({ start, end: at[e]!, href: '', kind: 'spoiler' });
        else if (s.kind === 'link' && s.href && isSafeHref(s.href)) {
            const scheme = s.href.slice(0, s.href.indexOf(':')).toLowerCase();
            const kind = scheme === 'xmpp' || scheme === 'tg' ? 'xmpp' : scheme === 'mailto' ? 'mailto' : 'web';
            out.push({ start, end: at[e]!, href: s.href, kind, hidden: true });
        }
    }
    return out;
}

/** Ranges laid over the found ones: a found address one of `over` touches gives way to it. */
export function overlay(found: LinkRange[], over: LinkRange[]): LinkRange[] {
    if (!over.length) return found;
    const kept = found.filter((l) => !over.some((m) => l.start < m.end && m.start < l.end));
    return [...kept, ...over].sort((a, b) => a.start - b.start);
}

/** The classes `link` puts out, for the element that draws a body. */
export const linkStyles = css`
    /* A spoiler: its words blurred on a wash until tapped (message-row.ts). */
    .spoiler {
        border-radius: 3px;
        cursor: pointer;
        transition: filter 160ms ease, background-color 160ms ease;
    }

    .spoiler:not(.revealed) {
        filter: blur(5px);
        background: color-mix(in srgb, currentColor 22%, transparent);
        -webkit-user-select: none;
        user-select: none;
    }

    .spoiler:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
    }

    /* A hidden link: dotted, its address on hover and in the question before it opens. */
    .link--hidden {
        text-decoration-style: dotted;
    }

    /* A mention: the accent's words on a wash of it, so it reads as a name
       and not as an address -- its strong shade (theme.css --accent-strong),
       which stands 4.5:1 off the wash where the accent itself did not; in
       our own bubble both are the bubble's text (bubble-styles.ts), so the
       chip follows it there. */
    .mention {
        color: var(--accent-strong);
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
