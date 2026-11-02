import { css, html, nothing } from 'lit';
import type { StrangerHint } from '../state/stranger-name.js';
import { networkColors, networkMark } from './network-marks.js';

/*
 * The address beside a stranger's self-chosen name (state/stranger-name.ts):
 * dim, one line, and cut in the middle when it does not fit, so both ends
 * stay -- "mallory.long…@evil.example" -- the domain being what tells one
 * address from another. CSS has no middle ellipsis, so the address is two
 * spans: a head that ellipsises and a tail that never does.
 */

/** Where an address is cut for its middle ellipsis: [head, tail], the tail '' for one too short to cut. */
export function splitAddress(a: string): [string, string] {
    if (a.length <= 14) return [a, ''];
    const at = a.lastIndexOf('@');
    // "@domain" whole when it is short enough, else the last ten characters.
    const cut = at > 0 && a.length - at <= 18 ? at : a.length - 10;
    return cut > 0 ? [a.slice(0, cut), a.slice(cut)] : [a, ''];
}

/**
 * The address as one dim, middle-ellipsised run. An address (one with an
 * @) is isolated left to right, so a right-to-left name before it cannot
 * reorder it; anything else follows the page's direction.
 */
export function addressTag(address: string, cls = '') {
    if (!address) return nothing;
    const [head, tail] = splitAddress(address);
    // How narrow it may get beside a name: the tail and a few letters of the
    // head, in ch (a box's intrinsic minimum is its whole text, overflow or
    // not, so the floor is given rather than left to min-width: auto).
    const floor = tail ? tail.length + 1 : Math.min(address.length, 8);
    return html`<bdi class="addr ${cls}" dir=${address.includes('@') ? 'ltr' : 'auto'} title=${address} data-address=${address} style="--addr-min:${floor}ch"
        ><span class="addr-head">${head}</span>${tail ? html`<span class="addr-tail">${tail}</span>` : nothing}</bdi
    >`;
}

/**
 * A gateway stranger's hint (state/stranger-name.ts): the network's small
 * mark, white on a disc of its colour as on a picture's badge, 1em high,
 * before the name, its title naming the network -- where 0.7.20 wrote
 * "via Telegram" after it (the user, 2026-11-02: "its looking awful").
 */
export function strangerGlyph(h: StrangerHint) {
    if (!h.network) return nothing;
    return html`<span
        class="net-glyph"
        data-network=${h.network}
        style="--net:${networkColors[h.network]}"
        role="img"
        aria-label=${h.label}
        title=${h.label}
        >${networkMark(h.network)}</span
    >`;
}

export const addressStyles = css`
    /* In a flex title, whose gap spaces it from the name. */
    .net-glyph {
        display: inline-grid;
        place-items: center;
        flex: 0 0 auto;
        width: 1em;
        height: 1em;
        border-radius: 50%;
        background: var(--net);
        vertical-align: -0.125em;
        align-self: center;
    }

    .net-glyph svg {
        width: 80%;
        height: 80%;
        fill: none;
        stroke: #fff;
        stroke-width: 1.6;
        stroke-linecap: round;
        stroke-linejoin: round;
    }

    .net-glyph svg .fill {
        fill: #fff;
        stroke: none;
    }

    .addr {
        display: inline-flex;
        min-width: 0;
        max-width: 100%;
        color: var(--text-dim);
        font-weight: 400;
        white-space: nowrap;
        unicode-bidi: isolate;
    }

    .addr-head {
        flex: 0 1 auto;
        min-width: 1.5em;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .addr-tail {
        flex: 0 0 auto;
    }

    /* Beside a name on one line (a list row's title): the address gives
       way first, but never below its tail and a few letters of its head
       (--addr-min), so a long chosen name cannot push it out of sight; the
       name keeps the rest of the line, a few letters at the very least. */
    .title .addr,
    .addr--inline {
        flex: 0 1000 auto;
        min-width: var(--addr-min, 0);
        overflow: hidden;
        font-size: var(--font-size-small);
    }

    .title .name--stranger {
        min-width: 3em;
    }

    /* Under a name on a line of its own (a header's, a contact page's). */
    .addr--line {
        display: flex;
        font-size: var(--font-size-small);
    }
`;
