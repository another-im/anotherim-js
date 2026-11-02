import type { IconNode } from './icon-node.js';

/*
 * The icons Lucide does not draw, ours, in its manner: the same 24px grid
 * and the same round 2-unit stroke (views/icon.ts strokes these as it
 * strokes the generated set). Lucide carries no brand marks, so the networks
 * a gateway stands for are drawn here: Telegram's paper plane in its ring,
 * and Matrix's bracketed m. The telephone's dial pad is Lucide's `grip`
 * (icons.ts, `sip`). The composer's attach button is an upright paperclip,
 * three straight runs and three turns, where Lucide's lies at a slant.
 * And two for Telegram secret chats: the padlock with the plane, and the timer.
 */
export const extraIcons = {
    telegram: [
        ['circle', { cx: '12', cy: '12', r: '10' }],
        ['path', { d: 'm6.5 11.6 10.4-4.1-1.9 9.3-4.3-3.2' }],
        ['path', { d: 'm10.7 13.6 3.5-3' }],
        ['path', { d: 'm10.7 13.6-.3 3.2 1.9-2' }],
    ],
    matrix: [
        ['path', { d: 'M6 3H3v18h3' }],
        ['path', { d: 'M18 3h3v18h-3' }],
        ['path', { d: 'M8 16V9' }],
        ['path', { d: 'M8 11a2 2 0 0 1 4 0v5' }],
        ['path', { d: 'M12 11a2 2 0 0 1 4 0v5' }],
    ],
    paperclip: [['path', { d: 'M17 8v8a5 5 0 0 1-10 0V6.5a3.5 3.5 0 0 1 7 0V16a2 2 0 0 1-4 0V8' }]],
    /*
     * A Telegram secret chat (state/mtproto.ts): a filled padlock with a
     * small paper plane beside it, the Telegram idiom, where an OTR chat's
     * would be an outline padlock.
     */
    secretChat: [
        ['path', { d: 'M4.5 10.5V7a3 3 0 0 1 6 0v3.5' }],
        ['rect', { x: '2', y: '10.5', width: '11', height: '9', rx: '2', fill: 'currentColor' }],
        ['path', { d: 'm13.5 14.2 8.5-3.7-2 9.8-3.5-2.6' }],
        ['path', { d: 'm16.5 17.7 2.7-3' }],
    ],
    /* Lucide's `timer`, the self-destruct timer of a Telegram secret chat. */
    timer: [
        ['line', { x1: '10', x2: '14', y1: '2', y2: '2' }],
        ['line', { x1: '12', x2: '15', y1: '14', y2: '11' }],
        ['circle', { cx: '12', cy: '14', r: '8' }],
    ],
} satisfies Record<string, IconNode>;
