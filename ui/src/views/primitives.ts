import { css, html, nothing, type TemplateResult } from 'lit';
import { icon } from './icon.js';

/**
 * The UI primitives (docs/ui-primitives.md): the pieces every dialog and
 * every panel beside the chat is built from, drawn once. A view adopts
 * `ui` with `sharedStyles` (buttons, tools, focus) and writes markup with
 * these classes; it keeps only the rules no other view could use.
 *
 *   .sec            a section's heading, dim, 12px, 16px in (`sec()`)
 *   .hr             the hairline between sections
 *   .row            a row: 48px at least, 16px in, 14px from icon to words;
 *                   .row.compact 40px (the drawer)
 *                   (.ic, .tx > .t1 + .t2, .chev); `.on` picked
 *   .list           rows inset 6px with rounded hovers (a picker's)
 *   .check          the round mark at a picked row's end (`check()`)
 *   .field          a caption over a value (.lb, .tx), a dim line under it (.note), tools at its end
 *   .tiles > .tile  equal buttons, a glyph over a word
 *   .switch         a toggle (role=switch, aria-checked)
 *   checkbox, radio the engine's own in the accent
 *   .chip, .chip.acc a small label
 *   .search         a search field: the glass, the input, a clear
 *   .empty          what a list says with nothing in it
 *   .foot, .hint    a sheet's bottom bar: a hint, then its buttons
 */
/** The toggle alone, for a view that draws no other primitive (the drawer). */
export const switchStyles = css`
    .switch {
        position: relative;
        flex: none;
        width: 36px;
        height: 20px;
        border-radius: 5px;
        background: var(--field);
        box-shadow: inset 0 0 0 1px var(--hairline2);
        transition: background 140ms;
    }

    .switch::after {
        content: '';
        position: absolute;
        top: 3px;
        left: 3px;
        width: 14px;
        height: 14px;
        border-radius: 3px;
        background: var(--text-dim);
        transition:
            transform 140ms,
            background 140ms;
    }

    /* A checkbox drawn as one (a form's own value: a room's autojoin). */
    input.switch {
        appearance: none;
        -webkit-appearance: none;
        margin: 0;
        cursor: pointer;
    }

    .switch[aria-checked='true'],
    input.switch:checked {
        background: var(--accent-fill);
        box-shadow: inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 12%));
    }

    .switch[aria-checked='true']::after,
    input.switch:checked::after {
        background: #ffffff;
        transform: translateX(16px);
    }

    .switch:disabled {
        opacity: 0.5;
        cursor: default;
    }
`;

/** What a list says with nothing in it (list-row.ts listEmpty); a list sets --empty-pad, --empty-margin, --empty-align. */
export const emptyStyles = css`
    .empty {
        margin: var(--empty-margin, 0);
        padding: var(--empty-pad, 18px var(--list-gutter));
        color: var(--text-dim);
        text-align: var(--empty-align, center);
    }
`;

/** The small label, for views on form-styles.ts as well. */
export const chipStyles = css`
    .chip {
        display: inline-block;
        flex: none;
        padding: 1px 6px;
        border-radius: var(--radius-label);
        background: var(--field);
        color: var(--text-dim);
        font-size: var(--font-size-tiny);
        font-weight: 600;
        line-height: 1.45;
        white-space: nowrap;
    }

    /* The accent as a fill under white words (--text-on-accent, 4.5:1 in
       every scheme, Night and Day: state/accent.ts readableAccent). The
       accent as words on its own wash read under 4.5:1 in some (the owner,
       rc4: Room details' count and Owner chips). */
    .chip.acc {
        background: var(--accent-fill);
        color: var(--text-on-accent);
    }
`;

