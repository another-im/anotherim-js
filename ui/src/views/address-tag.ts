import { css, html, noChange, nothing } from 'lit';
import { AsyncDirective, directive, PartType, type ElementPart, type PartInfo } from 'lit/async-directive.js';
import type { StrangerHint } from '../state/stranger-name.js';
import { networkColors, networkMark } from './network-marks.js';
import { registrableStart } from './public-suffix.js';

/*
 * The address beside a stranger's self-chosen name (state/stranger-name.ts):
 * dim, one line, and cut when it does not fit. An address of a name and a
 * domain keeps its name part readable (UI audit K54: "k…@another.im" told
 * nothing) and the end of its domain, the part that says whose server it
 * is (RVK-2: "support@another.i…" hid the evil.example of
 * support@another.im.evil.example). A domain of up to sixteen characters
 * is never cut (RVL-5: "anothe…@…another.im" read as ours when it was
 * evil-another.im). A longer one: its front gives way first, to
 * "support@…evil.example"; then the name part, down to its first letters;
 * then the domain's end, by whole labels at its start, never below its
 * registrable domain (its public suffix and one label more,
 * public-suffix.ts: "security@…login-verify.co.uk", never "…co.uk"), never
 * inside a label. Only a registrable domain longer than sixteen characters
 * (and what a suffix of several labels adds, tailMax), which no line can
 * show whole, is cut inside, its last ten characters kept. Anything else
 * (a Matrix ID) is cut in the middle, its last ten characters kept. CSS has no middle
 * ellipsis and no reliable one at a text's start, so the cut is made here:
 * the address is split into spans (splitAddress), and the domain's end is
 * cut at its start by measuring it (fitAddress). The whole address stays
 * the text, for a screen reader, and the title.
 */

/** The fewest and the most characters of a domain's end drawn, and the most it starts with. */
const TAIL_MIN = 10;
const TAIL_MAX = 16;

/**
 * The characters of a name part (or of anything else) an address claims
 * beside a name or a presence; and the fewest of a name part kept before
 * its domain's end loses a label.
 */
const HEAD_MIN = 8;
const NAME_MIN = 3;

/**
 * The most characters of a domain's end drawn: TAIL_MAX, and as many more
 * as a public suffix of several labels takes beyond one ("co.uk" three more
 * than "uk"), so login-verify.co.uk is as whole as login-verify.uk would be.
 */
function tailMax(d: string): number {
    const reg = registrableStart(d);
    const suffix = d.length - d.indexOf('.', reg) - 1;
    const tld = d.length - d.lastIndexOf('.') - 1;
    return TAIL_MAX + Math.max(0, suffix - tld);
}

/**
 * A domain's end: all of a domain of up to TAIL_MAX characters; else its
 * registrable domain ("evil.example", "login-verify.co.uk") and as many
 * labels before it as reach TAIL_MIN characters. Only when the registrable
 * domain is longer than that (one long label), its last tailMax
 * characters.
 */
function domainEnd(d: string): string {
    if (d.length <= TAIL_MAX) return d;
    const most = tailMax(d);
    if (d.length - registrableStart(d) > most) return d.slice(-most);
    let i = registrableStart(d);
    while (i > 0 && d.length - i < TAIL_MIN) {
        const dot = d.lastIndexOf('.', i - 2);
        i = dot < 0 ? 0 : dot + 1;
    }
    return d.slice(i);
}

/**
 * Where a drawn domain end may start, as offsets into it: at a label's
 * start, down to its registrable domain; inside one only for an end cut from
 * one long label (its front not ending at a dot), down to TAIL_MIN.
 * None for a domain of up to TAIL_MAX characters.
 */
function endCuts(front: string, end: string): number[] {
    if (front.length + end.length <= TAIL_MAX) return [];
    const cuts: number[] = [];
    if (front && !front.endsWith('.')) {
        for (let k = 1; k <= end.length - TAIL_MIN; k++) cuts.push(k);
        return cuts;
    }
    const reg = registrableStart(end);
    for (let k = 1; k <= reg; k++) if (end[k - 1] === '.') cuts.push(k);
    return cuts;
}

