import { css } from 'lit';
import { chipStyles } from './primitives.js';

/**
 * What the contact and room sheets share: a labelled field, a caption, an
 * error line, a card, a chip, a list of tappable rows. `Caption.qml`,
 * `Card.qml` and the `TextField`/`Label` pairs of the Qt sheets, once.
 */
export const formStyles = css`
    .segmented {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        padding: 4px;
        border-radius: var(--radius-card);
        background: var(--field);
    }

    .segmented button {
        min-height: 38px;
        border: 0;
        border-radius: calc(var(--radius-card) - 3px);
        background: transparent;
        color: var(--text-dim);
        font: inherit;
        font-weight: 700;
        cursor: pointer;
    }

    .segmented button.on {
        background: var(--surface);
        color: var(--text-primary);
        box-shadow: 0 1px 3px rgb(0 0 0 / 0.15);
    }

    .field {
        display: grid;
        gap: 4px;
        margin-bottom: 12px;
    }

    .field > span,
    label.top {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    input[type='text'],
    input[type='password'],
    input[type='email'],
    input[type='search'],
    select {
        width: 100%;
        padding: 9px 10px;
        border: var(--hairline-width) solid var(--hairline);
        border-radius: var(--radius-control);
        background-color: var(--field);
        color: var(--text-primary);
        font: inherit;
    }

    /* Room for the chevron shared-styles.ts draws. */
    select {
        padding-right: 30px;
    }

    input:disabled,
    select:disabled {
        opacity: 0.55;
        cursor: default;
    }

    /* The browser's file field, its button drawn as the app's quiet one. */
    input[type='file']::file-selector-button {
        min-height: 36px;
        margin-inline-end: 10px;
        padding: 0 14px;
        border: var(--hairline-width) solid var(--hairline);
        border-radius: var(--radius-control);
        background: var(--field);
        color: var(--text-primary);
        font: inherit;
        font-weight: 600;
        cursor: pointer;
    }

    input:focus-visible,
    select:focus-visible {
        border-color: var(--accent);
    }

    .tick {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 12px;
    }

    .caption {
        margin: 0 0 10px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .error {
        margin: 6px 0;
        color: var(--negative);
        font-size: var(--font-size-small);
    }

    .row-inline {
        display: flex;
        gap: 8px;
        align-items: center;
    }

    .row-inline > input {
        flex: 1;
        min-width: 0;
    }

    .rule {
        height: 1px;
        margin: 14px 0;
        background: var(--hairline);
    }

    .card {
        display: grid;
        gap: 10px;
        padding: 14px;
        margin-bottom: 14px;
        border-radius: var(--radius-card);
        background: var(--background);
        border: var(--hairline-width) solid var(--hairline);
    }

    .card h3 {
        margin: 0;
        font-size: var(--font-size-large);
    }

    ${chipStyles}

    .rows {
        list-style: none;
        margin: 0;
        padding: 0;
    }

    /* The primitives' list row (primitives.ts .list .row). */
    .rows button.pick {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: var(--row-height);
        padding: 8px 10px;
        text-align: left;
        border-radius: var(--radius-control);
    }

    .rows button.pick:hover {
        background: var(--menu-hover);
    }

    /* Block boxes, so the ellipsis applies (WebKitGTK ignores it inline). */
    .two {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }

    .two > .l1,
    .two > .l2 {
        display: block;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .two > .l2 {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }
`;

/**
 * A search box: the glass, the words, and what else the box holds (a cross,
 * a counter), drawn as the app's text field above -- the field's fill, a
 * hairline edge, the control's corners, and the edge in the accent while
 * the caret is in it -- not a ring of its own: a box-shadow ring was cut
 * off by a row that clips (the chat list's pull) and drew a 1.5 px line
 * half-blurred at 1x. The component sets its height and margins. A button
 * in it keeps its keyboard outline inside itself, off the box's edge.
 */
export const searchBoxStyles = css`
    .search-box {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 10px;
        border: var(--hairline-width) solid var(--hairline);
        border-radius: var(--radius-control);
        background: var(--field);
        color: var(--text-dim);
    }

    .search-box:focus-within {
        border-color: var(--accent);
    }

    .search-box button:focus-visible {
        outline-offset: -2px;
    }

    .search-box input {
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
`;
