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
