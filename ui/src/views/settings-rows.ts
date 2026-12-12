import { css, html, nothing, type TemplateResult } from 'lit';
import { icon, iconElements, strokeFor, type IconName } from './icon.js';

/**
 * The settings pages' vocabulary, drawn once: a card with a title and a
 * one-line description, and inside it rows of a few fixed kinds, hairlines
 * between them. Preferences and the account page are built from nothing
 * else, so the two look like one application and a change to a row's
 * height or padding is a change in one place. The Qt client's settings pages
 * are laid out the same way, from the same kinds.
 *
 * Helpers rather than elements: a row renders into the page that calls it,
 * so its controls keep their classes and ids in that page's shadow root,
 * where the page's tests (and the WebKit smoke) find them.
 *
 * The kinds:
 *   toggleRow  title, optional subtitle, a switch on the right
 *   choiceRow  title, optional subtitle, a segmented control below or a select on the right
 *   actionRow  title, optional subtitle, a chevron or a button on the right
 *   infoRow    a label and a value
 *   fieldRow   a label over a text control (the account page's inputs)
 *   noteRow    one dim sentence, for a card that has something to say and nothing to set
 *   blockRow   anything else, padded like a row (the palette picker, the trust list)
 */

type Text = string | TemplateResult;

/**
 * The switch `toggleRow` draws, on its own for a page whose cards are not
 * these (muc-details.ts's modern-only switch); `settingsStyles` has it too.
 */
export const switchStyles = css`
    /* The switch: a 40x24 track, the knob slides 16px. */
    .switch {
        position: relative;
        flex: 0 0 auto;
        width: 40px;
        height: 24px;
        border-radius: var(--radius-control);
        background: var(--field);
        box-shadow: inset 0 0 0 2px var(--text-dim);
        transition:
            background 140ms,
            box-shadow 140ms;
    }

    /* The knob a rounded square, as the track. */
    .switch::after {
        content: '';
        position: absolute;
        top: 4px;
        left: 4px;
        width: 16px;
        height: 16px;
        border-radius: 3px;
        background: var(--text-dim);
        transition:
            transform 140ms,
            background 140ms;
    }

    .switch[aria-checked='true'] {
        background: var(--accent);
        box-shadow: inset 0 0 0 2px var(--accent);
    }

    .switch[aria-checked='true']::after {
        background: #ffffff;
        transform: translateX(16px);
    }

    /* A switch that cannot be flipped now greys its words too. */
    .row.toggle.disabled .title {
        color: var(--text-dim);
    }

    .switch:disabled {
        opacity: 0.5;
        cursor: default;
    }
`;

