import { css, html } from 'lit';

/**
 * Who is typing, as Telegram draws it (the user, 2026-10-12: "let's move
 * typing notification to header bar and in chat list just same as
 * Telegram"): three small dots rising in turn ahead of the words
 * (`state/typing.ts` typingText) and nothing after them -- "··· typing",
 * not "··· typing…" (the user, 2026-10-12) -- the whole line in the
 * accent's light tint. The
 * chat header puts it in place of the line under the name and the chat
 * list in place of a row's preview, so both draw it from here.
 *
 * The dots are decoration: hidden from a screen reader, which reads the
 * words, and still under reduced motion.
 */
export const typingStyles = css`
    /* Over the dim colour of the line it stands in for (the header's
       .subject, the row's .preview), whichever order the sheets come in.
       A light tint of the accent rather than the accent itself, as
       Telegram's sky blue (the user, 2026-10-13: "typing notification
       should be way too lighter"): a passing state, not a link. */
    .typing-line,
    .subject.typing-line,
    .preview .typing-line {
        color: color-mix(in oklab, var(--accent) 72%, white);
        font-weight: 400;
    }

    /* Telegram's: three small dots about the height of the lowercase
       letters, sized in em so they follow the line's text and never
       outgrow it (the user, 2026-10-12: "now the first (...) is VERY
       big"), sitting on the x-height's middle. */
    .typing-dots {
        display: inline-flex;
        align-items: center;
        gap: 0.16em;
        height: 1ex;
        margin-right: 0.3em;
        /* An empty inline-flex box sits on the baseline by its foot; lifted
           a little so the dots' middle meets the lowercase letters'. */
        vertical-align: 0.1em;
    }

    .typing-dots i {
        flex: 0 0 auto;
        width: 0.26em;
        height: 0.26em;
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
            opacity: 0.55;
            transform: translateY(0);
        }
        30% {
            opacity: 1;
            transform: translateY(-0.12em);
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
