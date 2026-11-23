import type { WhiteboardElement } from '../protocol/whiteboard.js';
import type { BoardDoc } from '../state/whiteboard-doc.js';

/*
 * A board's drawing into the page's SVG, built element by element with
 * createElementNS from the model libtacky hands over (its own sanitiser
 * already applied: WB-API.md "sanitising"). Checked here again, as the
 * last word before the DOM, and on its own terms: an allow-list, not a
 * deny-list (round-notes/whiteboard WBR-REVIEW.md C1, H1).
 *
 * - Elements: Psi's profile alone (WB-PROTOCOL.md 1.7): g, path, line,
 *   rect, circle, ellipse, polyline, polygon, text, image. Nothing that
 *   draws another part of the document again (use, symbol, pattern,
 *   marker, mask, clipPath: a few `use`s nest into millions of copies and
 *   freeze the page), nothing that holds a resource reference. Any other
 *   name is not drawn, nor anything under it.
 * - Attributes: by exact name, each element its own (libtacky's list,
 *   WB-API.md), and each has its own value grammar (a number, a #rrggbb
 *   colour, a keyword, path data, points, a transform of numbers) and a
 *   value that does not match it is dropped. None of them can name a
 *   URL: no `url(`, no `image-set(`, no CSS escape (`u\rl(`, `\75 rl(`),
 *   no quote -- the CSS parser reads presentation attributes, so a value
 *   is only ever letters, digits and the punctuation its grammar needs.
 *   No mask, clip-path or marker-* at all, and no dashes: a tiny
 *   stroke-dasharray makes one path hundreds of thousands of dashes to
 *   paint, every repaint (WBR2 H-B; Psi sends none, our tools draw none).
 *   No number in a length, path data, points or a transform past
 *   MAX_COORD (1e5) in magnitude: huge radii and coordinates cost seconds
 *   a paint too (WBR3 H-D).
 * - href: on an image only, a data: PNG, JPEG, GIF or WebP whose header
 *   says at most MAX_PICTURE_SIDE pixels a side (no decompression bomb; a
 *   GIF's every frame counts, since a frame enlarges the picture), counted
 *   against the pixel budget before the element is built.
 * - Cost: at most `limit` elements, MAX_DRAWN_CHARS characters of values
 *   and MAX_DRAWN_PIXELS pixels of pictures are drawn; what is over is not
 *   and `truncated` says so. One sync builds new elements for at most
 *   DRAW_BUDGET_MS; `unfinished` then asks for another sync (a frame later).
 *
 * No markup string of the peer's is ever parsed. Psi sends its elements
 * without a namespace; here every one is made in the SVG namespace.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** The longest value drawn: a long stroke's `d`; a picture's data: URI may be longer (MAX_PICTURE). */
export const MAX_VALUE = 256 * 1024;
/** A data: picture of at most this many characters (Psi scales pictures to 1600 px). */
export const MAX_PICTURE = 4 * 1024 * 1024;
/** A GIF of more sub-blocks than this is refused (an honest 3 MB one has about 12,000; 1-byte blocks make the walk slow; WBR3 M-A). */
export const MAX_GIF_BLOCKS = 65536;
/** A picture of at most this many pixels a side, by its header. */
export const MAX_PICTURE_SIDE = 4096;
/** Groups nested deeper than this are not drawn. */
export const MAX_DEPTH = 32;
/** All values drawn together, in characters (libtacky's own bound on a document's data). */
export const MAX_DRAWN_CHARS = 32 * 1024 * 1024;
/** All pictures drawn together, in pixels (their decoded size). */
export const MAX_DRAWN_PIXELS = 32 * 1024 * 1024;
/** One sync builds new elements for at most this long; the rest wait for the next. */
export const DRAW_BUDGET_MS = 100;

