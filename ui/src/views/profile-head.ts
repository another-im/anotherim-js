import { css } from 'lit';

/**
 * The head of a person's page and the tiles under it, one look for the
 * pages that are about someone: contact info and My profile
 * (contact-info.ts) and an account's page (account-page.ts). The head is
 * the picture, the name (a button that renames in place, its pencil on
 * hover and focus, `.rename` and `.pencil-mark`; the field while it does,
 * `.name-input`) and the dim lines under it (`.line`, in a presence's tone
 * with `tone-*`); the tiles are equal squares, a glyph over a word.
 */
export const profileHeadStyles = css`
    /* The head: picture, name, line, centred as Telegram has them. */
    .head {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        text-align: center;
        min-width: 0;
    }

    .picture {
        position: relative;
        width: 104px;
        height: 104px;
        margin-bottom: 8px;
        --size: 104px;
    }

    .picture aim-avatar {
        font-size: 38px;
        transition: opacity 140ms;
    }

    .picture.busy aim-avatar {
        opacity: 0.5;
    }

    .picture .tap {
        display: block;
        width: 104px;
        height: 104px;
        border-radius: 50%;
    }

    .picture .tap:disabled {
        cursor: default;
    }

    .avatar-status {
        margin: 0;
        font-size: var(--font-size-small);
        color: var(--text-dim);
    }

    .avatar-status.error {
        color: var(--negative);
    }

    .name {
        margin: 0;
        max-width: 100%;
        font-size: 19px;
        font-weight: 600;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }

    /* A contact's name renames in place: the pencil shows on hover and focus. */
    .name .rename {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        padding: 0 4px 0 30px;
        border-radius: var(--radius-control);
        font: inherit;
        color: inherit;
        cursor: text;
    }

    .name .rename:hover,
    .name .rename:focus-visible {
        background: var(--menu-hover);
    }

    .name .name-text {
        min-width: 0;
        overflow-wrap: anywhere;
    }

    .name .pencil-mark {
        flex: none;
        display: grid;
        width: 20px;
        color: var(--text-dim);
        opacity: 0;
        transition: opacity 120ms;
    }

    .name .rename:hover .pencil-mark,
    .name .rename:focus-visible .pencil-mark {
        opacity: 1;
    }

    /* Touch has no hover: the pencil stays faintly there. */
    @media (hover: none) {
        .name .pencil-mark {
            opacity: 0.6;
        }
    }

    .name-input {
        width: min(100%, 320px);
        padding: 2px 10px;
        border: var(--hairline-width) solid var(--accent);
        border-radius: var(--radius-control);
        background: var(--field);
        color: var(--text-primary);
        font: inherit;
        font-size: 19px;
        font-weight: 600;
        line-height: 1.3;
        text-align: center;
    }

    .line {
        max-width: 100%;
        font-size: var(--font-size-small);
        color: var(--text-dim);
        overflow-wrap: anywhere;
    }

    .line.tone-good {
        color: var(--positive);
    }

    /* The words in the dot's colour, as the status sheet's. */
    .line.tone-free {
        color: var(--presence-chat);
    }

    .line.tone-recent {
        color: color-mix(in oklab, var(--presence-recent, var(--positive)) var(--recent-words-share, 100%), var(--text-primary));
    }

    .line.tone-busy {
        color: var(--warning);
    }

    .line.tone-xa {
        color: var(--presence-xa);
    }

    .line.tone-bad {
        color: var(--negative);
    }

    /* The tiles: equal squares of the card's colour, glyph over word. */
    .tiles {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: 8px;
    }

    .tile {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-width: 0;
        min-height: 64px;
        padding: 10px 2px 8px;
        border-radius: var(--radius-card);
        background: var(--surface);
        border: var(--hairline-width) solid var(--hairline);
        color: var(--text-primary);
        /* "Encryption" whole in a quarter of a phone's width. */
        font-size: 12px;
        cursor: pointer;
    }

    .tile > svg {
        color: var(--accent);
    }

    .tile.off > svg {
        color: var(--warning);
    }

    .tile:hover:not(:disabled) {
        background: var(--menu-hover);
    }

    .tile:disabled {
        opacity: 0.5;
        cursor: default;
    }

    /* Call to a contact who appears offline: the glyph and word in
       the dim colour rather than faded, so both keep their contrast
       (RV18 M4), yet pressed (the confirm follows). */
    .tile.away,
    .tile.away > svg {
        color: var(--text-dim);
    }

    .tile.away:hover > svg {
        color: var(--accent);
    }

    /* Nothing can ring them: drawn as a disabled tile, still focusable for its reason. */
    .tile[aria-disabled='true'] {
        opacity: 0.5;
        cursor: default;
    }

    .tile .word {
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    /* Five tiles (More beside Mute) in a phone's width: the words a
       size down, and smaller still where they need it (#fitWords). */
    .tiles {
        container-type: inline-size;
    }

    @container (max-width: 400px) {
        .tile {
            padding-inline: 0;
            font-size: 11px;
        }
    }

    /* The tiles a little closer where five share a phone's width. */
    @media (max-width: 440px) {
        .tiles {
            gap: 5px;
        }
    }

    /* A word that does not fit even small (contact-info.ts
       #fitWords): on two lines rather than cut. */
    .tile .word.wrap {
        white-space: normal;
        overflow-wrap: anywhere;
        hyphens: auto;
        text-align: center;
        line-height: 1.15;
    }

    /* The gateway's "Not encrypted": on one line where the tile has
       room, else on its lines at its space, and never shrinking the
       other tiles' words. */
    .tile .word.long {
        overflow-wrap: break-word;
        hyphens: manual;
    }
`;
