import { css, html, nothing, type TemplateResult } from 'lit';
import { Directive, directive, PartType, type ElementPart, type PartInfo } from 'lit/directive.js';
import type { PresenceDot } from '../state/presence-dot.js';
import { hinted, type StrangerHint } from '../state/stranger-name.js';
import { addressTag, strangerGlyph } from './address-tag.js';
import { chatRowStyles } from './chat-row-styles.js';
import { presenceDotMark } from './presence-dot.js';
import { icon } from './icon.js';
import './avatar.js';

/**
 * The one list row: a picture (or nothing), a title line with the time at
 * its end, a second line with the row's marks at its end, and whatever
 * trails it. Template functions rather than an element, so a row costs no
 * shadow root inside a long or virtualised list; the look is `listStyles`.
 *
 * Markup:
 *   li.<cls> [data-*]
 *     button.<rowCls ?? 'row'> (div when there is no onOpen) [aria-pressed]
 *       span.face > aim-avatar + presence dot + extra
 *       span.who
 *         span.line > span.title(lead, stranger glyph, span.name, address, after) + span.when
 *         span.line > span.<subCls ?? 'preview'> + span.marks
 *       inside (in the button, at its end)
 *     trailing (siblings of the button)
 */
export interface RowAvatar {
    acc?: string;
    jid?: string;
    name?: string;
    nick?: string;
    room?: boolean;
    mark?: string;
    ring?: string;
    /** px; unset leaves the list's own --size. */
    size?: number;
    dot?: PresenceDot | null;
    /** More of the picture's corner: a pick tick, say. */
    extra?: unknown;
}

export interface RowSpec {
    /** Classes of the <li>. */
    cls?: string;
    /** data-* of the <li> (key without the prefix); undefined leaves it out. */
    data?: Record<string, string | number | undefined>;
    /** No <li>: the row element alone, for a list that is not a <ul>. */
    bare?: boolean;
    /** Classes of the row element; 'row' by default. */
    rowCls?: string;
    /** data-* of the row element. */
    rowData?: Record<string, string | number | undefined>;
    avatar?: RowAvatar;
    /** In the title before the name: glyphs, chips. */
    lead?: unknown;
    title: unknown;
    nameCls?: string;
    /** A stranger's chosen name: the glyph before it, the address after it (state/stranger-name.ts). */
    hint?: StrangerHint;
    /** In the title after the name: chips, (you). */
    after?: unknown;
    /** The end of the first line, the time. */
    meta?: unknown;
    /** The second line. */
    sub?: unknown;
    subCls?: string;
    subTip?: string;
    subData?: Record<string, string | number | undefined>;
    /** The end of the second line. */
    marks?: unknown;
    /** At the end inside the row element. */
    inside?: unknown;
    /** After the row element inside the <li>. */
    trailing?: unknown;
    /** Undefined: not selectable; else aria-pressed. */
    pressed?: boolean;
    disabled?: boolean;
    label?: string;
    /** Absent: the row is a static <div>. */
    onOpen?: (e: MouseEvent) => void;
    onMenu?: (e: MouseEvent) => void;
}

class AttrsDirective extends Directive {
    #prev: string[] = [];

    constructor(part: PartInfo) {
        super(part);
        if (part.type !== PartType.ELEMENT) throw new Error('dataAttrs() goes on an element');
    }

    render(_d: RowSpec['data']) {
        return nothing;
    }

