import type { IconNode } from './icon-node.js';

/*
 * The icons Lucide does not draw, ours, in its manner: the same 24px grid
 * and the same round 2-unit stroke (views/icon.ts strokes these as it
 * strokes the generated set). Lucide carries no brand marks, so the networks
 * a gateway stands for are drawn here: Telegram's paper plane in its ring,
 * and Matrix's bracketed m. The telephone's dial pad is Lucide's `grip`
 * (icons.ts, `sip`). The composer's attach button is an upright paperclip,
 * three straight runs and three turns, where Lucide's lies at a slant.
 * And the self-destruct timer of a Telegram secret chat (its lock is
 * Lucide's, coloured by protocol: views/secret-lock.ts `kindLock`), and a
 * list (Lucide's `list`), and a poll's bars (Lucide's `chart-bar`).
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
    /* Lucide's `layout-grid`: an app (a webxdc app's card, the Media sheet's Apps tab). */
    apps: [
        ['rect', { x: '3', y: '3', width: '7', height: '7', rx: '1' }],
        ['rect', { x: '14', y: '3', width: '7', height: '7', rx: '1' }],
        ['rect', { x: '14', y: '14', width: '7', height: '7', rx: '1' }],
        ['rect', { x: '3', y: '14', width: '7', height: '7', rx: '1' }],
    ],
    paperclip: [['path', { d: 'M17 8v8a5 5 0 0 1-10 0V6.5a3.5 3.5 0 0 1 7 0V16a2 2 0 0 1-4 0V8' }]],
    /* Lucide's `timer`, the self-destruct timer of a Telegram secret chat. */
    timer: [
        ['line', { x1: '10', x2: '14', y1: '2', y2: '2' }],
        ['line', { x1: '12', x2: '15', y1: '14', y2: '11' }],
        ['circle', { cx: '12', cy: '14', r: '8' }],
    ],
    /* Lucide's `menu`: the list header's button that opens the drawer (views/drawer.ts). */
    menu: [
        ['path', { d: 'M4 5h16' }],
        ['path', { d: 'M4 12h16' }],
        ['path', { d: 'M4 19h16' }],
    ],
    /* Lucide's `list`: every pinned message of a chat, from its strip. */
    list: [
        ['path', { d: 'M3 5h.01' }],
        ['path', { d: 'M3 12h.01' }],
        ['path', { d: 'M3 19h.01' }],
        ['path', { d: 'M8 5h13' }],
        ['path', { d: 'M8 12h13' }],
        ['path', { d: 'M8 19h13' }],
    ],
    /* Lucide's `headphone-off`: a voice channel's deafen. */
    headphonesOff: [
        ['path', { d: 'M21 14h-1.343' }],
        ['path', { d: 'M9.128 3.47A9 9 0 0 1 21 12v3.343' }],
        ['path', { d: 'm2 2 20 20' }],
        ['path', { d: 'M20.414 20.414A2 2 0 0 1 19 21h-1a2 2 0 0 1-2-2v-3' }],
        ['path', { d: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 2.636-6.364' }],
    ],
    /* Lucide's `hand`: a raised hand on a voice channel's stage. */
    hand: [
        ['path', { d: 'M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2' }],
        ['path', { d: 'M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2' }],
        ['path', { d: 'M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8' }],
        ['path', { d: 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15' }],
    ],
    /* Lucide's `chart-bar`: a poll, in the attach menu. */
    poll: [
        ['path', { d: 'M3 3v16a2 2 0 0 0 2 2h16' }],
        ['path', { d: 'M7 16h8' }],
        ['path', { d: 'M7 11h12' }],
        ['path', { d: 'M7 6h3' }],
    ],
} satisfies Record<string, IconNode>;
