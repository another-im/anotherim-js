import { svg, html, type TemplateResult } from 'lit';
import { icons, type IconName } from './icons.js';

/**
 * One of the Qt client's Material paths, filled with `currentColor` -- the web
 * twin of `Glyph.qml`. Inline SVG rather than a font glyph for the reason that
 * file gives: a system's fonts do not cover the symbol block dependably
 * (WebKitGTK in the desktop shell draws whatever fontconfig finds, or tofu),
 * and a colour emoji ignores the theme.
 *
 * `size` is CSS pixels; the path is on a 24x24 grid, as upstream draws it.
 */
export function icon(name: IconName, size = 20): TemplateResult {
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
        ${svg`<path d=${icons[name]}></path>`}
    </svg>`;
}
