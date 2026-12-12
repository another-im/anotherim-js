import { css, html } from 'lit';

/**
 * Who is typing, as Telegram draws it: three small dots rising in turn ahead of the words
 * (`state/typing.ts` typingText) and nothing after them -- "··· typing",
 * not "··· typing…" -- the whole line in the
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
       should be way too lighter"): a passing state, not a link. The tint
       is a property of its own so the dots' beat can mix from it. Each
       theme says how far and toward what (styles/theme.css): Night lifts
       it toward white, Day leans it a step toward the words' colour, so it
       reads 4.5:1 on a light header too. */
    .typing-line,
    .subject.typing-line,
    .preview .typing-line {
        --typing-ink: color-mix(in oklab, var(--accent) var(--typing-share, 72%), var(--typing-toward, white));
        color: var(--typing-ink);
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
        /* A layout boundary of its own: the beat moves the
           dots by an offset, which is laid out, and every frame of it would
           lay out the column around them -- a row's dots relaying the whole
           chat list, 53 % of a core in WebKitGTK against 6 % so. Sized by itself (the
           three dots and two gaps, one ex high), so nothing inside it moves
           anything outside; its layout contained, never its paint (the
           beat rises to the box's top edge, where a clip would cut the
           dots' rims). */
        width: calc(3 * 0.26em + 2 * 0.16em);
        contain: layout size style;
        /* Lifted a little so the dots' middle meets the lowercase letters':
           0.1em above where the middle dot's foot on the baseline put it
           before the box was size-contained, which sits it by its own
           foot instead, 0.5ex - 0.13em lower (measured in WebKitGTK: the
           dots within 0.02px of where they were). */
        vertical-align: calc(0.23em - 0.5ex);
    }

    /* The beat moves each dot by its offset and fades it by its colour,
       never by transform or opacity (the user, 2026-10-29: "The typing
       notification is still sometime overlaps the status"). Those two are
       the properties an engine animates on a compositing layer of the
       dot's own, apart from the line's paint: when the line gave way to
       the status, the dots' layers went with a repaint the engine had to
       be told of, and WebKitGTK (its damage tracking, NVIDIA under
       Wayland with explicit sync off, nvidia_wayland.rs) sometimes kept
       the last frame's dots and words over the status drawn in their
       place. Offset and colour are painted with the line itself, so the
       status that replaces it repaints all of it. */
    .typing-dots i {
        flex: 0 0 auto;
        position: relative;
        top: 0;
        width: 0.26em;
        height: 0.26em;
        border-radius: 50%;
        background-color: color-mix(in oklab, var(--typing-ink, currentColor) 55%, transparent);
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
            top: 0;
            background-color: color-mix(in oklab, var(--typing-ink, currentColor) 55%, transparent);
        }
        30% {
            top: -0.12em;
            background-color: var(--typing-ink, currentColor);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .typing-dots i {
            animation: none;
            background-color: color-mix(in oklab, var(--typing-ink, currentColor) 70%, transparent);
        }
    }
`;

/** The three dots, for ahead of typingText's words inside a `.typing-line`. */
export function typingDots() {
    return html`<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>`;
}
