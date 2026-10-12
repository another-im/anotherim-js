import { css, html } from 'lit';

/**
 * Who is typing, as Telegram draws it (the user, 2026-10-12: "let's move
 * typing notification to header bar and in chat list just same as
 * Telegram"): three small dots rising in turn ahead of the words
 * (`state/typing.ts` typingText), the whole line in the accent colour. The
 * chat header puts it in place of the line under the name and the chat
 * list in place of a row's preview, so both draw it from here.
 *
 * The dots are decoration: hidden from a screen reader, which reads the
 * words, and still under reduced motion.
 */
export const typingStyles = css`
    /* Over the dim colour of the line it stands in for (the header's
       .subject, the row's .preview), whichever order the sheets come in. */
    .typing-line,
    .subject.typing-line,
    .preview .typing-line {
        color: var(--accent);
    }

    .typing-dots {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        height: 1em;
        margin-right: 5px;
        vertical-align: -0.1em;
    }

    .typing-dots i {
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: currentColor;
        animation: typing-dot 1.2s ease-in-out infinite;
    }

    .typing-dots i:nth-child(2) {
        animation-delay: 0.15s;
    }

    .typing-dots i:nth-child(3) {
        animation-delay: 0.3s;
    }

    @keyframes typing-dot {
        0%,
        60%,
        100% {
            opacity: 0.35;
            transform: translateY(0);
        }
        30% {
            opacity: 1;
            transform: translateY(-2px);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .typing-dots i {
            animation: none;
            opacity: 0.7;
        }
    }
`;

/** The three dots, for ahead of typingText's words inside a `.typing-line`. */
export function typingDots() {
    return html`<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>`;
}