export const settingsStyles = css`
    .settings {
        display: grid;
        gap: 16px;
        width: 100%;
        max-width: 640px;
        margin: 0 auto;
    }

    .card {
        display: grid;
        margin: 0;
        padding: 0;
        border-radius: var(--radius-card);
        background: var(--surface);
        border: var(--hairline-width) solid var(--hairline);
        overflow: hidden;
    }

    /* The rows' rhythm is theme.css's --row-*, the drawer's (drawer.ts):
       words and headings --row-inset in from the card's edge. */
    .card > header {
        display: grid;
        gap: 2px;
        padding: 16px var(--row-inset) 6px;
    }

    .card > header h3 {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        line-height: 1.3;
    }

    .card > header h3 {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
    }

    .where {
        flex: 0 0 auto;
        font-size: 11px;
        font-weight: 400;
        letter-spacing: 0;
        text-transform: none;
        color: var(--text-dim);
    }

    .card > header .desc {
        margin: 0;
        font-size: var(--font-size-small);
        color: var(--text-dim);
    }

    .card.danger > header h3 {
        color: var(--negative);
    }

    /* One column no wider than the card: without it the column takes the
       widest row's min-content (a segmented control with long labels) and
       the rows' switches end up past the card's edge at phone width. */
    .rows {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
    }

    .rows > * + * {
        border-top: var(--hairline-width) solid var(--hairline);
    }

    .row {
        display: flex;
        align-items: center;
        gap: var(--row-gap);
        min-height: var(--row-height);
        padding: var(--row-pad-block) var(--row-inset);
        margin: 0;
        text-align: left;
        color: inherit;
        width: 100%;
    }

    .row.stack {
        flex-direction: column;
        align-items: stretch;
        gap: 10px;
    }

    .row.block {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 10px;
    }

    .row .text {
        flex: 1 1 auto;
        min-width: 0;
        display: grid;
        gap: 2px;
    }

    .row .title {
        font-size: var(--font-size);
        line-height: 1.35;
        overflow-wrap: anywhere;
    }

    .row .sub {
        font-size: var(--font-size-small);
        line-height: 1.35;
        color: var(--text-dim);
        overflow-wrap: anywhere;
    }

    .row .trail {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: 60%;
    }

    .row .value {
        font-size: var(--font-size);
        color: var(--text-dim);
        text-align: right;
        overflow-wrap: anywhere;
    }

    .row .value.mono {
        font-family: var(--font-mono);
        font-size: var(--font-size-small);
    }

    .row.note {
        display: block;
        min-height: 0;
        font-size: var(--font-size-small);
        color: var(--text-dim);
    }

    .row.sublabel {
        min-height: 0;
        padding-top: 14px;
        padding-bottom: 2px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--text-dim);
    }

    /* Under a card: where a setting that belongs to its subject is found. */
    .see-also {
        margin: -16px var(--row-inset) 0;
        font-size: var(--font-size-small);
        line-height: 1.5;
        color: var(--text-dim);
    }

    .see-also button {
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        color: var(--accent);
        text-decoration: underline;
        text-underline-offset: 3px;
        cursor: pointer;
    }

    /* The row a link led to: washed in the accent for a moment. */
    @keyframes landed {
        from {
            background-color: color-mix(in srgb, var(--accent) 28%, transparent);
        }
        to {
            background-color: transparent;
        }
    }

    .row.landed,
    .child.landed > .row {
        animation: landed 1400ms ease-out;
    }

    /* A card that folds: its first row is the button that opens it. */
    .fold-head .glyph {
        flex: 0 0 auto;
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 8px;
        background: var(--field);
    }

    .fold-head:hover .glyph {
        background: var(--accent);
        color: var(--on-accent, #fff);
    }

    .fold-head .title {
        font-weight: 600;
    }

    /* A pick among the accounts: a chip each, its picture and its name. */
    .acc-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }

    .acc-chip {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        max-width: 100%;
        padding: 4px 14px 4px 4px;
        border-radius: 999px;
        border: var(--hairline-width) solid var(--hairline);
        background: var(--field);
        color: var(--text-dim);
        font-size: var(--font-size-small);
        cursor: pointer;
    }

    .acc-chip .name {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    .acc-chip .jid {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        font-weight: 400;
        color: var(--text-dim);
    }

    .acc-chip:hover {
        color: var(--text-primary);
    }

    .acc-chip[aria-checked='true'] {
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 18%, var(--surface));
        color: var(--accent);
        font-weight: 600;
    }

    /* The heading of a part of a page, over its cards. */
    .part-title {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 4px 0 -8px;
        padding: 0 var(--row-inset) 8px;
        font-size: 16px;
        font-weight: 600;
        color: var(--accent);
        border-bottom: var(--hairline-width) solid var(--hairline);
    }

    /* Rows an element of its own draws into a card. */
    .rows > aim-notification-settings {
        display: contents;
    }

    .rows > aim-notification-settings > * {
        border-top: var(--hairline-width) solid var(--hairline);
    }

    .row.note.error {
        color: var(--negative);
    }

    /* An action row is the button. */
    button.row {
        cursor: pointer;
        border: 0;
        background: none;
        font: inherit;
    }

    button.row:hover:not(:disabled) {
        background: var(--menu-hover);
    }

    button.row:disabled {
        opacity: 0.5;
        cursor: default;
    }

    .row.danger .title {
        color: var(--negative);
    }

    .row .chevron {
        color: var(--text-dim);
    }

    .row .chevron[data-open='true'] {
        transform: rotate(90deg);
    }

    .row .btn {
        white-space: nowrap;
    }

    ${switchStyles}

    /* The segmented control: one track, equal segments where the words let
       them be. A segment is never narrower than its longest word, so a
       label wraps between words and never inside one ("Unlimite d" on a
       360 px phone, interop batch 1); should the words of all the segments
       not fit one line, the last ones go to a second. */
    .seg {
        display: flex;
        flex-wrap: wrap;
        width: 100%;
        padding: 3px;
        border-radius: var(--radius-control);
        background: var(--field);
        border: var(--hairline-width) solid var(--hairline);
    }

    .seg button {
        flex: 1 1 0;
        min-width: min-content;
        padding: 6px 8px;
        border-radius: var(--radius-control);
        font-size: var(--font-size-small);
        line-height: 1.25;
        color: var(--text-dim);
        /* A label longer than its segment wraps between its words rather
           than being cut (Russian, Estonian at phone width). */
        white-space: normal;
        overflow-wrap: normal;
        hyphens: manual;
    }

    .seg button:hover:not([aria-checked='true']):not(:disabled) {
        color: var(--text-primary);
    }

    .seg button:disabled {
        opacity: 0.55;
        cursor: default;
    }

    .seg button[aria-checked='true'] {
        background: var(--surface);
        color: var(--text-primary);
        font-weight: 600;
        box-shadow: var(--shadow-raised);
    }

    /*
     * The desktop preferences dialog's pane (\`.settings.paned\`): a card is a
     * section under a small upper-case heading, its rows in a box of the
     * window's colour; the description is the help line under the heading,
     * and a picked segment wears the accent.
     */
    .settings.paned {
        gap: 28px;
        max-width: 760px;
        margin: 0;
    }

    .paned .card {
        gap: 8px;
        background: none;
        border: 0;
        border-radius: 0;
        overflow: visible;
    }

    .paned .card > header {
        padding: 0 var(--row-inset);
    }

    .paned .card > header h3 {
        font-size: var(--font-size-small);
        font-weight: 600;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--text-dim);
    }

    .paned .card.danger > header h3 {
        color: var(--negative);
    }

    .paned .rows {
        border-radius: var(--radius-card);
        background: var(--background);
        border: var(--hairline-width) solid var(--hairline);
        overflow: hidden;
    }

    .paned .seg {
        padding: 4px;
        border-radius: var(--radius-card);
        background: var(--surface);
    }

    .paned .seg button {
        padding: 8px;
        border-radius: var(--radius-control);
    }

    .paned .seg button[aria-checked='true'] {
        background: color-mix(in srgb, var(--accent) 18%, var(--surface));
        color: var(--accent);
        box-shadow: none;
    }

    /* Inputs and selects, one look. */
    .row input:not([type='checkbox']):not([type='file']),
    .row select {
        width: 100%;
        min-width: 0;
        padding: 8px 10px;
        border: var(--hairline-width) solid var(--hairline);
        border-radius: var(--radius-control);
        background-color: var(--field);
        color: var(--text-primary);
        font: inherit;
    }

    /* Room for the chevron shared-styles.ts draws. */
    .row select {
        padding-right: 30px;
    }

    .row input:focus-visible,
    .row select:focus-visible {
        border-color: var(--accent);
        outline: none;
    }

    .row .trail select {
        width: auto;
        max-width: 100%;
        padding: 6px 30px 6px 10px;
    }


    /*
     * Every select at the end of a row is one width, so in a card of them
     * (the call devices, the log level beside the lock timeout) their left
     * edges line up whatever they hold; a longer name is cut with an
     * ellipsis, whole in the select's tooltip.
     */
    .row.choice .trail {
        flex: 0 0 auto;
        width: min(240px, 50%);
        max-width: none;
        justify-content: flex-end;
    }

    .row.choice .trail select {
        width: 100%;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    .row.field {
        display: grid;
        gap: 6px;
    }

    .row.field .label {
        font-size: var(--font-size-small);
        color: var(--text-dim);
    }

    .row.field .hint {
        font-size: var(--font-size-small);
        color: var(--text-dim);
    }

    .row.field .pair {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
    }

    .row.field .pair label {
        display: grid;
        gap: 6px;
    }
`;

