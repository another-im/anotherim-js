import { css } from 'lit';

/**
 * A call's strip across the top of the window: the dock's one-to-one strip
 * (call-dock.ts) and a group call's bar (group-call-bar.ts) alike -- a
 * green wash with a bar on its leading edge, who and how long on the
 * left, round quick buttons (Mute, Hang up) on the right, a finger's 44 px
 * on a phone.
 */
export const callStripStyles = css`
    .strip {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 40px;
        padding: 3px var(--gutter) 3px 10px;
        /* Across the window's top: room for macOS's traffic lights
           under the overlay title bar (state/window-frame.ts). */
        padding-left: max(10px, var(--traffic-lights, 0px));
        border-left: 4px solid var(--positive);
        border-bottom: var(--hairline-width) solid var(--hairline);
        background: var(--surface);
        /* The tint: a wash of the state's colour over the surface. */
        background: color-mix(in srgb, var(--positive) 16%, var(--surface));
    }

    /* The way back to a call in its own window: a slim chip. */
    .strip--chip {
        min-height: 34px;
    }

    .chip-word {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
        padding: 2px 10px 2px 8px;
        border-radius: 999px;
        color: #fff;
        background: var(--positive);
        font-size: var(--font-size-small);
        font-weight: 600;
        white-space: nowrap;
    }

    .strip--chip aim-avatar {
        display: none;
    }

    .strip--over {
        border-left-color: var(--negative);
        background: color-mix(in srgb, var(--negative) 16%, var(--surface));
    }

    .restore {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        min-width: 0;
        padding: 2px 6px 2px 2px;
        border-radius: var(--radius-control);
        text-align: left;
    }

    .restore:hover {
        background: rgb(0 0 0 / 6%);
    }

    .who {
        display: flex;
        align-items: baseline;
        gap: 8px;
        min-width: 0;
        flex: 1;
    }

    .name {
        font-weight: 600;
        flex: 0 1 auto;
        min-width: min(5em, 45%);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    /* The state gives way before the name; cut short it is whole in its tooltip. */
    .state {
        flex: 0 9999 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        white-space: nowrap;
    }

    .strip--over .state {
        color: var(--negative);
    }

    .time {
        flex: 0 0 auto;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-variant-numeric: tabular-nums;
    }

    .quick {
        display: flex;
        gap: 6px;
        flex: 0 0 auto;
    }

    .quick button {
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 50%;
        color: #fff;
        background: var(--text-dim);
    }

    .quick button:hover {
        filter: brightness(0.92);
    }

    /* A finger's size on a phone (WCAG's 44 px). */
    @media (max-width: 600px) {
        /* The clock running says "Connected"; a screen reader still hears it. */
        .state--up {
            position: absolute;
            width: 1px;
            height: 1px;
            clip-path: inset(50%);
        }
    }

    @media (pointer: coarse), (max-width: 600px) {
        .quick {
            gap: 8px;
        }

        .quick button {
            width: 44px;
            height: 44px;
        }
    }

    .quick .positive {
        background: var(--positive);
    }

    .quick .negative {
        background: var(--negative);
        color: var(--text-on-negative);
    }

    .quick .warning {
        background: var(--warning);
    }
`;
