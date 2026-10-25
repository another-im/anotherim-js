import { css, html, nothing } from 'lit';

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
 * reorder it; words like "via Telegram" follow the page's direction.
 */
export function addressTag(address: string, cls = '') {
    if (!address) return nothing;
    const [head, tail] = splitAddress(address);
    return html`<bdi class="addr ${cls}" dir=${address.includes('@') ? 'ltr' : 'auto'} title=${address} data-address=${address}
        ><span class="addr-head">${head}</span>${tail ? html`<span class="addr-tail">${tail}</span>` : nothing}</bdi
    >`;
}

export const addressStyles = css`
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
       way first, but never below its tail and a letter or two of its head
       (its min-content: the head's min-width and the unshrinking tail), so
       a long chosen name cannot push it out of sight; the name keeps a few
       letters too. */
    .title .addr,
    .addr--inline {
        flex: 0 1000 auto;
        min-width: auto;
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
