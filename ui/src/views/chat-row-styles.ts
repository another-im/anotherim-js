import { css } from 'lit';

/**
 * One row of the conversation pane, as the chat list draws a chat and the
 * message hits under it draw a hit (`ChatRow.qml`): the avatar, the name in
 * bold over one elided line, and the corner with the time over the row's
 * marks. Shared so a hit reads as the chat it came from rather than as a
 * different kind of row; each list keeps the states that are its own -- the
 * open chat's tint, a hit's marked words -- beside these.
 *
 * Spans throughout, so the row sits inside a <button>; a block of their own
 * is what lets the ellipsis apply at all.
 */
export const chatRowStyles = css`
    /* The strip that names a run of rows in a list holding more than one
       kind: "Chats" over what a search matched by name, "Messages" over what
       it matched inside them. */
    .section {
        padding: 10px var(--gutter) 4px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
    }

    button.row {
        display: flex;
        gap: 10px;
        width: 100%;
        padding: 9px var(--gutter);
        text-align: left;
        align-items: center;
        border-bottom: var(--hairline-width) solid var(--hairline);
    }

    button.row:hover {
        background: var(--menu-hover);
    }

    .who {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
    }

    /* The name and, for a channel, its badge: the name gives way, the
       badge never does, and neither is inside the other's ellipsis. */
    .title {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }

    .name {
        display: block;
        min-width: 0;
        font-weight: 600;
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

    /* A secret chat's state (GROUPCALLS.md §4.5): waiting is warned about,
       encrypted takes the accent, verified the positive, ended is dimmed. */
    .name--awaiting {
        color: var(--warning);
    }

    .name--encrypted {
        color: var(--accent-deep);
    }

    .name--verified {
        color: var(--positive);
    }

    .name--finished {
        color: var(--text-dim);
    }

    /* "Channel", beside a MUC3 row's name (MUC3.md §3): a small capsule
       that ellipsises with the name rather than pushing the stamp out. */
    .kind {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 0 5px;
        border: 1px solid var(--accent);
        border-radius: 8px;
        color: var(--accent);
        font-size: var(--font-size-tiny);
        font-weight: 600;
        line-height: 1.4;
    }

    .preview {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* "N in voice" (GROUPCALLS.md §2.4): the speaker and the count lead the line. */
    .preview .voice {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        color: var(--accent-deep);
        font-weight: 600;
    }

    /* The run a search matched: bold alone is easy to lose in a dimmed line,
       so it takes the accent as well. */
    .preview b {
        color: var(--accent-deep);
    }

    .side {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 3px;
        flex: 0 0 auto;
    }

    .when {
        color: var(--text-dim);
        font-size: var(--font-size-tiny);
    }

    /* Says why the row sits above chats that spoke more recently. */
    .marks {
        display: flex;
        align-items: center;
        gap: 4px;
        color: var(--text-dim);
    }

    .badge {
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 9px;
        background: var(--accent);
        color: var(--text-on-accent);
        font-size: var(--font-size-tiny);
        font-weight: 700;
        display: grid;
        place-items: center;
    }

    /* A muted row (NOTIFY.md §2): the bell is crossed and the count is quiet too. */
    .marks .muted {
        display: inline-flex;
        color: var(--text-dim);
    }

    .badge--muted {
        background: var(--text-dim);
        opacity: 0.7;
    }

    /* "Draft:" leads the preview while words wait in the field (NOTIFY.md §3). */
    .preview .draft {
        color: var(--danger, #c0392b);
        font-weight: 600;
    }

    .kind--blocked {
        border-color: var(--text-dim);
        color: var(--text-dim);
    }

    .badge--mention {
        background: var(--negative);
    }
`;