/** A small chevron, pointing right; `open` turns it down. */
export function chevron(open?: boolean): TemplateResult {
    return html`<svg
        class="chevron"
        data-open=${open === undefined ? nothing : open ? 'true' : 'false'}
        width="20"
        height="20"
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        fill="none"
        stroke="currentColor"
        stroke-width=${strokeFor(20)}
        stroke-linecap="round"
        stroke-linejoin="round"
    >
        ${iconElements('chevronRight')}
    </svg>`;
}

function text(title: Text, subtitle?: Text): TemplateResult {
    return html`<span class="text">
        <span class="title">${title}</span>
        ${subtitle ? html`<span class="sub">${subtitle}</span>` : nothing}
    </span>`;
}

export interface CardOptions {
    title: string;
    desc?: Text;
    /** Extra classes on the card, for tests and for `danger`. */
    cls?: string;
    /** Given, the card is a form and this handles its submit. */
    onSubmit?: (e: Event) => void;
    /** Drawn after the rows, outside them (a hidden submit button). */
    tail?: TemplateResult;
    /** No heading drawn (the page's own title says it); `title` still names the card to a screen reader. */
    bare?: boolean;
    /** A quiet word at the end of the heading: where the card's settings are kept. */
    mark?: Text;
    /** Words Settings' search also finds the card by, never drawn: what its rows name only in some states. */
    keywords?: string;
}

