import { css } from 'lit';

/**
 * The handful of rules more than one component needs. Everything else lives
 * in the component that draws it.
 *
 * Custom properties cross a shadow boundary, so a component never re-declares
 * a palette token -- it reads `var(--accent)` and the value comes from
 * `data-theme` on <html> (see `styles/theme.css`).
 */
export const sharedStyles = css`
    :host {
        font-family: var(--font);
        font-size: var(--font-size);
        line-height: var(--line-height);
        color: var(--text-primary);
        box-sizing: border-box;
    }

    *,
    *::before,
    *::after {
        box-sizing: inherit;
    }

    /* What is typed into stays selectable where app.css turns selection off
       for a touch screen (the long-press handles). */
    input,
    textarea,
    [contenteditable]:not([contenteditable='false']) {
        -webkit-user-select: text;
        user-select: text;
        -webkit-touch-callout: default;
    }

    button {
        font: inherit;
        color: inherit;
        background: none;
        border: 0;
        padding: 0;
        cursor: pointer;
    }

    .btn {
        padding: 8px 14px;
        border-radius: var(--radius-control);
        background: var(--accent);
        color: var(--text-on-accent);
        font-weight: 600;
    }

    .btn:hover {
        background: var(--accent-deep);
    }

    .btn:disabled {
        opacity: 0.5;
        cursor: default;
    }

    .btn--quiet {
        background: transparent;
        color: var(--text-primary);
    }

    .btn--quiet:hover {
        background: var(--menu-hover);
    }

    /* A round button around one glyph, the same everywhere: the list's
       compose, the rail's plus, a header's call and search. The glyph is
       drawn at --icon-size by icon(); pass nothing bigger. */
    .icon-btn {
        display: grid;
        place-items: center;
        width: var(--icon-button);
        height: var(--icon-button);
        border-radius: 50%;
        color: var(--text-dim);
        flex: 0 0 auto;
    }

    .icon-btn:hover {
        background: var(--menu-hover);
        color: var(--text-primary);
    }

    .icon-btn:disabled {
        opacity: 0.4;
        cursor: default;
        background: none;
    }

    /* A toolbar's button: a header's call, search and details, a sheet's
       close, a search bar's arrows. Smaller and squarer than .icon-btn,
       dim until hovered, a glyph of --tool-icon inside (icon(name, 18)). */
    .tool {
        display: grid;
        place-items: center;
        width: var(--tool-button);
        height: var(--tool-button);
        border-radius: var(--radius-control);
        color: var(--text-dim);
        flex: 0 0 auto;
    }

    .tool:hover:not(:disabled),
    .tool:focus-visible {
        background: var(--menu-hover);
        color: var(--text-primary);
    }

    .tool:disabled {
        opacity: 0.4;
        cursor: default;
        background: none;
    }

    /* A header's row of tools, hugging the far edge with a small gap. */
    .tools {
        display: flex;
        align-items: center;
        gap: 2px;
        margin-left: auto;
        flex: 0 0 auto;
    }

    /* The destructive button, one definition for every dialog and sheet. */
    .btn--danger {
        background: var(--negative);
        color: #fff;
    }

    .btn--danger:hover {
        background: var(--negative);
        filter: brightness(0.92);
    }

    .dim {
        color: var(--text-dim);
    }

    .small {
        font-size: var(--font-size-small);
    }

    /* Keyboard focus must stay visible: the whole app is reachable by tab. */
    :focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
    }

    /* See icon.ts. Block, so a line box does not add descender space under it. */
    svg.icon {
        display: block;
        flex: 0 0 auto;
    }

    .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }
`;
