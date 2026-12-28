import { css } from 'lit';

/**
 * The call screens' round buttons (`.cbtn`: a disc and its label), one look
 * for the one-to-one call (call-view.ts) and the group call's grid
 * (group-call-view.ts). The host sets the inks: `--call-ink`,
 * `--call-disc`, `--call-disc-hover` and `--call-ground`.
 */
export const callButtonStyles = css`
    /* The round buttons: CallButton.qml's disc, Signal's size. */
    /* Every one labelled, Telegram's way; a long word wraps under
       its own disc rather than pushing the row apart. */
    .cbtn {
        display: grid;
        justify-items: center;
        align-content: start;
        gap: 6px;
        width: 72px;
        font-size: var(--font-size-small);
        line-height: 1.2;
        text-align: center;
        overflow-wrap: break-word;
        color: var(--call-ink);
    }

    .cbtn .disc {
        display: grid;
        place-items: center;
        width: 56px;
        height: 56px;
        border-radius: 50%;
        color: var(--call-ink);
        background: var(--call-disc);
        backdrop-filter: blur(12px);
        transition: background 0.15s ease;
    }

    .cbtn:hover .disc,
    .cbtn:focus-visible .disc {
        background: var(--call-disc-hover);
    }

    /* One language for every switch in the row, Telegram's: pressed
       (muted, the camera on, the loudspeaker on) is a solid disc in
       the ink with the glyph cut out of it; not pressed, the
       translucent disc every other button has. Its label never
       changes: aria-pressed says the state. */
    .cbtn[aria-pressed='true'] .disc,
    .cbtn[aria-pressed='true']:hover .disc {
        background: var(--call-ink);
        color: var(--call-ground);
    }

    .cbtn--positive .disc,
    .cbtn--positive:hover .disc {
        background: var(--positive);
        color: #fff;
    }

    .cbtn--negative .disc,
    .cbtn--negative:hover .disc {
        background: var(--negative);
        color: var(--text-on-negative);
    }

    .cbtn:hover .disc {
        filter: brightness(1.05);
    }

    .cbtn .label {
        text-shadow: inherit;
    }
`;

/**
 * A low screen's buttons, a phone on its side or a small window (issue #341):
 * the discs alone, whatever size the system's words are; the label is still
 * the button's name. For the host's own `@container (max-height: ...)`.
 */
export const discsAlone = css`
    .controls .cbtn {
        position: relative;
        width: 56px;
    }

    .controls .cbtn .label {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }
`;
