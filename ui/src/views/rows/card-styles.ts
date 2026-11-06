import type { MsgKey } from '../../protocol/message-key.js';
import { css } from 'lit';

/**
 * What the cards inside a bubble share (libtacky 1.1.5's place, contact,
 * die and poll): a glyph or picture beside the words, and a row of quiet
 * buttons under them. Every colour is the bubble's (message-row.ts
 * re-points the accent and the dim words inside our own bubble), so a card
 * reads on either side and in the danger palette alike.
 */
export const cardStyles = css`
    :host {
        display: block;
        min-width: min(240px, 100%);
        max-width: 100%;
        color: inherit;
    }

    .card {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        padding: 2px 0;
    }

    .glyph {
        flex: none;
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--accent) 16%, transparent);
        color: var(--accent);
    }

    .what {
        min-width: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        gap: 1px;
    }

    .title {
        font-weight: 600;
        overflow-wrap: anywhere;
    }

    .line {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        overflow-wrap: anywhere;
    }

    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
    }

    .act {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 10px;
        border: var(--hairline-width, 1px) solid color-mix(in srgb, var(--accent) 45%, transparent);
        border-radius: var(--radius-control);
        color: var(--accent);
        font-size: var(--font-size-small);
        font-weight: 600;
        text-decoration: none;
        white-space: nowrap;
        cursor: pointer;
        background: transparent;
    }

    .act:hover,
    .act:focus-visible {
        background: color-mix(in srgb, var(--accent) 12%, transparent);
    }

    .act:disabled {
        opacity: 0.5;
        cursor: default;
    }
`;

/** A card's request to the chat view (state/content.ts `cardAction`): bubbles out of every shadow root. */
export function cardEvent(el: HTMLElement, key: MsgKey, detail: Record<string, unknown>): void {
    el.dispatchEvent(new CustomEvent('card-action', { detail: { key, ...detail }, bubbles: true, composed: true }));
}