/** A card: title, description, rows. `rows` may hold `nothing` for rows left out. */
export function card(o: CardOptions, rows: unknown[]): TemplateResult {
    const body = html`${o.bare && !o.desc
            ? nothing
            : html`<header>
                  ${o.bare ? nothing : html`<h3>${o.title}${o.mark ? html`<span class="where">${o.mark}</span>` : nothing}</h3>`} ${o.desc ? html`<p class="desc">${o.desc}</p>` : nothing}
              </header>`}
        <div class="rows">${rows}</div>
        ${o.tail ?? nothing}`;
    const cls = `card ${o.cls ?? ''}`;
    return o.onSubmit
        ? html`<form class=${cls} aria-label=${o.title} data-keywords=${o.keywords ?? nothing} @submit=${o.onSubmit}>${body}</form>`
        : html`<section class=${cls} aria-label=${o.title} data-keywords=${o.keywords ?? nothing}>${body}</section>`;
}

export interface ToggleRow {
    title: Text;
    subtitle?: Text;
    checked: boolean;
    onChange: (checked: boolean) => void;
    /** Classes on the switch itself, which is what a test flips. */
    cls?: string;
    disabled?: boolean;
    /** A change is on its way (`aria-busy`); the switch still shows the value before it. */
    busy?: boolean;
    /** More words Settings' search finds the row by (`data-keywords`, preferences.ts #filter), not drawn. */
    keywords?: string;
}

/** A switch on the right; the row's text is its label. */
export function toggleRow(o: ToggleRow): TemplateResult {
    return html`<div class="row toggle ${o.disabled ? 'disabled' : ''}" data-keywords=${o.keywords ?? nothing}>
        ${text(o.title, o.subtitle)}
        <button
            type="button"
            class="switch ${o.cls ?? ''}"
            role="switch"
            aria-checked=${o.checked ? 'true' : 'false'}
            aria-label=${typeof o.title === 'string' ? o.title : nothing}
            aria-busy=${o.busy ? 'true' : nothing}
            ?disabled=${o.disabled}
            @click=${() => o.onChange(!o.checked)}
        ></button>
    </div>`;
}