    override update(part: ElementPart, [d]: [RowSpec['data']]) {
        const el = part.element;
        const now: string[] = [];
        for (const [k, v] of Object.entries(d ?? {})) {
            if (v === undefined) continue;
            el.setAttribute(`data-${k}`, String(v));
            now.push(k);
        }
        for (const k of this.#prev) if (!now.includes(k)) el.removeAttribute(`data-${k}`);
        this.#prev = now;
        return nothing;
    }
}

/** data-* attributes from a record, on the element it sits on. */
export const dataAttrs = directive(AttrsDirective);

function face(a: RowAvatar) {
    return html`<span class="face" style=${a.size ? `--size:${a.size}px` : nothing}
        ><aim-avatar .acc=${a.acc ?? ''} .jid=${a.jid ?? ''} .nick=${a.nick ?? ''} .name=${a.name ?? ''} ?room=${!!a.room} .mark=${a.mark ?? ''} .ring=${a.ring ?? ''}></aim-avatar
        >${presenceDotMark(a.dot ?? null)}${a.extra ?? nothing}</span
    >`;
}

function body(o: RowSpec) {
    const stranger = o.hint && hinted(o.hint) ? 'name--stranger' : '';
    return html`${o.avatar ? face(o.avatar) : nothing}
        <span class="who">
            <span class="line">
                <span class="title"
                    >${o.lead ?? nothing}${o.hint ? strangerGlyph(o.hint) : nothing}<span class="name ${o.nameCls ?? ''} ${stranger}">${o.title}</span>${o.hint
                        ? addressTag(o.hint.address)
                        : nothing}${o.after ?? nothing}</span
                >
                ${o.meta !== undefined ? html`<span class="when">${o.meta}</span>` : nothing}
            </span>
            ${o.sub !== undefined || o.marks !== undefined
                ? html`<span class="line"
                      >${o.sub !== undefined ? html`<span class=${o.subCls ?? 'preview'} title=${o.subTip || nothing} ${dataAttrs(o.subData)}>${o.sub}</span>` : nothing}${o.marks !== undefined
                          ? html`<span class="marks">${o.marks}</span>`
                          : nothing}</span
                  >`
                : nothing}
        </span>
        ${o.inside ?? nothing}`;
}

export function listRow(o: RowSpec): TemplateResult {
    const cls = o.rowCls ?? 'row';
    const row = o.onOpen
        ? html`<button
              type="button"
              class=${cls}
              ${dataAttrs(o.rowData)}
              aria-pressed=${o.pressed === undefined ? nothing : String(o.pressed)}
              aria-label=${o.label || nothing}
              ?disabled=${!!o.disabled}
              @click=${o.onOpen}
              @contextmenu=${o.onMenu ?? nothing}
          >
              ${body(o)}
          </button>`
        : html`<div class=${cls} ${dataAttrs(o.rowData)} @contextmenu=${o.onMenu ?? nothing}>${body(o)}</div>`;
    if (o.bare) return row;
    return html`<li class=${o.cls || nothing} ${dataAttrs(o.data)}>${row}${o.trailing ?? nothing}</li>`;
}

/** "Load more" / "Show more" under a list. */
export function listMore(label: unknown, onClick: () => void, o: { disabled?: boolean; cls?: string } = {}): TemplateResult {
    return html`<div class="more">
        <button class="btn btn--quiet ${o.cls ?? 'load-more'}" ?disabled=${!!o.disabled} @click=${onClick}>${label}</button>
    </div>`;
}

/** The one line a list shows instead of rows; busy while it is being read. */
export function listEmpty(text: unknown, cls = '', busy = false): TemplateResult {
    return html`<p class="empty ${cls}" aria-busy=${busy ? 'true' : nothing}>${text}</p>`;
}

/** listEmpty's look; a list sets --empty-pad, and --empty-align: inherit to keep its own alignment. */
export const emptyStyles = css`
    .empty {
        margin: 0;
        padding: var(--empty-pad, 18px var(--list-gutter));
        color: var(--text-dim);
        text-align: var(--empty-align, center);
    }
`;

/**
 * chatRowStyles plus the list's own pieces. A list sets its insets with
 * --empty-pad and --more-pad.
 */
export const listStyles = css`
    ${chatRowStyles}
    ${emptyStyles}

    .face {
        position: relative;
        flex: 0 0 auto;
        display: block;
    }

    .more {
        display: flex;
        justify-content: center;
        padding: var(--more-pad, 10px);
    }
`;

/**
 * A request over the chat list (an invitation, a stranger's dropped
 * messages): a static row of picture, name, its lines and two buttons.
 */
export function requestRow(o: {
    cls?: string;
    jid: string;
    avatar: RowAvatar;
    title: unknown;
    lines: Array<{ cls: string; text: unknown } | null>;
    buttons: unknown;
}): TemplateResult {
    return html`<div class="row${o.cls ? ` ${o.cls}` : ''}" data-jid=${o.jid}>
        <aim-avatar .acc=${o.avatar.acc ?? ''} .jid=${o.avatar.jid ?? ''} .name=${o.avatar.name ?? ''}></aim-avatar>
        <span class="who">
            <span class="name">${o.title}</span>
            ${o.lines.map((l) => (l ? html`<span class="sub ${l.cls}">${l.text}</span>` : nothing))}
        </span>
        <span class="buttons">${o.buttons}</span>
    </div>`;
}

/** requestRow's look, with the card's label strip: the chat list's section strip and row rhythm. */
export const requestRowStyles = css`
    /* Rows of the list's own scroller, and nothing at all while
       there is nothing to show. */
    :host {
        display: contents;
    }

    .label {
        padding: 10px var(--list-gutter) 4px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
        line-height: 1.3;
    }

    .row {
        display: flex;
        align-items: center;
        /* The buttons keep their captions whole: a language with long
           captions wraps them under the name rather than crushing it. */
        flex-wrap: wrap;
        gap: 8px var(--list-gutter);
        padding: 8px var(--list-gutter);
        background: var(--surface);
    }

    .row aim-avatar {
        --size: 40px;
    }

    .who {
        flex: 1;
        min-width: 5em;
        display: flex;
        flex-direction: column;
    }

    .name {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .sub {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .buttons {
        display: flex;
        gap: 4px;
        flex: 0 0 auto;
        margin-left: auto;
    }
`;

/**
 * A pick row on formStyles' `.rows`: picture, `.two` (`.l1` over `.l2`) and
 * what trails it, inside `button.pick` when it opens, else in the <li>.
 */
export interface PickSpec {
    cls?: string;
    data?: Record<string, string | number | undefined>;
    /** Classes of the button beside 'pick'. */
    rowCls?: string;
    rowData?: Record<string, string | number | undefined>;
    avatar?: RowAvatar;
    /** Before the picture: a glyph. */
    lead?: unknown;
    title: unknown;
    /** In `.l1` after the title: (you). */
    after?: unknown;
    /** The lines under it; undefined leaves one out. */
    sub?: unknown;
    subCls?: string;
    sub2?: unknown;
    sub2Cls?: string;
    /** In the row after `.two`: buttons, chips. */
    trailing?: unknown;
    onOpen?: (e: MouseEvent) => void;
}

export function pickRow(o: PickSpec): TemplateResult {
    const a = o.avatar;
    const inner = html`${o.lead ?? nothing}${a
            ? html`<aim-avatar .acc=${a.acc ?? ''} .jid=${a.jid ?? ''} .name=${a.name ?? ''} ?room=${!!a.room} style=${a.size ? `--size:${a.size}px` : nothing}></aim-avatar>`
            : nothing}<span class="two"
            ><span class="l1">${o.title}${o.after ?? nothing}</span>${o.sub !== undefined ? html`<span class="l2 ${o.subCls ?? ''}">${o.sub}</span>` : nothing}${o.sub2 !== undefined
                ? html`<span class="l2 ${o.sub2Cls ?? ''}">${o.sub2}</span>`
                : nothing}</span
        >${o.trailing ?? nothing}`;
    return html`<li class=${o.cls || nothing} ${dataAttrs(o.data)}>
        ${o.onOpen ? html`<button class="pick ${o.rowCls ?? ''}" ${dataAttrs(o.rowData)} @click=${o.onOpen}>${inner}</button>` : inner}
    </li>`;
}

/** A search hit with its buttons at the end (`li.hit` in `.rows.hits`). */
export const hitStyles = css`
    .hit {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 0;
    }

    .hit .btn {
        flex: none;
    }
`;

export interface SearchFieldSpec {
    id: string;
    value: string;
    placeholder: string;
    /** A label for screen readers; the placeholder alone when absent. */
    label?: string;
    /** 'text' is a typed address as well (no autocomplete, no spelling). */
    type?: 'search' | 'text';
    /** The box's design: 'filter' (searchFieldStyles) by default. */
    cls?: string;
    iconSize?: number;
    autofocus?: boolean;
    onInput: (q: string) => void;
    /** Esc empties a field with words in it. */
    escClears?: boolean;
    /** Esc on an empty field (or on any, without escClears). */
    onEscape?: () => void;
    /** A <form> around it, submitted by Enter. */
    onSubmit?: (e: Event) => void;
    /** In the box after the input: a count. */
    after?: unknown;
}

/** A list's find field: the glass, the input and what the box holds after it. */
export function searchField(o: SearchFieldSpec): TemplateResult {
    const text = o.type === 'text';
    const key = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        if (o.escClears && o.value) o.onInput('');
        else if (o.onEscape) o.onEscape();
        else return;
        e.stopPropagation();
        e.preventDefault();
    };
    const body = html`${icon('search', o.iconSize ?? 15)}${o.label ? html`<label class="sr-only" for=${o.id}>${o.label}</label>` : nothing}
        <input
            id=${o.id}
            type=${o.type ?? 'search'}
            ?autofocus=${!!o.autofocus}
            autocomplete=${text ? 'off' : nothing}
            autocapitalize=${text ? 'off' : nothing}
            spellcheck=${text ? 'false' : nothing}
            placeholder=${o.placeholder}
            .value=${o.value}
            @input=${(e: Event) => o.onInput((e.target as HTMLInputElement).value)}
            @keydown=${o.escClears || o.onEscape ? key : nothing}
        />${o.after ?? nothing}`;
    const cls = o.cls ?? 'filter';
    return o.onSubmit ? html`<form class=${cls} @submit=${o.onSubmit}>${body}</form>` : html`<div class=${cls}>${body}</div>`;
}

/** searchField's 'filter' box: a field with the glass inside it; the list sets its margins. */
export const searchFieldStyles = css`
    .filter {
        position: relative;
        display: flex;
        align-items: center;
    }

    .filter > .icon {
        position: absolute;
        left: 9px;
        color: var(--text-dim);
        pointer-events: none;
    }

    .filter input {
        flex: 1;
        min-width: 0;
        padding-left: 30px;
    }
`;