/** The fewest characters of an address's domain end ever drawn (see endCuts). */
function endFloor(front: string, end: string): number {
    const cuts = endCuts(front, end);
    return end.length - (cuts.length ? cuts[cuts.length - 1]! : 0);
}

/**
 * Where an address is cut: [head, mid, tail], joined the address. One of a
 * name and a domain: the name part; "@" and the domain's front ("@" alone
 * for a domain short enough to be all end); the domain's end. Anything
 * else: its last ten characters the tail, no mid. Too short to cut:
 * [a, '', ''].
 */
export function splitAddress(a: string): [string, string, string] {
    if (a.length <= 14) return [a, '', ''];
    const at = a.lastIndexOf('@');
    if (at > 0 && at < a.length - 1) {
        const domain = a.slice(at + 1);
        const end = domainEnd(domain);
        return [a.slice(0, at), '@' + domain.slice(0, domain.length - end.length), end];
    }
    const cut = a.length - 10;
    return cut > 0 ? [a.slice(0, cut), '', a.slice(cut)] : [a, '', ''];
}

/** How wide characters [from, to) of a span's text are drawn, in px. */
function drawn(el: Element, from: number, to: number): number {
    const t = el.firstChild?.nodeType === Node.TEXT_NODE ? el.firstChild : el.lastChild;
    if (!(t instanceof Text) || to > t.data.length) return 0;
    const r = document.createRange();
    r.setStart(t, from);
    r.setEnd(t, to);
    return r.getBoundingClientRect?.().width ?? 0;
}

/**
 * Cuts a drawn address's domain end at its start when its name part has
 * been cut below its first NAME_MIN letters: the end loses as much of its
 * start as the name part lacks, at the places endCuts allows, and the
 * domain's front gives way to the "…" after the "@" (`.addr--cut`). The
 * text stays whole: the end is shifted left (--addr-cut) in a box as wide as
 * what is kept (--addr-kept).
 */
export function fitAddress(a: HTMLElement) {
    const head = a.querySelector<HTMLElement>(':scope > .addr-head');
    const tail = a.querySelector<HTMLElement>(':scope > .addr-tail');
    if (!head) return;
    a.classList.remove('addr--cut', 'addr--tight');
    tail?.style.removeProperty('--addr-cut');
    tail?.style.removeProperty('--addr-kept');
    if (!a.isConnected) return;
    measureFloor(a, head, tail);
    if (!tail || !a.querySelector(':scope > .addr-at') || head.scrollWidth <= head.clientWidth + 1) return;
    const name = head.textContent ?? '';
    const end = tail.textContent ?? '';
    const front = a.querySelector(':scope > .addr-domain');
    const cuts = endCuts(front?.textContent ?? '', end);
    // An end that may not be cut (further) and still does not fit: the
    // name part gives way below its first letters, all the way if it must,
    // the front to "@…", and the end is drawn whole (RVL-5).
    const tight = () => {
        a.classList.add('addr--tight');
        if (front) a.classList.add('addr--cut');
    };
    if (!cuts.length) {
        if (a.scrollWidth > a.clientWidth + 1) tight();
        return;
    }
    // What the name part lacks: its first letters and an ellipsis, less what
    // it has, and what the address spills past its box; the front's box,
    // which goes, about pays for the "…" after the "@". Measured unclipped:
    // WebKit draws no box for what an ellipsis hides.
    a.classList.add('addr--measure');
    const lacks = drawn(head, 0, Math.min(name.length, NAME_MIN + 1)) - head.clientWidth + Math.max(0, a.scrollWidth - a.clientWidth);
    a.classList.remove('addr--measure');
    if (!(lacks > 0)) return;
    const k = cuts.find((c) => drawn(tail, 0, c) >= lacks) ?? cuts[cuts.length - 1]!;
    const cut = drawn(tail, 0, k);
    const whole = drawn(tail, 0, end.length);
    if (!(cut > 0 && whole > cut)) return;
    if (cut < lacks) a.classList.add('addr--tight');
    a.classList.add('addr--cut');
    tail.style.setProperty('--addr-cut', `${cut}px`);
    tail.style.setProperty('--addr-kept', `${whole - cut}px`);
}