const ID = /^[A-Za-z0-9._:-]{1,64}$/;
const NUM = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const NUMBER = new RegExp(`^${NUM}$`);
/** The largest magnitude of any number drawn (WBR3 H-D: a circle of r=1e9 takes seconds to paint; Psi's coordinates are canvas pixels). */
export const MAX_COORD = 1e5;
const NUM_G = new RegExp(NUM, 'g');
/** Whether every number in `v` is at most MAX_COORD in magnitude (and finite). */
function bounded(v: string): boolean {
    for (const m of v.matchAll(NUM_G)) {
        const x = Number(m[0]);
        if (!(Math.abs(x) <= MAX_COORD)) return false;
    }
    return true;
}
/** A grammar whose numbers are bounded too. */
const withBound = (re: RegExp): RegExp => ({ test: (v: string): boolean => re.test(v) && bounded(v) }) as RegExp;
const LENGTH = withBound(new RegExp(`^${NUM}(?:px|pt|pc|mm|cm|in|em|ex|%)?$`));
const HEX = /^#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
/** CSS's named colours and transparent, any case (libtacky's COLOURS). */
const NAMED_COLOURS: ReadonlySet<string> = new Set(
    (
        'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue ' +
        'chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey ' +
        'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray ' +
        'darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen ' +
        'fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender ' +
        'lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey ' +
        'lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen ' +
        'magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen ' +
        'mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange ' +
        'orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
        'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray ' +
        'slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent'
    ).split(' '),
);
/** A colour: #rgb #rgba #rrggbb #rrggbbaa, none, currentColor (any case), a CSS colour name (not inherit, revert or any other word). */
const COLOUR = { test: (v: string): boolean => v === 'none' || v.toLowerCase() === 'currentcolor' || HEX.test(v) || (/^[A-Za-z]+$/.test(v) && NAMED_COLOURS.has(v.toLowerCase())) } as RegExp;
const PATH_DATA = withBound(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\- \t\n\r]*$/);
const POINTS = withBound(/^[0-9eE.,+\- \t\n\r]*$/);
const TRANSFORM_RE = new RegExp(
    `^\\s*(?:(?:matrix|translate|scale|rotate|skewX|skewY)\\s*\\(\\s*${NUM}(?:(?:\\s*,\\s*|\\s+)${NUM}){0,5}\\s*\\)(?:\\s*,\\s*|\\s*))+$`,
);
/** A transform of numbers, at most 4096 characters (libtacky's bound). */
const TRANSFORM = { test: (v: string): boolean => v.length <= 4096 && TRANSFORM_RE.test(v) && bounded(v) } as RegExp;
const FONT_FAMILY = /^[A-Za-z0-9 ,-]{1,100}$/;
const OPACITY = new RegExp(`^${NUM}%?$`);
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/;

const keywords = (...w: string[]): RegExp => new RegExp(`^(?:${w.join('|')})$`);

/** Each attribute drawn, and the grammar its value must match. */
const GRAMMAR: ReadonlyMap<string, RegExp> = new Map<string, RegExp>([
    ['id', ID],
    ...['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'stroke-width', 'font-size'].map(
        (a) => [a, LENGTH] as [string, RegExp],
    ),
    ['stroke-miterlimit', NUMBER],
    ...['opacity', 'fill-opacity', 'stroke-opacity'].map((a) => [a, OPACITY] as [string, RegExp]),
    ...['fill', 'stroke'].map((a) => [a, COLOUR] as [string, RegExp]),
    ['fill-rule', keywords('nonzero', 'evenodd', 'inherit')],
    ['stroke-linecap', keywords('butt', 'round', 'square', 'inherit')],
    ['stroke-linejoin', keywords('miter', 'miter-clip', 'round', 'bevel', 'arcs', 'inherit')],
    ['vector-effect', keywords('none', 'non-scaling-stroke')],
    ['font-family', FONT_FAMILY],
    ['font-weight', /^(?:normal|bold|bolder|lighter|[1-9]00)$/],
    ['font-style', keywords('normal', 'italic', 'oblique')],
    ['text-anchor', keywords('start', 'middle', 'end')],
    ['preserveAspectRatio', /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max))(?:[ \t]+(?:meet|slice))?$/],
    ['d', PATH_DATA],
    ['points', POINTS],
    ['transform', TRANSFORM],
]);

/** Every element's attributes, by exact name: libtacky's own list (WB-API.md, WBF-L), so both sides draw the same. */
const COMMON = [
    'id', 'transform', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
    'stroke-miterlimit', 'opacity', 'vector-effect',
];
const OWN: Readonly<Record<string, readonly string[]>> = {
    g: [],
    path: ['d'],
    line: ['x1', 'y1', 'x2', 'y2'],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
    circle: ['cx', 'cy', 'r'],
    ellipse: ['cx', 'cy', 'rx', 'ry'],
    polyline: ['points'],
    polygon: ['points'],
    text: ['x', 'y', 'font-size', 'font-family', 'font-weight', 'font-style', 'text-anchor'],
    image: ['x', 'y', 'width', 'height', 'preserveAspectRatio', 'href', 'xlink:href'],
};
const ALLOWED: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries(OWN).map(([el, own]) => [el, new Set([...COMMON, ...own])]));

