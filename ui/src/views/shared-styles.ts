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

    /* Scroll bars as Telegram for macOS's (scrollbars.ts): thin, no track, the thumb clear but while that view
       scrolls (scrollbars.ts sets the colour on it meanwhile). A component's own rule (none, say) wins.
       --scrollbars is none behind a layer on WebKitGTK, which would draw them over it (modal-layer.ts hideBars). */
    * {
        scrollbar-width: var(--scrollbars, thin);
        scrollbar-color: transparent transparent;
    }

    *,
    *::before,
    *::after {
        box-sizing: inherit;
    }

    /* Selected text in the theme's own mark (theme.css), in every shadow
       root: an engine's default, WebView2's pale blue above all, was all
       but invisible on Night's bubbles and Day's message field (#24). */
    ::selection {
        background: var(--text-selection);
        color: var(--text-selection-text);
    }

    /* What is typed into stays selectable where app.css turns selection off
       for a touch screen (the long-press handles). */
    /* A hint longer than its field ends in an ellipsis, not in half a letter. */
    input:placeholder-shown {
        text-overflow: ellipsis;
    }

    input,
    textarea,
    [contenteditable]:not([contenteditable='false']) {
        -webkit-user-select: text;
        user-select: text;
        -webkit-touch-callout: default;
    }

    /*
     * Every select in the page's colours, not the toolkit's: WebKitGTK draws
     * a native one in the GTK theme's, which left light words on a white box
     * in Night (or the reverse under a dark GTK theme). Its own chevron, in
     * a grey both themes read. Size and spacing stay the component's.
     */
    select {
        -webkit-appearance: none;
        appearance: none;
        border: var(--hairline-width) solid var(--hairline);
        border-radius: var(--radius-control);
        background-color: var(--field);
        color: var(--text-primary);
        font: inherit;
        padding-right: 30px;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%238a8a8a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
        background-repeat: no-repeat;
        background-position: right 8px center;
        background-size: 16px;
    }

    select option {
        background-color: var(--surface);
        color: var(--text-primary);
    }

    button {
        font: inherit;
        color: inherit;
        background: none;
        border: 0;
        padding: 0;
        cursor: pointer;
    }

    /* Buttons (docs/ui-primitives.md): primary .btn, secondary .btn--quiet, .btn--danger; 36px high. */
    .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 36px;
        padding: 0 16px;
        border-radius: var(--radius-control);
        background: var(--accent-fill);
        color: var(--text-on-accent);
        font-weight: 600;
        box-shadow: inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 12%));
    }

    .btn:hover {
        background: var(--accent-deep);
    }

    .btn:disabled,
    .btn--quiet {
        box-shadow: none;
    }

    .btn:disabled {
        background: var(--field);
        color: var(--text-dim);
        cursor: default;
    }

    .btn--quiet {
        background: transparent;
        color: var(--text-primary);
    }

    .btn--quiet:hover {
        background: var(--menu-hover);
    }

    .btn--quiet:disabled {
        background: transparent;
        opacity: 0.5;
    }

    /* A round button around one glyph, the same everywhere: the list's
       compose, the rail's plus, a header's call and search. The glyph is
       icon()'s 20px; pass nothing bigger. */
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
       dim until hovered, an 18px glyph inside (icon(name, 18)). */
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
        color: var(--text-on-negative);
    }

    .btn--danger:hover {
        background: var(--negative);
        filter: brightness(0.92);
    }

    .btn--danger:disabled {
        background: var(--field);
        color: var(--text-dim);
        filter: none;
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

/*
 * A pane's header bar (the chat's, the thread's): the name and the picture
 * at the start, a flat row of small tools at the end, the chat list
 * header's height.
 */
export const paneHeaderStyles = css`
    header {
        display: flex;
        gap: 10px;
        align-items: center;
        padding: 6px var(--gutter);
        min-height: var(--header-height);
        background: var(--surface);
        border-bottom: var(--hairline-width) solid var(--hairline);
        flex: 0 0 auto;
    }
`;

/*
 * A notice floating at the top centre of the page, over it rather than taking
 * a strip; each sets its z-index. With `inrow` it is a phone's row under the
 * chat list's header, which the floating one gives way to (app-shell.ts).
 */
export const floatNoticeStyles = css`
    :host {
        position: fixed;
        top: 10px;
        left: 50%;
        transform: translateX(-50%);
        width: min(420px, calc(100% - 24px));
    }

    /* On a phone the page's header is the whole width: under it, so its buttons stay free. */
    @media (max-width: 720px) {
        :host {
            top: calc(var(--header-height) + 10px);
        }
    }

    :host([inrow]) {
        display: none;
    }

    @media (max-width: 720px) {
        :host([inrow]:not([hidden])) {
            display: block;
            position: static;
            transform: none;
            flex: none;
            width: auto;
            margin: 6px 12px;
        }
    }
`;
