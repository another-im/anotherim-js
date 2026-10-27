import type { LinkMetadata } from '../generated/api.js';

/*
 * Link previews in the mock (XEP-0511, #41): what libtacky's `linkmeta
 * preview` would answer for a few invented pages, and the previews the
 * showcase world's rows carry. Nothing is fetched: the sites are made up and
 * the thumbnails are drawn here, 64 px PNGs as libtacky attaches them
 * (a `data:` URI, never a URL a receiver would have to fetch).
 */

const LAKE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABABAMAAABYR2ztAAAAMFBMVEX84Hqau+aTt+aPteaMtOaJsuaHseaEsOaCr+Z/reZ8rOZ7q+Z6q+Z5quYobqpGblo1FWz5AAABK0lEQVR42u2UPU7DMBiGH1sFiTa2xA26cwmO0AXmbqzcBFYmeoQcgCFHyAWQfAJH6lCGFpUhTeLasT1ERQxEiuXYb97n+z7/iE/Sj8zMM2suJ3hkvknFsIMdgHiLCJ6Am9e4w1fXxATPXZvO4tjkCzWxkglEJshyBcB1E4lhv4c17TvqcOBlDVw1gHgYEXwwuw/T3DgGHMI0F/Me9g28rxKFqoG7AFFSdl1rrTWlhyhgMXTbIgaIyuUUHqIKdNUZQgEUTd/tvzqH2mndZLw0Vag6CdTYkilHUA+uymNI/6fasxC3gDbd2HZpHf12eXIww5h2DXW4WHp027uj5mzWtAIT3fY6e3AMcozrWsgUoQ1Spxm5w6tlhoDUU+8HcZzqcOk76ndi+Bf8HcEPd5NJU6xsxV4AAAAASUVORK5CYII=';
const BOOK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAgMAAADXB5lNAAAADFBMVEXm5vDo3sjItFo8RnhJxjJgAAAAmklEQVR42s2TsQ3CMBBF38VOFwnmoPIIGSFN9sk80DCCR0iVgilAShdbUMQUF2EkpEjmpCvu6Z/uF/+kR1dFEWABzmmYhpxiuQIgpzeQ1X+4lbOeBQ+7AcfYKhBhVGCGWYER4vcrbepdrfvUeYUDo0ADjQIGnL5yN16DQ9g7QWtApPtlpe4BAn+UIAvwvGyyXqdfnT6tSJlHfgEjxBqQcobZWwAAAABJRU5ErkJggg==';

export const TRAIL_URL = 'https://trails.example.org/lake-loop';
export const BOOK_URL = 'https://books.example.net/the-left-hand-of-darkness';

/** The pages the mock knows, by the address as typed. */
export const MOCK_LINK_PREVIEWS: Readonly<Record<string, LinkMetadata>> = {
    [TRAIL_URL]: {
        url: TRAIL_URL,
        site: 'Trails',
        title: 'Lake loop: 14 km around the lake, past the old mill',
        description: 'An easy day hike on dry forest paths, with a lunch stop at the old mill and a view over the water from the ridge.',
        image: LAKE_PNG,
    },
    [BOOK_URL]: {
        url: BOOK_URL,
        site: 'Books',
        title: 'The Left Hand of Darkness',
        description: 'A novel about an envoy sent to a winter world whose people have no fixed sex.',
        image: BOOK_PNG,
    },
    'https://example.org/': {
        url: 'https://example.org/',
        site: 'Example',
        title: 'Example Domain',
        description: 'This domain is for use in illustrative examples in documents.',
        image: '',
    },
};

/** The first http(s) address in `body` the mock has a preview for, as libtacky would attach it on a send. */
export function mockPreviewsFor(body: string): LinkMetadata[] {
    const out: LinkMetadata[] = [];
    for (const [url, meta] of Object.entries(MOCK_LINK_PREVIEWS)) if (body.includes(url)) out.push(meta);
    return out.slice(0, 1);
}