/** Psi's elements (WB-PROTOCOL.md 1.7): what it sends and what it accepts. */
export const ELEMENTS: ReadonlySet<string> = new Set(ALLOWED.keys());

/** The attribute names drawn on some element (href and xlink:href on an image only). */
export const ATTRIBUTES: ReadonlySet<string> = new Set([...ALLOWED.values()].flatMap((a) => [...a]));

/** Whether `value` may be set as `name` on `element`: only what its grammar allows, nothing that fetches or runs. */
export function allowedValue(element: string, name: string, value: string): boolean {
    if (!ALLOWED.get(element)?.has(name)) return false;
    if (name === 'href' || name === 'xlink:href') return pictureOk(value);
    if (value.length > MAX_VALUE) return false;
    const g = GRAMMAR.get(name);
    return !!g && g.test(value);
}

/** Whether a picture's data: URI is drawn: a raster type, its size, its header's pixels. */
function pictureOk(value: string): boolean {
    return !!allowedPicture(value);
}

/** A picture's size when it is one drawn (a raster data: URI of bounded length and sides); null when not. */
function allowedPicture(value: string): { w: number; h: number } | null {
    if (value.length > MAX_PICTURE || !PICTURE.test(value)) return null;
    const s = pictureSize(value);
    return s && s.w > 0 && s.h > 0 && s.w <= MAX_PICTURE_SIDE && s.h <= MAX_PICTURE_SIDE ? s : null;
}

/** The pixels a side a data: PNG, JPEG, GIF or WebP says it has, from its header alone; null when it says none. */
export function pictureSize(uri: string): { w: number; h: number } | null {
    const comma = uri.indexOf(',');
    if (comma < 0) return null;
    // A GIF is walked whole: every frame's bounds count (gifSize).
    if (/^data:image\/gif;/i.test(uri)) {
        let all = uri.slice(comma + 1).replace(/\s+/g, '').replace(/=+$/, '');
        while (all.length % 4 === 1) all = all.slice(0, -1);
        try {
            return gifSize(atob(all.padEnd(Math.ceil(all.length / 4) * 4, '=')));
        } catch {
            return null;
        }
    }
    // The header and, for a JPEG, the segments before its frame: the first 96 KiB.
    let b64 = uri.slice(comma + 1, comma + 1 + 160 * 1024).replace(/\s+/g, '');
    b64 = b64.slice(0, Math.min(b64.length - (b64.length % 4), 128 * 1024)).replace(/=+$/, '');
    while (b64.length % 4) b64 = b64.slice(0, -1);
    let bin: string;
    try {
        bin = atob(b64);
    } catch {
        return null;
    }
    const at = (i: number) => (i < bin.length ? bin.charCodeAt(i) : -1);
    const be16 = (i: number) => (at(i) << 8) | at(i + 1);
    const le16 = (i: number) => at(i) | (at(i + 1) << 8);
    const le24 = (i: number) => at(i) | (at(i + 1) << 8) | (at(i + 2) << 16);
    const be32 = (i: number) => at(i) * 0x1000000 + ((at(i + 1) << 16) | (at(i + 2) << 8) | at(i + 3));
    if (bin.length < 12) return null;
    if (bin.startsWith('\x89PNG\r\n\x1a\n') && bin.slice(12, 16) === 'IHDR' && bin.length >= 24) return { w: be32(16), h: be32(20) };
    if (bin.startsWith('GIF87a') || bin.startsWith('GIF89a')) return gifSize(bin);
    if (bin.startsWith('RIFF') && bin.slice(8, 12) === 'WEBP') {
        const chunk = bin.slice(12, 16);
        if (chunk === 'VP8 ' && bin.length >= 30) return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
        if (chunk === 'VP8L' && bin.length >= 25) {
            const b0 = at(21), b1 = at(22), b2 = at(23), b3 = at(24);
            return { w: 1 + (((b1 & 0x3f) << 8) | b0), h: 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
        }
        if (chunk === 'VP8X' && bin.length >= 30) return { w: 1 + le24(24), h: 1 + le24(27) };
        return null;
    }
    if (at(0) === 0xff && at(1) === 0xd8) {
        let i = 2;
        while (i + 9 < bin.length) {
            if (at(i) !== 0xff) return null;
            const m = at(i + 1);
            if (m === 0xff) {
                i++;
                continue;
            }
            if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
                i += 2;
                continue;
            }
            if (m === 0xd9 || m === 0xda) return null;
            if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be16(i + 7), h: be16(i + 5) };
            i += 2 + be16(i + 2);
        }
    }
    return null;
}

