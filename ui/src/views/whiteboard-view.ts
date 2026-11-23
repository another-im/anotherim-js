import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { WhiteboardOp, WhiteboardSession } from '../protocol/whiteboard.js';
import type { Store } from '../state/store.js';
import { omemoChats } from '../state/omemo-chat.js';
import { omemoRooms } from '../state/omemo-room.js';
import { boardInClear, MAX_ELEMENTS, MAX_POINTS, MAX_TEXT, whiteboards, type Board } from '../state/whiteboard.js';
import { icon, type IconName } from './icon.js';
import { shortJid } from './format.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { BoardLayer, SVG_NS } from './whiteboard-svg.js';
import './sheet.js';

/*
 * A shared whiteboard (state/whiteboard.ts; libtacky `whiteboard`, the SVG
 * board Psi draws on): a toolbar -- pen, line, rectangle, ellipse, text,
 * eraser, hand; a colour; a width; undo and redo; zoom -- over the board,
 * the peer's viewBox drawn as white paper. A stroke, a shape, a text and
 * an eraser sweep are one edit each, so one undo each. The wheel pans,
 * Ctrl+wheel and a pinch zoom, the hand or the middle button drag the
 * board. While the board is not open the tools rest and one line says
 * why: waiting for the contact, connecting, view only, ended.
 *
 * The drawing is built from libtacky's sanitised model by
 * views/whiteboard-svg.ts with createElementNS, never from markup.
 */

export type Tool = 'pen' | 'line' | 'rect' | 'ellipse' | 'text' | 'eraser' | 'pan';

const TOOLS: ReadonlyArray<{ tool: Tool; icon: IconName; label: () => string; key: string }> = [
    { tool: 'pen', icon: 'wbPen', label: () => t('Pen'), key: 'p' },
    { tool: 'line', icon: 'wbLine', label: () => t('Line'), key: 'l' },
    { tool: 'rect', icon: 'wbRect', label: () => t('Rectangle'), key: 'r' },
    { tool: 'ellipse', icon: 'wbEllipse', label: () => t('Ellipse'), key: 'o' },
    { tool: 'text', icon: 'wbText', label: () => t('Text'), key: 't' },
    { tool: 'eraser', icon: 'wbEraser', label: () => t('Eraser'), key: 'e' },
    { tool: 'pan', icon: 'wbPan', label: () => t('Move'), key: 'h' },
];

/** Psi's colours are #rrggbb; these read on the white paper. */
export const COLOURS: readonly string[] = ['#212121', '#c62828', '#ef6c00', '#f9a825', '#2e7d32', '#1565c0', '#6a1b9a', '#ffffff'];
export const WIDTHS: readonly number[] = [2, 5, 10];

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
/** The paper when the board names none: Psi's default. */
const DEFAULT_BOX = { x: 0, y: 0, w: 600, h: 400 };

type Pt = { x: number; y: number };

function num(v: number): string {
    return String(Math.round(v * 10) / 10);
}

