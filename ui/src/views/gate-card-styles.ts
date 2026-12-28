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
    }
`;

/**
 * The PIN's screens (docs/android-pin.md), after `gateCardStyles`: no card,
 * the whole of what holds them, the keypad (pin-pad.ts) or a question with
 * its answers where the keypad has its OK. `.screen` around it, `.about` the
 * glyph and the title, `.note` lines under the dots, `.more` the links.
 */
export const pinScreenStyles = css`
    .screen {
        display: flex;
        flex: 1 0 auto;
        flex-direction: column;
        width: 100%;
        max-width: 360px;
        /* A tablet, an unfolded phone: a phone's height in the middle. */
        max-height: 720px;
        margin: auto;
    }

    .about {
        display: grid;
        justify-items: center;
        gap: 14px;
        text-align: center;
    }

    .about svg {
        color: var(--text-dim);
    }

    .about h2,
    .about h3 {
        font-size: 20px;
        font-weight: 600;
        line-height: 1.25;
        overflow-wrap: anywhere;
        text-wrap: balance;
    }

    .screen .blurb,
    .screen .why,
    .note {
        text-align: center;
    }

    .note {
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .ask .blurb,
    .ask .why {
        font-size: inherit;
    }

    .more button {
        min-height: 40px;
        padding: 4px 10px;
        text-decoration: none;
    }

    /* The keypad's lower left corner: the glyph alone, its name for a screen reader. */
    .bio svg {
        color: var(--accent);
    }

    .bio:active:not(:disabled) {
        opacity: 0.6;
    }

    .bio:disabled {
        cursor: default;
        opacity: 0.4;
    }

    /* A question: the words at a third of the height, as over the keypad, the answers in the thumb's reach. */
    .ask {
        flex: 1 0 auto;
        display: grid;
        grid-template-rows: minmax(0, 1fr) auto minmax(24px, 2fr) auto;
        gap: 0;
        width: 100%;
        max-width: 360px;
        margin-inline: auto;
    }

    .ask .words {
        display: grid;
        grid-row: 2;
        gap: 14px;
    }

    .ask .answers {
        display: grid;
        grid-row: 4;
        justify-items: center;
        gap: 8px;
        padding-bottom: 8px;
    }

    .ask .answers .btn {
        width: 100%;
        max-width: 272px;
        min-height: 48px;
    }

    /* Little height: the words without the glyph. */
    @media (max-height: 640px) {
        .about svg {
            display: none;
        }

        .about h2,
        .about h3 {
            font-size: 18px;
        }

        .more button {
            min-height: 36px;
        }

        .ask .answers .btn {
            min-height: 40px;
        }
    }

    @media (max-height: 480px) and (orientation: landscape) {
        .screen {
            max-width: 640px;
            max-height: none;
        }

        .ask .words {
            gap: 8px;
        }

        .ask .answers {
            gap: 0;
            padding-bottom: 0;
        }
    }
`;
