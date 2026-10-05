import { svg, html, type TemplateResult } from 'lit';
import { icons } from './icons.js';
import { extraIcons } from './icons-extra.js';

/*
 * The chat list header's three tools drawn as Signal for the Mac draws them
 * (the user, 2026-10-05: "write and burger icon should look like on this mac
 * screenshot", signal.org's download-desktop-mac.png): thin outlines on the
 * same 24px grid, stroked rather than filled -- the burger's three even
 * lines, the compose square with its pencil, and the sort button's three
 * lines narrowing downwards beside the search field.
 */
const outlineIcons = {
    burger: 'M4 7h16M4 12h16M4 17h16',
    compose: 'M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M17.6 3.6a2.05 2.05 0 0 1 2.9 2.9L12 15l-3.6.9.9-3.6z',
    sortLines: 'M4 7h16M7 12h10M10 17h4',
    // The header's glass, in the burger's line (the search field keeps its own).
    find: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13zM15.4 15.4L20 20',
};

const all = { ...icons, ...extraIcons, ...outlineIcons };
export type IconName = keyof typeof all;

/**
 * One of the Qt client's Material paths, filled with `currentColor` -- the web
 * twin of `Glyph.qml`. Inline SVG rather than a font glyph for the reason that
 * file gives: a system's fonts do not cover the symbol block dependably
 * (WebKitGTK in the desktop shell draws whatever fontconfig finds, or tofu),
 * and a colour emoji ignores the theme. An outline icon (above) is stroked
 * in `currentColor` instead.
 *
 * `size` is CSS pixels; the path is on a 24x24 grid, as upstream draws it.
 */
export function icon(name: IconName, size = 20): TemplateResult {
    if (name in outlineIcons)
        return html`<svg
            class="icon"
            data-icon=${name}
            width=${size}
            height=${size}
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
        >
            ${svg`<path d=${all[name]}></path>`}
        </svg>`;
    return html`<svg
        class="icon"
        data-icon=${name}
        width=${size}
        height=${size}
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        fill="currentColor"
    >
        ${svg`<path d=${all[name]}></path>`}
    </svg>`;
}