export interface ChoiceRow<T extends string | number> {
    title: Text;
    subtitle?: Text;
    /** `data-group` on the control, so a test can find it. */
    name: string;
    options: ReadonlyArray<{ label: string; value: T }>;
    value: T;
    onPick: (value: T) => void;
    /** A segmented control fills a line under the title; a select sits on the right. */
    control?: 'segmented' | 'select';
    /** Greyed and not pickable (offline, or a choice on its way). */
    disabled?: boolean;
    /** Classes on the row. */
    cls?: string;
}

/** A pick among a few values. Segmented for up to four short labels, a select for more. */
export function choiceRow<T extends string | number>(o: ChoiceRow<T>): TemplateResult {
    const control = o.control ?? (o.options.length <= 4 ? 'segmented' : 'select');
    if (control === 'select') {
        return html`<label class="row choice ${o.cls ?? ''}">
            ${text(o.title, o.subtitle)}
            <span class="trail">
                <select
                    data-group=${o.name}
                    ?disabled=${o.disabled}
                    title=${o.options.find((x) => x.value === o.value)?.label ?? ''}
                    .value=${String(o.value)}
                    @change=${(e: Event) => {
                        const raw = (e.target as HTMLSelectElement).value;
                        const hit = o.options.find((x) => String(x.value) === raw);
                        if (hit) o.onPick(hit.value);
                    }}
                >
                    ${o.options.map(
                        (x) => html`<option value=${String(x.value)} ?selected=${x.value === o.value}>${x.label}</option>`,
                    )}
                </select>
            </span>
        </label>`;
    }
    return html`<div class="row choice stack ${o.cls ?? ''}">
        ${text(o.title, o.subtitle)}
        <div class="seg" role="radiogroup" data-group=${o.name} aria-label=${typeof o.title === 'string' ? o.title : nothing} @keydown=${groupKeys}>
            ${o.options.map(
                (x) => html`<button
                    type="button"
                    role="radio"
                    data-value=${String(x.value)}
                    aria-checked=${x.value === o.value ? 'true' : 'false'}
                    ?disabled=${o.disabled}
                    @click=${() => o.onPick(x.value)}
                >
                    ${x.label}
                </button>`,
            )}
        </div>
    </div>`;
}

export interface ActionRow {
    title: Text;
    subtitle?: Text;
    onClick: () => void;
    /** Classes on the row, which is the button. */
    cls?: string;
    danger?: boolean;
    disabled?: boolean;
    /** A glyph ahead of the words, in a `.glyph` the owner styles. */
    glyph?: IconName;
    /** A chevron (the default), a labelled button, or nothing. */
    trailing?: 'chevron' | 'none' | { button: string };
    /** For a disclosure: the chevron turns and `aria-expanded` is set. */
    expanded?: boolean;
    /** `aria-controls`, for a disclosure. */
    controls?: string;
    id?: string;
    /** `data-value` on the row: which of several alike rows it is (a test finds it by it). */
    value?: string;
}

/** The whole row is the button. */
export function actionRow(o: ActionRow): TemplateResult {
    const trailing = o.trailing ?? 'chevron';
    return html`<button
        type="button"
        id=${o.id ?? nothing}
        class="row action ${o.cls ?? ''} ${o.danger ? 'danger' : ''}"
        ?disabled=${o.disabled}
        aria-expanded=${o.expanded === undefined ? nothing : o.expanded ? 'true' : 'false'}
        aria-controls=${o.controls ?? nothing}
        data-value=${o.value ?? nothing}
        @click=${o.onClick}
    >
        ${o.glyph ? html`<span class="glyph">${icon(o.glyph, 20)}</span>` : nothing} ${text(o.title, o.subtitle)}
        ${trailing === 'chevron'
            ? html`<span class="trail">${chevron(o.expanded)}</span>`
            : trailing === 'none'
              ? nothing
              : html`<span class="trail"><span class="btn btn--quiet">${trailing.button}</span></span>`}
    </button>`;
}