/** The root's viewBox as numbers, Psi's default when it has none or a bad one. */
export function paperBox(attrs: Record<string, string>): { x: number; y: number; w: number; h: number } {
    const p = (attrs.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
    if (p.length === 4 && p.every(Number.isFinite) && p[2]! > 0 && p[3]! > 0) return { x: p[0]!, y: p[1]!, w: p[2]!, h: p[3]! };
    return DEFAULT_BOX;
}

/** A pen stroke's points as a path (`M x y L x y …`), at most MAX_POINTS of them. */
export function strokePath(points: readonly Pt[]): string {
    const step = Math.max(1, Math.ceil(points.length / MAX_POINTS));
    const kept = points.filter((_, i) => i % step === 0 || i === points.length - 1);
    if (kept.length === 1) kept.push({ x: kept[0]!.x + 0.1, y: kept[0]!.y });
    return kept.map((p, i) => `${i ? 'L' : 'M'} ${num(p.x)} ${num(p.y)}`).join(' ');
}

/** The element a drag from `a` to `b` makes with `tool`, in Psi's subset. */
export function shapeOp(tool: Tool, a: Pt, b: Pt, colour: string, width: number): WhiteboardOp | null {
    const stroke = { stroke: colour, 'stroke-width': String(width), fill: 'none' };
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    switch (tool) {
        case 'line':
            // Psi draws a line as a path.
            return { op: 'add', name: 'path', attrs: { d: `M ${num(a.x)} ${num(a.y)} L ${num(b.x)} ${num(b.y)}`, ...stroke, 'stroke-linecap': 'round' } };
        case 'rect':
            return { op: 'add', name: 'rect', attrs: { x: num(x), y: num(y), width: num(w), height: num(h), ...stroke } };
        case 'ellipse':
            return { op: 'add', name: 'ellipse', attrs: { cx: num(x + w / 2), cy: num(y + h / 2), rx: num(w / 2), ry: num(h / 2), ...stroke } };
        default:
            return null;
    }
}

@customElement('aim-whiteboard-view')
export class AimWhiteboardView extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --pad: 0;
            }

            .wrap {
                display: flex;
                flex-direction: column;
                height: 100%;
                min-height: 0;
            }

            .bar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 2px 10px;
                padding: 6px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .group {
                display: flex;
                align-items: center;
                gap: 2px;
            }

            .tool[aria-pressed='true'] {
                background: var(--accent-fill);
                color: var(--text-on-accent);
            }

            .swatch {
                width: 22px;
                height: 22px;
                border-radius: 50%;
                border: 2px solid transparent;
                /* A ring that shows the black on Night and the white on Day. */
                box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-primary) 40%, transparent);
            }

            .swatch[aria-pressed='true'] {
                border-color: var(--accent-fill);
            }

            .width {
                display: grid;
                place-items: center;
                width: 26px;
                height: 26px;
                border-radius: var(--radius-control);
            }

            .width span {
                display: block;
                border-radius: 50%;
                background: var(--text-primary);
            }

            .width[aria-pressed='true'] {
                background: var(--menu-hover);
                box-shadow: inset 0 0 0 1px var(--accent-fill);
            }

            .zoom {
                min-width: 3.2em;
                text-align: center;
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
                color: var(--text-dim);
            }

            .end {
                margin-left: auto;
            }

            .status {
                display: flex;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                padding: 6px var(--gutter);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .status .btn {
                padding: 4px 12px;
            }

            .stage {
                position: relative;
                flex: 1 1 auto;
                min-height: 200px;
                overflow: hidden;
                /* A little darker than the sheet, so the white paper stands out on Day too. */
                background: color-mix(in srgb, var(--text-primary) 7%, var(--surface));
                touch-action: none;
            }

            svg.board {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                display: block;
                user-select: none;
                -webkit-user-select: none;
            }

            .stage[data-tool='pen'],
            .stage[data-tool='line'],
            .stage[data-tool='rect'],
            .stage[data-tool='ellipse'] {
                cursor: crosshair;
            }

            .stage[data-tool='text'] {
                cursor: text;
            }

            .stage[data-tool='eraser'] {
                cursor: cell;
            }

            .stage[data-tool='pan'],
            .stage.panning {
                cursor: grab;
            }

            .stage.readonly {
                cursor: default;
            }

            .paper {
                fill: #fff;
                stroke: rgb(0 0 0 / 18%);
                vector-effect: non-scaling-stroke;
            }

            .erasing {
                opacity: 0.25;
            }

            input.text {
                position: absolute;
                min-width: 8em;
                padding: 2px 4px;
                font: inherit;
                border: 1px dashed var(--accent-fill);
                border-radius: 4px;
                background: rgb(255 255 255 / 92%);
                color: #212121;
                outline: none;
            }

            .empty {
                position: absolute;
                left: 50%;
                top: 50%;
                transform: translate(-50%, -50%);
                color: #757575;
                font-size: var(--font-size-small);
                pointer-events: none;
            }

            .empty.truncated {
                top: auto;
                bottom: 8px;
                transform: translateX(-50%);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ type: String }) sid = '';

    @state() tool: Tool = 'pen';
    @state() colour = COLOURS[0]!;
    @state() width = WIDTHS[1]!;
    @state() scale = 1;
    @state() private textAt: (Pt & { left: number; top: number }) | null = null;
    @state() private panning = false;

    /** The board's top-left on screen, in board units. */
    ox = 0;
    oy = 0;
    #size = { w: 0, h: 0 };
    #fitted = false;
    #seen = -1;
    #layer: BoardLayer | null = null;
    #draft: SVGElement | null = null;
    #points: Pt[] = [];
    #from: Pt | null = null;
    #erase = new Set<string>();
    #pan: { x: number; y: number; ox: number; oy: number } | null = null;
    #pointers = new Map<number, { x: number; y: number }>();
    #pinch: { d: number; scale: number; mid: Pt } | null = null;
    #off: Array<() => void> = [];
    #resize: ResizeObserver | null = null;

    @query('svg.board') private svgEl!: SVGSVGElement;
    @query('g.doc') private docEl!: SVGGElement;
    @query('g.draft') private draftEl!: SVGGElement;
    @query('.stage') private stageEl!: HTMLElement;

    get #wb() {
        return whiteboards(this.store);
    }

    get board(): Board {
        return this.#wb.board(this.acc, this.jid, this.sid);
    }

    get session(): WhiteboardSession | undefined {
        return this.#wb.session(this.acc, this.jid, this.sid);
    }

    /** Whether our tools draw now: the board is open and not frozen. */
    get editable(): boolean {
        const s = this.session;
        return !!s && s.state === 'open' && s.editable;
    }

    override connectedCallback(): void {
        super.connectedCallback();
        this.#off.push(this.#wb.subscribe(() => this.requestUpdate()));
        // The "not end-to-end encrypted" line follows the chat's padlock.
        this.#off.push(omemoChats(this.store).subscribe(() => this.requestUpdate()));
        this.#off.push(omemoRooms(this.store).subscribe(() => this.requestUpdate()));
        this.addEventListener('keydown', this.#key);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const f of this.#off.splice(0)) f();
        this.removeEventListener('keydown', this.#key);
        this.#resize?.disconnect();
        this.#resize = null;
    }

    protected override firstUpdated(): void {
        this.#layer = new BoardLayer(this.docEl);
        if (typeof ResizeObserver === 'function') {
            this.#resize = new ResizeObserver(() => this.#measure());
            this.#resize.observe(this.stageEl);
        }
        this.#measure();
    }

    protected override updated(_changed: PropertyValues): void {
        const b = this.board;
        if (this.#layer && b.version !== this.#seen) {
            this.#seen = b.version;
            const was = this.#layer.truncated;
            this.#layer.sync(b.doc, MAX_ELEMENTS);
            // Out of time with elements still to build: the rest a frame later.
            if (this.#layer.unfinished) {
                this.#seen = -1;
                requestAnimationFrame(() => this.requestUpdate());
            }
            if (this.#layer.truncated !== was) this.requestUpdate();
        }
        if (!this.#fitted && b.loaded && this.#size.w > 0) {
            this.#fitted = true;
            this.fit();
        }
        this.#applyView();
    }

    #measure(): void {
        const r = this.stageEl?.getBoundingClientRect();
        if (!r) return;
        const was = this.#size;
        this.#size = { w: r.width, h: r.height };
        if (!this.#fitted && this.board.loaded && r.width > 0) {
            this.#fitted = true;
            this.fit();
        } else if (was.w && was.h) {
            // Keep the middle where it was.
            this.ox += (was.w - r.width) / 2 / this.scale;
            this.oy += (was.h - r.height) / 2 / this.scale;
        }
        this.#applyView();
    }

    #applyView(): void {
        if (!this.svgEl) return;
        const w = Math.max(1, this.#size.w) / this.scale;
        const h = Math.max(1, this.#size.h) / this.scale;
        this.svgEl.setAttribute('viewBox', `${num(this.ox)} ${num(this.oy)} ${num(w)} ${num(h)}`);
    }

    /** The paper and the whole drawing in view. */
    fit(): void {
        const box = paperBox(this.board.doc.rootAttrs);
        const { w, h } = this.#size;
        if (!w || !h) return;
        const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(w / (box.w * 1.06), h / (box.h * 1.06))));
        this.scale = s;
        this.ox = box.x + box.w / 2 - w / 2 / s;
        this.oy = box.y + box.h / 2 - h / 2 / s;
        this.#applyView();
    }

    /** Zoom by `k` about a point on screen (the middle by default). */
    zoom(k: number, at?: { x: number; y: number }): void {
        const { w, h } = this.#size;
        const sx = at?.x ?? w / 2;
        const sy = at?.y ?? h / 2;
        const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.scale * k));
        const bx = this.ox + sx / this.scale;
        const by = this.oy + sy / this.scale;
        this.scale = s;
        this.ox = bx - sx / s;
        this.oy = by - sy / s;
        this.#applyView();
    }

    /** A pointer's place on the board, in board units. */
    toBoard(clientX: number, clientY: number): Pt {
        const r = this.stageEl.getBoundingClientRect();
        return { x: this.ox + (clientX - r.left) / this.scale, y: this.oy + (clientY - r.top) / this.scale };
    }

    #local(e: { clientX: number; clientY: number }): { x: number; y: number } {
        const r = this.stageEl.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    // -- the pointer ------------------------------------------------------------

    #down = (e: PointerEvent) => {
        if (this.textAt) this.#commitText();
        this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
            this.stageEl.setPointerCapture?.(e.pointerId);
        } catch {
            // A synthetic pointer has nothing to capture.
        }
        if (this.#pointers.size === 2) {
            // A second finger: a pinch instead of the stroke the first one began.
            this.#cancelGesture();
            const [a, b] = [...this.#pointers.values()];
            const mid = this.#local({ clientX: (a!.x + b!.x) / 2, clientY: (a!.y + b!.y) / 2 });
            this.#pinch = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1, scale: this.scale, mid };
            this.#pan = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2, ox: this.ox, oy: this.oy };
            return;
        }
        if (this.#pointers.size > 2) return;
        const pan = this.tool === 'pan' || e.button === 1 || !this.editable;
        if (pan) {
            this.#pan = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy };
            this.panning = true;
            e.preventDefault();
            return;
        }
        if (e.button !== 0) return;
        e.preventDefault();
        const p = this.toBoard(e.clientX, e.clientY);
        switch (this.tool) {
            case 'pen':
                this.#points = [p];
                this.#draftShape('path', { d: strokePath(this.#points), fill: 'none', stroke: this.colour, 'stroke-width': String(this.width), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
                break;
            case 'line':
            case 'rect':
            case 'ellipse':
                this.#from = p;
                break;
            case 'text': {
                const l = this.#local(e);
                this.textAt = { ...p, left: l.x, top: l.y };
                void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('input.text')?.focus());
                break;
            }
            case 'eraser':
                this.#erase = new Set();
                this.#eraseAt(e);
                break;
            default:
                break;
        }
    };

    #move = (e: PointerEvent) => {
        if (this.#pointers.has(e.pointerId)) this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.#pinch && this.#pointers.size >= 2) {
            const [a, b] = [...this.#pointers.values()];
            const d = Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1;
            const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
            const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, (this.#pinch.scale * d) / this.#pinch.d));
            const p0 = this.#pinch.mid;
            const bx = this.#pan!.ox + p0.x / this.#pinch.scale;
            const by = this.#pan!.oy + p0.y / this.#pinch.scale;
            this.scale = s;
            this.ox = bx - (p0.x + (mid.x - this.#pan!.x)) / s;
            this.oy = by - (p0.y + (mid.y - this.#pan!.y)) / s;
            this.#applyView();
            return;
        }
        if (this.#pan) {
            this.ox = this.#pan.ox - (e.clientX - this.#pan.x) / this.scale;
            this.oy = this.#pan.oy - (e.clientY - this.#pan.y) / this.scale;
            this.#applyView();
            return;
        }
        if (!this.#pointers.has(e.pointerId)) return;
        const p = this.toBoard(e.clientX, e.clientY);
        if (this.tool === 'pen' && this.#points.length) {
            if (this.#points.length < MAX_POINTS * 4) this.#points.push(p);
            this.#draft?.setAttribute('d', strokePath(this.#points));
        } else if (this.#from && (this.tool === 'line' || this.tool === 'rect' || this.tool === 'ellipse')) {
            const op = shapeOp(this.tool, this.#from, p, this.colour, this.width);
            if (op && op.op === 'add') this.#draftShape(op.name, op.attrs ?? {});
        } else if (this.tool === 'eraser') {
            this.#eraseAt(e);
        }
    };

    #up = (e: PointerEvent) => {
        this.#pointers.delete(e.pointerId);
        if (this.#pinch) {
            if (this.#pointers.size < 2) {
                this.#pinch = null;
                this.#pan = null;
            }
            return;
        }
        if (this.#pan) {
            this.#pan = null;
            this.panning = false;
            return;
        }
        const p = this.toBoard(e.clientX, e.clientY);
        if (this.tool === 'pen' && this.#points.length) {
            this.#points.push(p);
            const d = strokePath(this.#points);
            this.#points = [];
            this.#clearDraft();
            void this.#edit([{ op: 'add', name: 'path', attrs: { d, fill: 'none', stroke: this.colour, 'stroke-width': String(this.width), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } }]);
        } else if (this.#from && (this.tool === 'line' || this.tool === 'rect' || this.tool === 'ellipse')) {
            const from = this.#from;
            this.#from = null;
            this.#clearDraft();
            // A click is no shape.
            if (Math.hypot(p.x - from.x, p.y - from.y) * this.scale < 3) return;
            const op = shapeOp(this.tool, from, p, this.colour, this.width);
            if (op) void this.#edit([op]);
        } else if (this.tool === 'eraser' && this.#erase.size) {
            const ids = [...this.#erase];
            this.#erase = new Set();
            this.docEl?.querySelectorAll('.erasing').forEach((n) => n.classList.remove('erasing'));
            void this.#edit(ids.map((id) => ({ op: 'remove', id }) as WhiteboardOp));
        }
    };

    #cancelGesture(): void {
        this.#points = [];
        this.#from = null;
        this.#clearDraft();
        this.#erase = new Set();
        this.docEl?.querySelectorAll('.erasing').forEach((n) => n.classList.remove('erasing'));
    }

    #wheel = (e: WheelEvent) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
            this.zoom(Math.exp(-e.deltaY / 300), this.#local(e));
        } else {
            this.ox += e.deltaX / this.scale;
            this.oy += e.deltaY / this.scale;
            this.#applyView();
        }
    };

    #eraseAt(e: PointerEvent): void {
        const root = this.renderRoot as ShadowRoot;
        const hit = typeof root.elementFromPoint === 'function' ? root.elementFromPoint(e.clientX, e.clientY) : null;
        const target = hit ?? (e.composedPath?.()[0] as Element | undefined) ?? null;
        const id = this.#layer?.topId(target) ?? '';
        if (!id || this.#erase.has(id)) return;
        this.#erase.add(id);
        let el: Element | null = target;
        while (el && (el.parentNode as Element | null) !== this.docEl) el = el.parentElement;
        el?.classList.add('erasing');
    }

    #draftShape(name: string, attrs: Record<string, string>): void {
        if (!this.draftEl) return;
        if (!this.#draft || this.#draft.localName !== name) {
            this.#clearDraft();
            this.#draft = document.createElementNS(SVG_NS, name) as SVGElement;
            this.draftEl.append(this.#draft);
        }
        for (const [k, v] of Object.entries(attrs)) this.#draft.setAttribute(k, v);
    }

    #clearDraft(): void {
        this.#draft?.remove();
        this.#draft = null;
    }

    async #edit(ops: WhiteboardOp[]): Promise<void> {
        if (!this.editable) return;
        await this.#wb.edit(this.acc, this.jid, this.sid, ops);
    }

    // -- text ---------------------------------------------------------------

    #textKey = (e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
            e.preventDefault();
            this.#commitText();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            this.textAt = null;
        }
    };

    #commitText(): void {
        const at = this.textAt;
        const input = this.renderRoot.querySelector<HTMLInputElement>('input.text');
        this.textAt = null;
        const words = (input?.value ?? '').trim().slice(0, MAX_TEXT);
        if (!at || !words) return;
        const size = Math.max(12, this.width * 4 + 8);
        void this.#edit([{ op: 'add', name: 'text', attrs: { x: num(at.x), y: num(at.y + size * 0.8), 'font-size': String(size), 'font-family': 'sans-serif', fill: this.colour }, text: words }]);
    }

    // -- keys -----------------------------------------------------------------

    #key = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.isComposing) return;
        const field = (e.composedPath()[0] as HTMLElement | undefined)?.localName === 'input';
        if (field) return;
        const mod = e.ctrlKey || e.metaKey;
        const k = e.key.toLowerCase();
        if (mod && k === 'z') {
            e.preventDefault();
            void (e.shiftKey ? this.redo() : this.undo());
        } else if (mod && k === 'y') {
            e.preventDefault();
            void this.redo();
        } else if (!mod && (k === '+' || k === '=')) {
            this.zoom(1.25);
        } else if (!mod && k === '-') {
            this.zoom(0.8);
        } else if (!mod && k === '0') {
            this.fit();
        } else if (!mod && !e.altKey) {
            const t = TOOLS.find((x) => x.key === k);
            if (t) this.tool = t.tool;
        }
    };

    async undo(): Promise<void> {
        if (this.editable) await this.#wb.undo(this.board);
    }

    async redo(): Promise<void> {
        if (this.editable) await this.#wb.redo(this.board);
    }

    // -- the session --------------------------------------------------------

    #name(): string {
        const s = this.session;
        const chat = this.store.state.chats.find((c) => c.jid.replace(/\?join$/, '') === this.jid);
        if (s && !s.mine && s.from && s.from !== this.jid) return s.from;
        return chat?.name || shortJid(this.jid);
    }

    /** One line when the chat is OMEMO-encrypted and the board is not (WBR-REVIEW.md M5). */
    #clear() {
        if (!boardInClear(this.store, this.acc, this.jid, this.session)) return nothing;
        return html`<div class="status clear">${icon('lockOpen', 14)}<span>${t("This board isn't end-to-end encrypted.")}</span></div>`;
    }

    #status() {
        const s = this.session;
        if (!s) return nothing;
        const name = this.#name();
        const wb = this.#wb;
        switch (s.state) {
            case 'invited':
                return html`<div class="status">
                    <span>${t('{name} invites you to draw.', { name })}</span>
                    <button class="btn btn--quiet decline" @click=${() => void wb.decline(this.acc, this.jid, this.sid)}>${t('Decline')}</button>
                    <button class="btn join" @click=${() => void wb.accept(this.acc, this.jid, this.sid)}>${t('Join')}</button>
                </div>`;
            case 'pending':
                return html`<div class="status"><span>${t('Waiting for {name}…', { name })}</span></div>`;
            case 'connecting':
                return html`<div class="status"><span>${t('Connecting…')}</span></div>`;
            case 'closed':
                return html`<div class="status">
                    <span>${t('This board has ended.')}</span>
                    <button class="btn btn--quiet again" @click=${() => void wb.startNew(this.acc, this.jid, this.sid)}>${t('Start again')}</button>
                </div>`;
            default:
                return s.editable ? nothing : html`<div class="status"><span>${t('View only')}</span></div>`;
        }
    }

    override render() {
        const b = this.board;
        const on = this.editable;
        const full = b.doc.size >= MAX_ELEMENTS;
        const box = paperBox(b.doc.rootAttrs);
        return html`<aim-sheet data-sheet="whiteboard" heading=${t('Whiteboard')}>
            <div class="wrap">
                <div class="bar" role="toolbar" aria-label=${t('Whiteboard')}>
                    <div class="group tools-group">
                        ${TOOLS.map(
                            (x) => html`<button
                                class="tool t-${x.tool}"
                                title=${x.label()}
                                aria-label=${x.label()}
                                aria-pressed=${this.tool === x.tool ? 'true' : 'false'}
                                ?disabled=${!on && x.tool !== 'pan'}
                                @click=${() => (this.tool = x.tool)}
                            >
                                ${icon(x.icon, 18)}
                            </button>`,
                        )}
                    </div>
                    <div class="group colours" role="radiogroup" aria-label=${t('Colour')}>
                        ${COLOURS.map(
                            (c) => html`<button
                                class="swatch"
                                style="background:${c}"
                                title=${c}
                                aria-label=${c}
                                aria-pressed=${this.colour === c ? 'true' : 'false'}
                                ?disabled=${!on}
                                @click=${() => (this.colour = c)}
                            ></button>`,
                        )}
                    </div>
                    <div class="group widths" aria-label=${t('Width')}>
                        ${WIDTHS.map(
                            (w) => html`<button
                                class="width"
                                title=${String(w)}
                                aria-label=${t('Width {n}', { n: w })}
                                aria-pressed=${this.width === w ? 'true' : 'false'}
                                ?disabled=${!on}
                                @click=${() => (this.width = w)}
                            >
                                <span style="width:${w + 2}px;height:${w + 2}px"></span>
                            </button>`,
                        )}
                    </div>
                    <div class="group history">
                        <button class="tool undo" title=${t('Undo')} aria-label=${t('Undo')} ?disabled=${!on || !this.#wb.canUndo(b)} @click=${() => void this.undo()}>
                            ${icon('undo', 18)}
                        </button>
                        <button class="tool redo" title=${t('Redo')} aria-label=${t('Redo')} ?disabled=${!on || !this.#wb.canRedo(b)} @click=${() => void this.redo()}>
                            ${icon('redo', 18)}
                        </button>
                    </div>
                    <div class="group view end">
                        <button class="tool zoom-out" title=${t('Zoom out')} aria-label=${t('Zoom out')} @click=${() => this.zoom(0.8)}>${icon('zoomOut', 18)}</button>
                        <span class="zoom">${Math.round(this.scale * 100)}%</span>
                        <button class="tool zoom-in" title=${t('Zoom in')} aria-label=${t('Zoom in')} @click=${() => this.zoom(1.25)}>${icon('zoomIn', 18)}</button>
                        <button class="tool fit" title=${t('Fit to screen')} aria-label=${t('Fit to screen')} @click=${() => this.fit()}>${icon('fitView', 18)}</button>
                    </div>
                </div>
                ${this.#status()} ${this.#clear()}
                <div
                    class="stage ${on ? '' : 'readonly'} ${this.panning ? 'panning' : ''}"
                    data-tool=${this.tool}
                    @pointerdown=${this.#down}
                    @pointermove=${this.#move}
                    @pointerup=${this.#up}
                    @pointercancel=${this.#up}
                    @wheel=${this.#wheel}
                    @contextmenu=${(e: Event) => e.preventDefault()}
                >
                    <svg class="board" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMinYMin meet">
                        <rect class="paper" x=${box.x} y=${box.y} width=${box.w} height=${box.h}></rect>
                        <g class="doc"></g>
                        <g class="draft"></g>
                    </svg>
                    ${full
                        ? html`<div class="empty">${t('The board is full.')}</div>`
                        : this.#layer?.truncated
                          ? html`<div class="empty truncated">${t('Part of this board is not shown.')}</div>`
                          : nothing}
                    ${this.textAt
                        ? html`<input
                              class="text"
                              maxlength=${MAX_TEXT}
                              style="left:${this.textAt.left}px;top:${this.textAt.top}px;color:${this.colour}"
                              aria-label=${t('Text')}
                              @keydown=${this.#textKey}
                              @blur=${() => this.#commitText()}
                          />`
                        : nothing}
                </div>
            </div>
        </aim-sheet>`;
    }
}

registerDialog('whiteboard', { surfaces: ['modal'], width: '1100px', height: '86vh' }, (props, { store }) =>
    html`<aim-whiteboard-view .store=${store} .acc=${String(props.acc ?? store.state.activeAccount)} .jid=${String(props.jid ?? '')} .sid=${String(props.sid ?? '')}></aim-whiteboard-view>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-whiteboard-view': AimWhiteboardView;
    }
}