/**
 * The address's floor by its drawn width (`--addr-px`), beside the one in
 * characters the tag is drawn with (`--addr-min`); the larger holds. Wide
 * glyphs (CJK, emoji, a w or an m) are wider than a `ch`, and an end that
 * may not be cut further was clipped at its END by a floor counted in
 * characters (RVL-7: "…wmmwwmm." for wwmmwwmm.mw). The same parts as the
 * floor in characters: the name part's first letters, the "@", the least
 * of the domain's end ever drawn; a Matrix ID's tail; a short address
 * whole. What has no text to measure (the ellipses) is reckoned at half
 * an em each.
 */
function measureFloor(a: HTMLElement, head: HTMLElement, tail: HTMLElement | null) {
    a.style.removeProperty('--addr-px');
    const name = head.textContent ?? '';
    const at = a.querySelector<HTMLElement>(':scope > .addr-at');
    const front = a.querySelector(':scope > .addr-domain');
    a.classList.add('addr--measure');
    let px: number;
    let marks: number;
    if (!tail) {
        px = drawn(head, 0, name.length);
        marks = 1;
    } else {
        const end = tail.textContent ?? '';
        const cuts = at ? endCuts(front?.textContent ?? '', end) : [];
        const least = cuts.length ? cuts[cuts.length - 1]! : 0;
        px = drawn(head, 0, Math.min(name.length, HEAD_MIN)) + (at ? drawn(at, 0, 1) : 0) + drawn(tail, least, end.length);
        marks = at && front ? 3 : 1;
    }
    a.classList.remove('addr--measure');
    if (!(px > 0)) return;
    const em = parseFloat(getComputedStyle(a).fontSize) || 0;
    a.style.setProperty('--addr-px', `${Math.ceil(px + (marks * em) / 2)}px`);
}

/* Fitted again whenever the address's line or the address changes size, once a frame. */
const due = new Set<HTMLElement>();
const watched = new Map<Element, HTMLElement>();
let frame = 0;
function refit(a: HTMLElement) {
    due.add(a);
    if (frame || typeof requestAnimationFrame !== 'function') return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        const all = [...due];
        due.clear();
        for (const x of all) fitAddress(x);
    });
}
const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver((es) => es.forEach((e) => { const a = watched.get(e.target); if (a) refit(a); })) : null;

class FitAddress extends AsyncDirective {
    #el: HTMLElement | null = null;
    #line: Element | null = null;
    #address = '';

    constructor(part: PartInfo) {
        super(part);
        if (part.type !== PartType.ELEMENT) throw new Error('fitAddress goes on the address element');
    }

    render(_address: string) {
        return noChange;
    }

