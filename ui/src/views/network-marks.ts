import { html, svg, type SVGTemplateResult, type TemplateResult } from 'lit';
import type { Network } from '../state/network-badge.js';

/*
 * The networks' marks for the badge at a picture's top left (avatar.ts;
 * the presence dot keeps the bottom right, the user, 2026-11-07: "the
 * presence dot back in its usual corner for every contact, Telegram ones
 * included, and the network badge in the top-left corner"), drawn white
 * on a disc of the network's colour. Not the brands' artwork: each is cut
 * down to what still reads at 9-10px on a 16-unit grid -- Telegram's paper
 * plane, Matrix's bracketed m, a speech bubble for WhatsApp and (dashed)
 * Signal, Discord's controller, a hash for IRC, Slack's pinwheel, Skype's
 * S, a handset for a telephone gateway, an envelope for mail, and a bridge
 * for any other gateway. Strokes are round and 1.6 units, as heavy as the
 * app's icons come out at that size. Where a mark has a hole (Discord's
 * eyes, Messenger's bolt) it is drawn in the disc's own colour, `--net`.
 * The paper plane is the one mark that leaves its 2-unit margin: a thin
 * shape, at the others' size it read lighter than the plain presence dot
 * on the other corner (the user, 2026-11-06: "the telegram badge is not symmetrical
 * with online status ... increase paper plane %"), so it spans about two
 * thirds of the badge, its tips clear of the ring and its top one blunted,
 * set a little left and down of the middle as Telegram's own icon sets it.
 */

const hole = 'fill:var(--net);stroke:var(--net)';

const marks: Record<Network, SVGTemplateResult> = {
    telegram: svg`<path class="fill" d="M0.8 8.3 13.6 3 14 3.4 11.7 14.7 7.6 11.7 5.6 13.8 5.2 10.2 11.1 5 4.4 9Z"></path>`,
    matrix: svg`<path d="M4.6 3H3v10h1.6M11.4 3H13v10h-1.6M5.9 11V6.6m0 1.2a1.05 1.05 0 0 1 2.1 0V11m0-3.2a1.05 1.05 0 0 1 2.1 0V11"></path>`,
    whatsapp: svg`<path d="M4.4 11.1A5 5 0 1 1 5.9 12.5L3 13.2Z"></path><path d="M6.3 6.2c.1 1.9 1.6 3.4 3.5 3.5"></path>`,
    signal: svg`<path d="M4.4 11.1A5 5 0 1 1 5.9 12.5L3 13.2Z" stroke-dasharray="2.1 1.3"></path>`,
    discord: svg`<path class="fill" d="M4 4.6c1.2-.6 2.3-.9 2.3-.9l.4.8h2.6l.4-.8s1.1.3 2.3.9c1 1.8 1.5 3.9 1.4 6.4-.9.8-2 1.2-2.8 1.4l-.7-1.1c-.6.2-1.2.3-1.9.3s-1.3-.1-1.9-.3l-.7 1.1c-.8-.2-1.9-.6-2.8-1.4-.1-2.5.4-4.6 1.4-6.4Z"></path><circle cx="6.3" cy="8.4" r="1" style=${hole}></circle><circle cx="9.7" cy="8.4" r="1" style=${hole}></circle>`,
    irc: svg`<path d="M6.6 3 5.6 13m4.8-10-1 10M3.4 6.3h9.4M3.2 9.7h9.4"></path>`,
    phone: svg`<path class="fill" d="M5.6 2.8 4 3.1c-.7.2-1.1.9-1 1.6.6 4.1 4.1 7.6 8.2 8.2.7.1 1.4-.3 1.6-1l.3-1.6c.1-.5-.2-1-.7-1.2l-1.7-.6c-.4-.2-.9 0-1.2.3l-.6.7C7.6 8.9 7 8.3 6.4 7.1l.7-.6c.3-.3.5-.8.3-1.2l-.6-1.7c-.2-.5-.7-.8-1.2-.8Z"></path>`,
    facebook: svg`<path class="fill" d="M8 2.6c-3 0-5.4 2.2-5.4 5 0 1.6.8 3 2 3.9v2l1.9-1c.5.1 1 .2 1.5.2 3 0 5.4-2.2 5.4-5S11 2.6 8 2.6Z"></path><path d="M4.9 9.3 7 7.1l1.5 1.3 2.6-2.3" style="stroke:var(--net);stroke-width:1.3"></path>`,
    slack: svg`<path d="M6.3 3.4v3.3M9.7 9.3v3.3M9.3 6.3h3.3M3.4 9.7h3.3"></path><circle class="fill" cx="9.7" cy="4" r=".9"></circle><circle class="fill" cx="12" cy="9.7" r=".9"></circle><circle class="fill" cx="6.3" cy="12" r=".9"></circle><circle class="fill" cx="4" cy="6.3" r=".9"></circle>`,
    skype: svg`<path d="M10.7 5.3C10.2 4.5 9.2 4 8 4 6.5 4 5.3 4.8 5.3 6c0 2.7 5.6 1.4 5.6 4.1 0 1.2-1.3 2-2.9 2-1.2 0-2.3-.5-2.9-1.4"></path>`,
    email: svg`<rect x="2.8" y="4.2" width="10.4" height="7.6" rx="1.2"></rect><path d="m3.2 5 4.8 3.6L12.8 5"></path>`,
    bridge: svg`<path d="M2.4 6.6h11.2M4 6.6v6M12 6.6v6M4 12.6a4 4 0 0 1 8 0M2.8 4.4h10.4"></path>`,
};

/** The network's recognisable colour, behind its white mark; a dim grey for a gateway we know nothing of. */
export const networkColors: Record<Network, string> = {
    telegram: '#229ed9',
    matrix: '#3c4250',
    whatsapp: '#1daa61',
    signal: '#3a76f0',
    discord: '#5865f2',
    irc: '#6b7280',
    phone: '#4b8b5e',
    facebook: '#0866ff',
    slack: '#611f69',
    skype: '#0078d4',
    email: '#c2410c',
    bridge: '#6b7280',
};

/** The network's mark, as an <svg> filling its badge. */
export function networkMark(n: Network): TemplateResult {
    return html`<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">${marks[n]}</svg>`;
}