export const ui = css`
    .sec {
        display: flex;
        align-items: baseline;
        gap: 6px;
        margin: 0;
        padding: 12px var(--row-inset) 4px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
        list-style: none;
    }

    .sec .n,
    .sec .aside {
        font-weight: 400;
    }

    .sec .n::before {
        content: '· ';
    }

    .hr {
        height: var(--hairline-width);
        margin: 8px var(--row-inset);
        background: var(--hairline);
        border: 0;
    }

    .row {
        display: flex;
        align-items: center;
        gap: var(--row-gap);
        width: 100%;
        min-height: var(--row-height);
        padding: var(--row-pad-block) var(--row-inset);
        margin: 0;
        border-radius: 0;
        color: inherit;
        text-align: start;
    }

    /* Compact: a list of many short entries that must fit one screen (the drawer). Settings rows stay full height. */
    .row.compact {
        min-height: var(--row-height-compact);
        padding-block: 0;
    }

    button.row:not(:disabled),
    .row.can {
        cursor: pointer;
    }

    button.row:hover:not(:disabled),
    .row.can:hover {
        background: var(--menu-hover);
    }

    /* Pressed: a step past the hover, for a tap that gets no hover. */
    button.row:active:not(:disabled),
    .row.can:active {
        background: var(--hover2);
    }

    .row:focus-visible {
        outline-offset: -2px;
    }

    .row:disabled {
        opacity: 0.5;
        cursor: default;
    }

    .row.on,
    .row[aria-pressed='true'],
    .row.on:hover,
    .row[aria-pressed='true']:hover {
        background: var(--pick);
    }

    .row .ic,
    .row .chev {
        flex: none;
        display: grid;
        color: var(--text-dim);
    }

    .row .tx {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }

    .row .t1,
    .row .t2 {
        display: block;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    .row .t2 {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        line-height: 1.35;
    }

    .row .t2.wrap {
        white-space: normal;
    }

    /* settings-rows.ts' rows (toggleRow, actionRow...): a title over a
       subtitle, both wrapping. */
    .row .text {
        flex: 1 1 auto;
        min-width: 0;
        display: grid;
        gap: 2px;
    }

    .row .title {
        line-height: 1.35;
        overflow-wrap: anywhere;
    }

    .row .sub {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        line-height: 1.35;
        overflow-wrap: anywhere;
    }

    /* A page of sections (a person's, a room's): settings-rows' cards
       drawn flat, the section's title its heading, a hairline 16px in
       between them; the rows without rules. */
    .flat > .card {
        border: 0;
        border-radius: 0;
        background: linear-gradient(var(--hairline), var(--hairline)) no-repeat top / calc(100% - 2 * var(--row-inset)) var(--hairline-width);
        padding-top: 8px;
    }

    .flat > .card > header {
        padding: 12px var(--row-inset) 4px;
    }

    .flat > .card > header h3 {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
    }

    .flat .rows > * + * {
        border-top: 0;
    }

    /* ...and not in a box of their own (settings-rows' sections have one). */
    .flat .rows {
        border: 0;
        border-radius: 0;
        background: none;
    }

    .list {
        display: flex;
        flex-direction: column;
        gap: 2px;
        list-style: none;
        margin: 0;
        padding: 0 8px 8px;
    }

    .list > li {
        list-style: none;
    }

    /* The kit's inset row: 56px, 10px in, the control's corners. */
    .list .row {
        min-height: 56px;
        padding-inline: 10px;
        border-radius: var(--radius-control);
        gap: 12px;
    }

    .list .sec {
        padding-inline: 10px;
    }

    .check {
        flex: none;
        display: grid;
        place-items: center;
        width: 20px;
        height: 20px;
        border-radius: 5px;
        box-shadow: inset 0 0 0 2px var(--hairline2);
        color: var(--text-on-accent);
    }

    .check > svg {
        visibility: hidden;
    }

    .on .check,
    [aria-pressed='true'] .check {
        background: var(--accent-fill);
        box-shadow: none;
    }

    .on .check > svg,
    [aria-pressed='true'] .check > svg {
        visibility: visible;
    }

    /* Single-select: no mark until picked. */
    .one .check {
        visibility: hidden;
    }

    .one .on .check,
    .one [aria-pressed='true'] .check {
        visibility: visible;
    }

    .field {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        padding: 8px var(--row-inset);
    }

    .field .tx {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        color: var(--text-primary);
        font-size: var(--font-size);
        overflow-wrap: anywhere;
    }

    .field .lb,
    .field .note {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .tiles {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: 8px;
        padding: 0 var(--row-inset);
    }

    .tile {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-width: 0;
        min-height: 64px;
        padding: 6px 2px;
        border-radius: var(--radius-control);
        background: var(--field);
        color: var(--text-primary);
        font-size: var(--font-size-small);
        box-shadow: inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 4%));
    }

    .tile > svg {
        color: var(--accent);
    }

    .tile:hover:not(:disabled) {
        background: var(--hover2);
    }

    .tile:disabled {
        opacity: 0.5;
        cursor: default;
    }

    ${switchStyles}

    input[type='checkbox']:not(.switch),
    input[type='radio'] {
        flex: none;
        width: 16px;
        height: 16px;
        margin: 0;
        accent-color: var(--accent-fill);
    }

    ${chipStyles}

    .search {
        display: flex;
        align-items: center;
        gap: 10px;
        height: 38px;
        padding: 0 6px 0 12px;
        border-radius: var(--radius-control);
        background: var(--field);
        color: var(--text-dim);
        box-shadow: inset 0 0 0 1px transparent;
    }

    .search:focus-within {
        box-shadow: inset 0 0 0 1px var(--accent);
    }

    .search input {
        flex: 1;
        min-width: 0;
        height: 100%;
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--text-primary);
        font: inherit;
        outline: none;
    }

    .search input::placeholder {
        color: var(--text-dim);
    }

    ${emptyStyles}

    .foot {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        width: 100%;
    }

    .foot .hint {
        flex: 1;
        min-width: 0;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }

    @media (max-width: 720px) {
        .foot .hint,
        .foot .cancel {
            display: none;
        }

        .foot .btn {
            flex: 1;
        }
    }
`;

/** A section's heading, with its count after a dot when given. */
export function sec(title: unknown, count?: number | null, cls = ''): TemplateResult {
    return html`<h3 class="sec ${cls}">${title}${count == null ? nothing : html` <span class="n">${count}</span>`}</h3>`;
}

/** The round mark at the end of a row that can be picked. */
export const check = html`<span class="check">${icon('check', 12)}</span>`;