/**
 * A GIF's size as the engines draw it: the logical screen grown to every
 * frame's bounds, offset plus size (WebKit, Gecko and Chromium alike; WBR2
 * H-C: a 1×1 screen can hold a 16000×16000 frame). Its blocks are walked
 * whole -- extensions and colour tables skipped, image data by its
 * sub-blocks -- to the trailer or the end of the bytes, as libtacky's
 * GifSize does. Null when it is no GIF or no frame is found.
 */
function gifSize(b: string): { w: number; h: number } | null {
    if (!b.startsWith('GIF87a') && !b.startsWith('GIF89a')) return null;
    const n = b.length;
    if (n < 13) return null;
    const u8 = (i: number) => b.charCodeAt(i);
    const le16 = (i: number) => u8(i) | (u8(i + 1) << 8);
    let w = le16(6);
    let h = le16(8);
    const packed = u8(10);
    let i = 13 + (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0);
    let frames = 0;
    let blocks = 0;
    // The index after the sub-blocks starting at j (a zero size ends them), -1 past the end,
    // -2 past MAX_GIF_BLOCKS sub-blocks in all (refused, as libtacky does).
    const skip = (j: number): number => {
        while (j < n) {
            if (++blocks > MAX_GIF_BLOCKS) return -2;
            const size = u8(j++);
            if (size === 0) return j;
            j += size;
        }
        return -1;
    };
    while (i < n) {
        const tag = u8(i);
        if (tag === 0x3b) break;
        if (tag === 0x21) {
            i = skip(i + 2);
            if (i === -2) return null;
            if (i < 0) break;
        } else if (tag === 0x2c) {
            if (i + 10 > n) break;
            w = Math.max(w, le16(i + 1) + le16(i + 5));
            h = Math.max(h, le16(i + 3) + le16(i + 7));
            frames++;
            const fp = u8(i + 9);
            i += 10 + (fp & 0x80 ? 3 << ((fp & 7) + 1) : 0);
            i = skip(i + 1);
            if (i === -2) return null;
            if (i < 0) break;
        } else {
            break;
        }
    }
    return frames ? { w, h } : null;
}

/** What a drawn node was made from, to redraw only what changed. */
interface Drawn {
    el: SVGElement;
    name: string;
    attrs: Record<string, string>;
    text: string;
    /** Its values' characters and its picture's pixels, as last drawn. */
    chars: number;
    pixels: number;
}

/** The pixels a picture element would decode to (its first allowed href's header, measured once); 0 for anything else. */
function pixelsOf(e: WhiteboardElement): number {
    if (e.name !== 'image') return 0;
    for (const k of ['href', 'xlink:href']) {
        const v = e.attrs[k];
        if (v === undefined) continue;
        const s = allowedPicture(v);
        if (s) return s.w * s.h;
    }
    return 0;
}

function charsOf(e: WhiteboardElement): number {
    let n = e.text.length;
    for (const v of Object.values(e.attrs)) n += v.length;
    return n;
}

/**
 * Keeps one layer of the page's SVG in step with a board's drawing:
 * elements made, changed, moved and removed as the model says, nothing
 * else in the layer.
 */
export class BoardLayer {
    readonly #layer: SVGGElement;
    readonly #drawn = new Map<string, Drawn>();
    /** Each picture element's measure by its hrefs, drawn or not (WBR3 L-h: one over the budget is not walked again each sync). */
    readonly #measured = new Map<string, { href: string; xlink: string; px: number }>();
    /** How many pictures were measured (read their headers): for the tests. */
    measures = 0;
    readonly #now: () => number;
    /** Element -> board id, for the eraser's hit test. */
    readonly ids = new WeakMap<Element, string>();
    /** Whether the last sync left part of the drawing out (over a bound). */
    truncated = false;
    /** Whether the last sync ran out of time before every new element was built: sync again. */
    unfinished = false;

    constructor(layer: SVGGElement, now: () => number = () => performance.now()) {
        this.#layer = layer;
        this.#now = now;
    }

    /** The board id of `el` or of the top-level element it is part of; '' for none of the board's. */
    topId(el: Element | null): string {
        let top = '';
        while (el && el !== this.#layer) {
            const id = this.ids.get(el);
            if (id) top = id;
            el = el.parentElement;
        }
        return el === this.#layer ? top : '';
    }

