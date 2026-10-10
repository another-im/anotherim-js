import type { IconNode } from './icon-node.js';

/*
 * The icons Lucide does not draw, ours, in its manner: the same 24px grid
 * and the same round 2-unit stroke (views/icon.ts strokes these as it
 * strokes the generated set). Lucide carries no brand marks, so the networks
 * a gateway stands for are drawn here: Telegram's paper plane in its ring,
 * and Matrix's bracketed m. The telephone's dial pad is Lucide's `grip`
 * (icons.ts, `sip`).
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
} satisfies Record<string, IconNode>;
