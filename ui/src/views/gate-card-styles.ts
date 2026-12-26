import { css } from 'lit';

/**
 * The storage gate's card: a title, one line, the buttons, and small quiet
 * links under them. Shared by the gate (storage-gate.ts) and the steps of a
 * new PIN it draws (pin-steps.ts).
 */
export const gateCardStyles = css`
    .card {
        display: grid;
        gap: 10px;
        width: min(380px, 100%);
        padding: 20px var(--gutter) 14px;
        border-radius: var(--radius-card);
        background: var(--surface);
        box-shadow: var(--shadow-sheet);
    }

    .title {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    h2 {
        margin: 0;
        font-size: var(--font-size-large);
    }

    p {
        margin: 0;
    }

    .blurb {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .why {
        color: var(--negative);
        font-size: var(--font-size-small);
    }

    label.check {
        display: flex;
        gap: 8px;
        align-items: center;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        cursor: pointer;
    }

    .buttons {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
    }

    /* Start over, Forgot PIN?, Don't use database encryption: a small quiet
       link under the card's one button, never beside it (forge #303). */
    .more {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 0 12px;
    }

    .more button {
        padding: 4px 8px;
        border: none;
        background: none;
        color: var(--text-dim);
        font: inherit;
        font-size: var(--font-size-small);
        text-decoration: underline;
        cursor: pointer;
    }

    .more button:disabled {
        cursor: default;
        opacity: 0.5;
    }

    /* A phone on its side: the card wider and tighter, so the dots beside
       the keypad have room and the lines under it stay in the window. */
    @media (max-height: 480px) and (orientation: landscape) {
        .card {
            width: min(560px, 100%);
            gap: 4px;
            padding-block: 10px 8px;
        }

        .under {
            display: flex;
            flex-wrap: wrap;
            align-items: baseline;
            justify-content: center;
            gap: 0 12px;
        }
    }
`;
