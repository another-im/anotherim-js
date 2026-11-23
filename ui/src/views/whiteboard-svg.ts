import type { WhiteboardElement } from '../protocol/whiteboard.js';
import type { BoardDoc } from '../state/whiteboard-doc.js';

/*
 * A board's drawing into the page's SVG, built element by element with
 * createElementNS from the model libtacky hands over (its allow-list
 * already applied: WB-API.md "sanitising"). Checked here again, as the
 * last word before the DOM: an element name not in ELEMENTS is not drawn
 * (nor anything under it), an attribute not in ATTRIBUTES is dropped, a
 * value that reaches outside the board (a url() that is not #…, an href
 * that is neither #… nor a data: picture) is dropped. No markup string of
 * the peer's is ever parsed. Psi sends its elements without a namespace;
 * here every one is made in the SVG namespace.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

export const ELEMENTS: ReadonlySet<string> = new Set([
    'g', 'defs', 'path', 'line', 'rect', 'circle', 'ellipse', 'polyline', 'polygon', 'text', 'tspan', 'image', 'title', 'desc',
    'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'marker', 'symbol', 'use',
]);

export const ATTRIBUTES: ReadonlySet<string> = new Set([
    'id', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'width', 'height', 'd', 'points', 'transform',
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
    'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'opacity', 'visibility', 'display', 'color',
    'font-size', 'font-family', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'letter-spacing', 'dx', 'dy', 'rotate',
    'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'spreadMethod',
    'patternUnits', 'patternContentUnits', 'patternTransform', 'viewBox', 'preserveAspectRatio',
    'clip-path', 'clip-rule', 'clipPathUnits', 'mask', 'maskUnits', 'maskContentUnits',
    'marker-start', 'marker-mid', 'marker-end', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient', 'markerUnits',
    'href', 'xlink:href',
]);

/** The longest value drawn: a long stroke's `d`; a picture's data: URI may be longer (MAX_PICTURE). */
export const MAX_VALUE = 256 * 1024;
/** A data: picture of at most this many characters (Psi scales pictures to 1600 px). */
export const MAX_PICTURE = 4 * 1024 * 1024;
/** Groups nested deeper than this are not drawn. */
export const MAX_DEPTH = 32;

const ID = /^[A-Za-z0-9._:-]{1,64}$/;
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/;

/** Whether `value` may be set as `name` on `element`: nothing that fetches or runs. */
export function allowedValue(element: string, name: string, value: string): boolean {
    if (!ATTRIBUTES.has(name)) return false;
    if (name === 'href' || name === 'xlink:href') {
        if (value.startsWith('#')) return element === 'use' && ID.test(value.slice(1));
        return element === 'image' && value.length <= MAX_PICTURE && PICTURE.test(value);
    }
    if (value.length > MAX_VALUE) return false;
    if (name === 'id') return ID.test(value);
    const v = value.toLowerCase();
    if (v.includes('javascript:') || v.includes('expression(') || v.includes('@import') || v.includes('<')) return false;
    // Only references inside the board: url(#id).
    for (const m of v.matchAll(/url\s*\(([^)]*)\)/g)) {
        if (!/^\s*['"]?#[a-z0-9._:-]{1,64}['"]?\s*$/i.test(m[1] ?? '')) return false;
    }
    return true;
}

/** What a drawn node was made from, to redraw only what changed. */
interface Drawn {
    el: SVGElement;
    name: string;
    attrs: Record<string, string>;
    text: string;
}

/**
 * Keeps one layer of the page's SVG in step with a board's drawing:
 * elements made, changed, moved and removed as the model says, nothing
 * else in the layer.
 */
export class BoardLayer {
    readonly #layer: SVGGElement;
    readonly #drawn = new Map<string, Drawn>();
    /** Element -> board id, for the eraser's hit test. */
    readonly ids = new WeakMap<Element, string>();

    constructor(layer: SVGGElement) {
        this.#layer = layer;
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
        let n = 0;
        const place = (parent: Element, ids: readonly string[], depth: number) => {
            let cursor: ChildNode | null = parent.firstChild;
            for (const id of ids) {
                if (n >= limit) break;
                const e = doc.elements.get(id);
                if (!e || !ELEMENTS.has(e.name)) continue;
                n++;
                const d = this.#draw(e);
                keep.add(id);
                if (d.el === cursor) cursor = cursor.nextSibling;
                else parent.insertBefore(d.el, cursor);
                if (e.name === 'text' || e.name === 'tspan' || e.name === 'title' || e.name === 'desc') {
                    if (d.text !== e.text || d.el.textContent !== e.text) {
                        d.el.textContent = e.text;
                        d.text = e.text;
                    }
                } else if (depth < MAX_DEPTH) {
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
    }

    #draw(e: WhiteboardElement): Drawn {
        let d = this.#drawn.get(e.id);
        if (!d || d.name !== e.name) {
            d?.el.remove();
            const el = document.createElementNS(SVG_NS, e.name) as SVGElement;
            this.ids.set(el, e.id);
            d = { el, name: e.name, attrs: {}, text: '' };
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
