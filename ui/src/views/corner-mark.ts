import { css } from 'lit';

/**
 * The one box for what sits on a picture's corner: the network badge at its
 * top left (avatar.ts `.net`) and the presence dot at its bottom right
 * (chat-row-styles.ts `presenceDotStyles`). The same diameter, and both
 * centred on the round picture's edge at 45 degrees -- the point
 * (1 - 1/sqrt 2) / 2 = 0.1464 of the picture in from each side of that
 * corner -- so the two sit mirrored, at one radius from the picture's
 * centre.
 *
 * The size scales with the picture (`--size`, else `--avatar`): 0.3 of it,
 * 12px at the least and 24px at the most (theme.css --corner-mark-*), so
 * 12px on the chat list's 40px faces. Inside a rule whose element sees the
 * picture's `--size`: the dot is the picture's sibling, so a row sets
 * `--size` on the `.face` holding both, and <aim-avatar> takes it from there.
 *
 * Gives `--corner-mark-size` and `--corner-mark-offset` (the distance of the
 * box's outer edge in from the picture's edge; negative is outside it), and
 * draws the box with the one ring every corner mark wears. The caller places
 * it: `left`/`top` or `right`/`bottom` at the offset.
 */
export const cornerMark = css`
    --corner-mark-size: clamp(var(--corner-mark-min, 10px), calc(var(--size, var(--avatar, 40px)) * var(--corner-mark-ratio, 0.27)), var(--corner-mark-max, 24px));
    --corner-mark-offset: calc(var(--size, var(--avatar, 40px)) * 0.1464 - var(--corner-mark-size) / 2);
    position: absolute;
    box-sizing: border-box;
    width: var(--corner-mark-size);
    height: var(--corner-mark-size);
    border-radius: 50%;
    /* A thin ring of the surface round it, outside its box, scaled with the
       picture and held between 1 and 1.5px: 1.2 at 40, 1.5 from 50 up (the owner, 2026-12-14). */
    --corner-ring: clamp(1px, calc(var(--size, var(--avatar, 40px)) * 0.03), 1.5px);
    /* --mark-inset: a mark's own inner ring (Extended away's, chat-row-styles.ts), kept under the cut-out ring. */
    box-shadow: var(--mark-inset, 0 0 transparent), 0 0 0 var(--corner-ring) var(--ring);
`;