    get count(): number {
        return this.#drawn.size;
    }

    sync(doc: BoardDoc, limit: number): void {
        const keep = new Set<string>();
        const started = this.#now();
        let n = 0;
        let chars = 0;
        let pixels = 0;
        let over = false;
        let late = false;
        const place = (parent: Element, ids: readonly string[], depth: number) => {
            let cursor: ChildNode | null = parent.firstChild;
            for (const id of ids) {
                const e = doc.elements.get(id);
                if (!e || !ELEMENTS.has(e.name)) continue;
                if (n >= limit) {
                    over = true;
                    break;
                }
                const had = this.#drawn.get(id);
                // A new element waits once this sync has built for its budget.
                if ((!had || had.name !== e.name) && (late || this.#now() - started > DRAW_BUDGET_MS)) {
                    late = true;
                    continue;
                }
                const c = charsOf(e);
                if (chars + c > MAX_DRAWN_CHARS) {
                    over = true;
                    continue;
                }
                // A picture's pixels counted before anything is built or set (WBR2 L-e).
                const px = this.#pixels(e);
                if (pixels + px > MAX_DRAWN_PIXELS) {
                    over = true;
                    continue;
                }
                const d = this.#draw(e, px);
                n++;
                chars += c;
                pixels += px;
                keep.add(id);
                if (d.el === cursor) cursor = cursor.nextSibling;
                else parent.insertBefore(d.el, cursor);
                if (e.name === 'text') {
                    if (d.text !== e.text || d.el.textContent !== e.text) {
                        d.el.textContent = e.text;
                        d.text = e.text;
                    }
                } else if (e.name === 'g' && depth < MAX_DEPTH) {
                    place(d.el, doc.children(id), depth + 1);
                }
            }
            // What is left after the board's children is not the board's any more.
            let extra = cursor;
            while (extra) {
                const next = extra.nextSibling;
                const id = this.ids.get(extra as Element);
                if (!id || !keep.has(id)) extra.remove();
                extra = next;
            }
        };
        place(this.#layer, doc.children(''), 0);
        for (const [id, d] of this.#drawn) {
            if (keep.has(id)) continue;
            d.el.remove();
            this.#drawn.delete(id);
        }
        for (const id of this.#measured.keys()) if (!doc.elements.has(id)) this.#measured.delete(id);
        this.truncated = over;
        this.unfinished = late;
    }

    #pixels(e: WhiteboardElement): number {
        if (e.name !== 'image') return 0;
        const href = e.attrs.href ?? '';
        const xlink = e.attrs['xlink:href'] ?? '';
        const m = this.#measured.get(e.id);
        if (m && m.href === href && m.xlink === xlink) return m.px;
        this.measures++;
        const px = pixelsOf(e);
        this.#measured.set(e.id, { href, xlink, px });
        return px;
    }

    #draw(e: WhiteboardElement, px: number): Drawn {
        let d = this.#drawn.get(e.id);
        if (!d || d.name !== e.name) {
            d?.el.remove();
            const el = document.createElementNS(SVG_NS, e.name) as SVGElement;
            this.ids.set(el, e.id);
            d = { el, name: e.name, attrs: {}, text: '', chars: 0, pixels: 0 };
            this.#drawn.set(e.id, d);
        }
        if (d.attrs !== e.attrs || !sameAttrs(d.attrs, e.attrs)) {
            for (const k of Object.keys(d.attrs)) if (!(k in e.attrs)) unsetAttr(d.el, k);
            for (const [k, v] of Object.entries(e.attrs)) {
                if (d.attrs[k] === v) continue;
                if (allowedValue(e.name, k, v)) setAttr(d.el, k, v);
                else unsetAttr(d.el, k);
            }
            d.attrs = { ...e.attrs };
            d.pixels = px;
        }
        return d;
    }
}

function sameAttrs(a: Record<string, string>, b: Record<string, string>): boolean {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => a[k] === b[k]);
}

function setAttr(el: SVGElement, name: string, value: string): void {
    if (name === 'xlink:href') el.setAttributeNS(XLINK_NS, 'xlink:href', value);
    else el.setAttribute(name, value);
}

function unsetAttr(el: SVGElement, name: string): void {
    if (name === 'xlink:href') el.removeAttributeNS(XLINK_NS, 'href');
    else el.removeAttribute(name);
}