    override update(part: ElementPart, [address]: [string]) {
        this.#el = part.element as HTMLElement;
        if (this.isConnected) this.#watch();
        if (address !== this.#address) {
            this.#address = address;
            refit(this.#el);
        }
        return noChange;
    }

    #watch() {
        const el = this.#el;
        const line = el?.parentElement ?? null;
        if (!el || !sizes || line === this.#line) return;
        this.#unwatch();
        this.#line = line;
        for (const t of [el, line]) {
            if (!t) continue;
            watched.set(t, el);
            sizes.observe(t);
        }
    }

    #unwatch() {
        for (const t of [this.#el, this.#line]) {
            if (!t || watched.get(t) !== this.#el) continue;
            watched.delete(t);
            sizes?.unobserve(t);
        }
        this.#line = null;
    }

    protected override disconnected() {
        this.#unwatch();
    }

    protected override reconnected() {
        this.#watch();
        if (this.#el) refit(this.#el);
    }
}
const fitted = directive(FitAddress);

/**
 * The address as one dim, cut run. An address (one with an @) is isolated
 * left to right, so a right-to-left name before it cannot reorder it;
 * anything else follows the page's direction.
 */
export function addressTag(address: string, cls = '') {
    if (!address) return nothing;
    const [head, mid, tail] = splitAddress(address);
    const named = mid.startsWith('@');
    // How narrow it may get beside a name, in ch (a box's intrinsic minimum
    // is its whole text, overflow or not, so the floor is given rather than
    // left to min-width: auto), never wider than its line: a name part's
    // first letters, "@…" and the least of the domain's end ever drawn (a
    // short domain whole); the tail and a few letters of the head; an
    // address too short to cut, whole (RVL-6: "x@another…" hid the .in).
    const floor = named
        ? Math.min(head.length, HEAD_MIN) + (mid.length > 1 ? 3.5 : 1.5) + endFloor(mid.slice(1), tail)
        : tail
          ? Math.min(head.length, HEAD_MIN) + tail.length + 1
          : address.length + 1;
    return html`<bdi class="addr ${cls}" dir=${address.includes('@') ? 'ltr' : 'auto'} title=${address} data-address=${address} style="--addr-min:${floor}ch" ${fitted(address)}
        ><span class="addr-head">${head}</span>${named
            ? html`<span class="addr-at">@</span>${mid.length > 1 ? html`<span class="addr-domain">${mid.slice(1)}</span>` : nothing}`
            : nothing}${tail ? html`<span class="addr-tail">${tail}</span>` : nothing}</bdi
    >`;
}

/**
 * A gateway stranger's hint (state/stranger-name.ts): the network's small
 * mark, white on a disc of its colour as on a picture's badge, 1em high,
 * before the name, its title naming the network; no "via Telegram" words.
 */
export function strangerGlyph(h: StrangerHint) {
    if (!h.network) return nothing;
    return html`<span
        class="net-glyph"
        data-network=${h.network}
        style="--net:${networkColors[h.network]}"
        role="img"
        aria-label=${h.label}
        title=${h.label}
        >${networkMark(h.network)}</span
    >`;
}

export const addressStyles = css`
    /* In a flex title, whose gap spaces it from the name. */
    .net-glyph {
        display: inline-grid;
        place-items: center;
        flex: 0 0 auto;
        width: 1em;
        height: 1em;
        border-radius: 50%;
        background: var(--net);
        vertical-align: -0.125em;
        align-self: center;
    }

    .net-glyph svg {
        width: 80%;
        height: 80%;
        fill: none;
        stroke: #fff;
        stroke-width: 1.6;
        stroke-linecap: round;
        stroke-linejoin: round;
    }

    .net-glyph svg .fill {
        fill: #fff;
        stroke: none;
    }

    .addr {
        display: inline-flex;
        min-width: 0;
        max-width: 100%;
        color: var(--text-dim);
        font-weight: 400;
        white-space: nowrap;
        unicode-bidi: isolate;
    }

    .addr-head {
        flex: 0 1 auto;
        min-width: 1.5em;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* A long domain's front gives way before the name part, all of the
       way down to its ellipsis (a share of the squeeze, however small,
       would ellipsise a name part that fits); its "@" and the domain's
       end do not. */
    .addr-domain {
        flex: 0 1000000 auto;
        min-width: 1em;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .addr-at,
    .addr-tail {
        flex: 0 0 auto;
    }

    /* The domain's end cut at its start (fitAddress): "@…" before what is
       kept of it, the front gone. */
    .addr--measure > .addr-head {
        text-overflow: clip;
    }

    .addr--cut > .addr-domain {
        display: none;
    }

    /* An end that may not be cut and still does not fit: the name part
       goes before any of it (RVL-5). */
    .addr--tight > .addr-head {
        min-width: 0;
    }

    .addr--cut > .addr-at::after {
        content: '…';
    }

    .addr--cut > .addr-tail {
        width: var(--addr-kept, auto);
        overflow: hidden;
        text-indent: calc(-1 * var(--addr-cut, 0px));
    }

    /* Beside a name on one line (a list row's title): the address gives
       way first, but never below its tail and a few letters of its head
       (--addr-min), so a long chosen name cannot push it out of sight; the
       name keeps the rest of the line, a few letters at the very least
       (its 3em, about 4em of the smaller address type with the gap). */
    .title .addr {
        flex: 0 1000 auto;
        min-width: min(max(var(--addr-min, 0px), var(--addr-px, 0px)), calc(100% - 4em));
        overflow: hidden;
        font-size: var(--font-size-small);
    }

    .title .name--stranger {
        min-width: 3em;
    }
`;
