import { css } from 'lit';

/**
 * A chat bubble's geometry and colours, one copy for every row drawn as a
 * bubble -- a message (message-row.ts) and a logged call (call-log-row.ts)
 * -- so they cannot drift apart. The row is a flex
 * line on the bubble's side, `.row--own` ours on the right; `.gutter` the
 * picture's column beside the bubble, on its own side; `.bubble` the box,
 * `--bubble-in` or ours in `--bubble-out` with the text tokens re-pointed
 * to its own colours; `.meta` the time line in its bottom corner, at the
 * right of ours and the left of theirs.
 */
export const bubbleStyles = css`
    /*
     * Paint (chat-view.ts has the whole note): a row is laid out and
     * styled on its own (contain), so a picture landing in one
     * does not lay out fifty; the bubble's shadow has no blur; and
     * the reply swipe's transform exists only while a finger is on
     * the row or it is snapping back -- a transform on every row,
     * even an identity one, made each a stacking context WebKitGTK
     * checked on every frame.
     */
    :host {
        display: block;
        padding: 2px var(--gutter);
        contain: layout style;
    }

    .row {
        display: flex;
        justify-content: flex-start;
        align-items: flex-end;
        gap: 8px;
    }

    .row--own {
        justify-content: flex-end;
    }

    /* The sender's picture, in a gutter on the bubble's own side. */
    .gutter {
        width: 28px;
        flex: 0 0 auto;
        --size: 28px;
    }

    /* min-width 0: the bubble is a flex item, whose floor is otherwise its
       min-content -- a reply quote's one ellipsised line, a thread footer's
       nowrap row -- so once a thread footer lifts the cap to the row's whole
       width (message-row.ts, data-fit) it did not shrink beside the gutter
       and ran past the screen's edge, its time and eye with it (a phone at
       the app's 125 %, 2026-12-16). */
    .bubble {
        min-width: 0;
        max-width: min(72ch, 78%);
        /* The browser keeps the vertical pan; a sideways one is the
           reply swipe and stays with the row. */
        touch-action: pan-y;
        padding: 7px 10px 5px;
        border-radius: var(--radius-bubble);
        background-color: var(--bubble-in);
        /* Depth (kit.css .b.in, scaled by --fx): a highlight on top, a soft drop under it.
           The highlight and the gradient at about half the kit's strength, the shadows at
           two thirds of it (the owner, 2026-12-15: "too volumetric", then "shadows 1.5x less"). */
        background-image: linear-gradient(180deg, rgb(255 255 255 / calc(var(--fx) * 1%)), transparent 60%);
        box-shadow:
            inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 4%)),
            0 calc(var(--fx) * 1px) calc(var(--fx) * 2px) rgb(0 0 0 / calc(var(--fx) * 17%)),
            0 calc(var(--fx) * 2px) calc(var(--fx) * 7px) rgb(0 0 0 / calc(var(--fx) * 8%));
        overflow-wrap: anywhere;
    }

    /* Our own bubble writes in its own two colours (theme.css): the
       text tokens are re-pointed inside it, so the words, the meta
       line, the ticks and a link read on an accent-filled bubble as
       well as on a tinted one. */
    .row--own .bubble {
        background-color: var(--bubble-out);
        background-image: linear-gradient(180deg, rgb(255 255 255 / calc(var(--fx) * 3%)), transparent 50%, rgb(0 0 40 / calc(var(--fx) * 2.5%)));
        box-shadow:
            inset 0 1px 0 rgb(255 255 255 / calc(var(--fx) * 7%)),
            0 calc(var(--fx) * 1px) calc(var(--fx) * 2px) rgb(0 0 0 / calc(var(--fx) * 17%)),
            0 calc(var(--fx) * 3px) calc(var(--fx) * 8px) color-mix(in srgb, var(--bubble-out) calc(var(--fx) * 11%), transparent);
        color: var(--bubble-out-text);
        --text-primary: var(--bubble-out-text);
        --text-dim: var(--bubble-out-dim);
        --accent: var(--bubble-out-text);
        --accent-deep: var(--bubble-out-text);
        --accent-strong: var(--bubble-out-text);
        /* The accent as a fill too (a voice note's play disc, a poll's
           picked mark): the theme's fill is the bubble's own colour on
           an accent-filled bubble, so a disc on it vanished (#134). */
        --accent-fill: var(--bubble-out-text);
        /* What sits on that accent -- a voice note's play glyph in
           its disc -- in the bubble's own colour, not the palette's
           white on what is now white (the user, 2026-10-05: "the
           play button is white circle"). */
        --text-on-accent: var(--bubble-out);
        /* A code block or a file card inside it: a shade of the
           bubble itself, not the palette's field colour, which on
           an accent-filled bubble would be white under white text. */
        --field: rgb(0 0 0 / 14%);
        /* Selected text in the bubble's two colours swapped: they
           stand 4.5:1 apart on any accent, where the theme's mark
           could sit on the accent's own blue (#24). */
        --text-selection: var(--bubble-out-text);
        --text-selection-text: var(--bubble-out);
    }

    /* min-height: the line's own height, so a line of words trimmed to
       their figures (message-row.ts, text-box) is as tall as ever. */
    .meta {
        display: flex;
        align-items: center;
        min-height: calc(var(--font-size-tiny) * var(--line-height, 1.45));
        gap: 5px;
        justify-content: flex-end;
        margin-top: 2px;
        font-size: var(--font-size-tiny);
        color: var(--text-dim);
    }

    /* An incoming bubble's time and marks at its left, on the
       avatar's side, as an own bubble's sit at its right (the user,
       2026-10-06). */
    .row:not(.row--own) .meta {
        justify-content: flex-start;
    }
`;