export interface InfoRow {
    label: Text;
    value: Text;
    subtitle?: Text;
    /** Classes on the row. */
    cls?: string;
    /** Drawn in the monospace face (a path, a fingerprint). */
    mono?: boolean;
    /** Given, the row is a button doing this (copying the value, say). */
    onClick?: () => void;
    title?: string;
}

/** A label and its value. */
export function infoRow(o: InfoRow): TemplateResult {
    const inner = html`${text(o.label, o.subtitle)}
        <span class="trail"><span class="value ${o.mono ? 'mono' : ''}">${o.value}</span></span>`;
    return o.onClick
        ? html`<button type="button" class="row info ${o.cls ?? ''}" title=${o.title ?? nothing} @click=${o.onClick}>
              ${inner}
          </button>`
        : html`<div class="row info ${o.cls ?? ''}">${inner}</div>`;
}

export interface FieldRow {
    label: Text;
    control: TemplateResult;
    hint?: Text;
    cls?: string;
    /** `for` on the label, the control's id. */
    htmlFor?: string;
    id?: string;
}

/** A label over a text control, with an optional hint under it. */
export function fieldRow(o: FieldRow): TemplateResult {
    return html`<div class="row field ${o.cls ?? ''}" id=${o.id ?? nothing}>
        <label class="label" for=${o.htmlFor ?? nothing}>${o.label}</label>
        ${o.control}
        ${o.hint ? html`<span class="hint">${o.hint}</span>` : nothing}
    </div>`;
}

/** One dim sentence; `error` draws it in the negative colour and announces it. */
export function noteRow(body: Text, o: { cls?: string; error?: boolean } = {}): TemplateResult {
    return html`<p class="row note ${o.cls ?? ''} ${o.error ? 'error' : ''}" role=${o.error ? 'alert' : nothing}>${body}</p>`;
}

/** A row that depends on the one above it, in line with it (the user, 2026-11-30: a flat list); a search lands on it whole. `nothing` stays nothing. */
export function childRow(row: unknown): unknown {
    return row === nothing || row === undefined || row === null ? nothing : html`<div class="child">${row}</div>`;
}

/** A quiet label over the rows below it, inside one card. */
export function labelRow(body: Text): TemplateResult {
    return html`<div class="row sublabel">${body}</div>`;
}

/** Anything else, padded like a row. */
export function blockRow(body: unknown, cls = ''): TemplateResult {
    return html`<div class="row block ${cls}">${body}</div>`;
}

/**
 * Arrow keys in a radiogroup or a tablist (WAI-ARIA's pattern): Right/Down
 * move to the next choice, Left/Up to the one before, round the ends, and
 * Home/End to the first and last, each picking it as a click would. Put on
 * the group as `@keydown=${groupKeys}`; its own `[role=radio]` and
 * `[role=tab]` children are the choices.
 */
export function groupKeys(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const box = e.currentTarget as HTMLElement;
    const items = [...box.querySelectorAll<HTMLButtonElement>(':scope > [role="radio"], :scope > [role="tab"]')].filter((x) => !x.disabled);
    if (!items.length) return;
    const at = items.findIndex((x) => x === e.target || x.contains(e.target as Node));
    const last = items.length - 1;
    let next: number;
    switch (e.key) {
        case 'ArrowRight':
        case 'ArrowDown':
            next = at < 0 ? 0 : at === last ? 0 : at + 1;
            break;
        case 'ArrowLeft':
        case 'ArrowUp':
            next = at <= 0 ? last : at - 1;
            break;
        case 'Home':
            next = 0;
            break;
        case 'End':
            next = last;
            break;
        default:
            return;
    }
    e.preventDefault();
    const to = items[next]!;
    to.focus();
    if (next !== at) to.click();
}
