import { css } from 'lit';

/**
 * A slim bar under a chat's header (the contact request, a secret chat's
 * state, a Delta Chat verification): one `.bar` in a host that adds no box,
 * a leading `.glyph`, the `.buttons` at the end. Each bar sets its own gap,
 * padding and colour on `.bar`.
 */
export const chatBarStyles = css`
    :host {
        display: contents;
    }

    .bar {
        display: flex;
        align-items: center;
        font-size: var(--font-size-small);
        background: var(--surface);
        border-bottom: var(--hairline-width) solid var(--hairline);
    }

    .bar > .glyph {
        display: inline-flex;
        flex: 0 0 auto;
    }

    .buttons {
        display: flex;
        gap: 4px;
        flex: 0 0 auto;
        margin-left: auto;
    }

    .buttons .btn {
        padding-block: 3px;
    }
`;
