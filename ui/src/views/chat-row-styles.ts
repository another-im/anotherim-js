import { css } from 'lit';
import { cornerMark } from './corner-mark.js';

/**
 * One row of the conversation pane, as the chat list draws a chat and the
 * message hits under it draw a hit (`ChatRow.qml`): a 40px round avatar, then
 * two lines -- the name in bold with the time at the right end of the first,
 * the preview elided over the second with the row's marks (the crossed bell,
 * the pin, the unread badge) at its right end. Shared so a hit reads as the
 * chat it came from rather than as a different kind of row; each list keeps
 * the states that are its own -- the open chat's tint, a hit's marked words
 * -- beside these.
 *
 * No hairline between rows: the padding and the hover tint keep them apart,
 * and the list reads as one column rather than a table. The horizontal
 * rhythm is `--list-gutter` (12px) at both edges and between the avatar and
 * the text.
 *
 * Spans throughout, so the row sits inside a <button>; a block of their own
 * is what lets the ellipsis apply at all.
 */
/**
 * A presence dot's colour, by the tone `presenceTone` gives it. Over any
 * rule that draws the dot itself (its size, the dim colour of no tone), so
 * a chat list's corner dot and a sheet's row dot take the same colours.
 */
export const presenceTones = css`
    .dot--good {
        background: var(--positive) !important;
    }

    .dot--free {
        background: var(--presence-chat) !important;
    }

    .dot--recent {
        background: var(--presence-recent) !important;
    }

    .dot--busy {
        background: var(--warning) !important;
    }

    .dot--bad {
        background: var(--negative) !important;
    }

    /* Extended away: a ring, its hole what is behind the dot (or the
       colour a dot on a picture sets as --dot-hole). */
    .dot--xa {
        background: var(--dot-hole, transparent) !important;
        box-shadow: inset 0 0 0 2px var(--presence-xa);
    }
`;

/**
 * A presence line's words, in its dot's colour by the same tone (#91: the
 * chat list header's line read red for Extended away while the dot and the
 * status sheet were orange). Two classes deep, so a view's own dim
 * `.x .presence` placed before it does not win; a view puts it last.
 */
export const presenceWords = css`
    .presence.presence--good {
        color: var(--positive);
    }

    .presence.presence--free {
        color: var(--presence-chat);
    }

    .presence.presence--recent {
        color: var(--presence-recent);
    }

    .presence.presence--busy {
        color: var(--warning);
    }

    .presence.presence--xa {
        color: var(--presence-xa);
    }

    .presence.presence--bad {
        color: var(--negative);
    }
`;

/**
 * The presence dot on a picture's corner (views/presence-dot.ts), the
 * bottom right, whose opposite corner a network badge takes (avatar.ts):
 * the badge's box mirrored (corner-mark.ts), sized by the picture's
 * `--size`, which the row sets on the `.face` for both to see.
 */
export const presenceDotStyles = css`
    /* A contact's presence, on the corner of their avatar. */
    .face .dot {
        ${cornerMark}
        right: var(--corner-mark-offset);
        bottom: var(--corner-mark-offset);
        background: var(--text-dim);
        --dot-hole: var(--surface);
    }

    ${presenceTones}

    /* The last known presence, while the session is not sure of it yet
       (state/last-presence.ts): the same colour, dimmed. */
    .face .dot--stale {
        opacity: 0.45;
    }
`;

export const chatRowStyles = css`
    ${presenceDotStyles}

    /* The strip that names a run of rows in a list holding more than one
       kind: "Chats" over what a search matched by name, "Messages" over what
       it matched inside them, "Contacts" under the chats in the picker. */
    .section {
        padding: 10px var(--list-gutter) 4px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
        line-height: 1.3;
    }

    button.row {
        display: flex;
        gap: var(--list-gutter);
        width: 100%;
        padding: 6px var(--list-gutter);
        text-align: left;
        align-items: center;
    }

    button.row:hover {
        background: var(--menu-hover);
    }

    /* On the face, so its presence dot sizes itself by the picture too. */
    button.row .face,
    button.row aim-avatar {
        --size: 40px;
    }

    .who {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }

    /* One of the two lines: what gives way on the left, what never does on the right. */
    .line {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    /* The name and its badge (Blocked): the name gives way, the
       badge never does, and neither is inside the other's ellipsis. */
    .title {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    .name {
        display: block;
        min-width: 0;
        font-weight: 600;
        line-height: 1.3;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* The Tk list's room-state styling (ConversationsPage.qml titleColor): a
       failed join is an error, a room we were dropped from is warned about,
       one not joined is dimmed, and one on its way in is dimmed and italic. */
    .name--error {
        color: var(--negative);
    }

    .name--disconnected {
        color: var(--warning);
    }

    .name--idle,
    .name--joining {
        color: var(--text-dim);
    }

    .name--joining {
        font-style: italic;
    }

    /* A destroyed room (state/destroyed-rooms.ts): dimmed and struck through. */
    .name--destroyed {
        color: var(--text-dim);
        text-decoration: line-through;
    }

    /* A badge beside a row's name (Blocked): a small capsule
       that ellipsises with the name rather than pushing the stamp out. */
    .kind {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 0 5px;
        border: 1px solid var(--accent);
        border-radius: var(--radius-control);
        color: var(--accent);
        font-size: var(--font-size-tiny);
        font-weight: 600;
        line-height: 1.4;
    }

    .kind--blocked {
        border-color: var(--text-dim);
        color: var(--text-dim);
    }

    /* The time, at the end of the first line, in the smallest dim type. */
    .when {
        flex: 0 0 auto;
        color: var(--text-dim);
        font-size: var(--font-size-tiny);
        line-height: 1.3;
    }

    .preview {
        flex: 1;
        min-width: 0;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        line-height: 1.35;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        /* Who is typing and the preview take turns in it (typing-dots.ts):
           repainted whole on each turn, nothing of the outgoing one left. */
        contain: paint;
    }

    /* The run a search matched: bold alone is easy to lose in a dimmed line,
       so it takes the accent as well. */
    .preview b {
        color: var(--accent-deep);
    }

    /* "Draft:" leads the preview while words wait in the field (NOTIFY.md §3). */
    .preview .draft {
        color: var(--negative);
        font-weight: 600;
    }

    /* The end of the second line: why the row sits where it does (the pin),
       whether it is quiet (the crossed bell), and what is unread. */
    .marks {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 4px;
        color: var(--text-dim);
    }

    .marks .muted,
    .marks .pin {
        display: inline-flex;
    }

    /* A room on mentions only for a time: an @ in the marks' dim colour,
       the size of the 14 px glyphs beside it. */
    .marks .at {
        font-size: var(--font-size-small);
        font-weight: 700;
        line-height: 14px;
    }

    /* The count: a disc as the avatar is, 18 px (the user, 2026-09-28: the
       20 px box was "oversized ... it may be round as avatar"); two digits
       widen it into a pill. */
    .badge {
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--accent-fill);
        color: var(--text-on-accent);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        line-height: 1;
        display: grid;
        place-items: center;
    }

    .badge--mention {
        background: var(--negative);
        color: var(--text-on-negative);
    }

    /* A muted row (NOTIFY.md §2): the count is quiet too. */
    .badge--muted {
        background: var(--text-dim);
        opacity: 0.7;
    }
`;
