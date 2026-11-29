import { html, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';

/**
 * A Megolm channel's mark (megolm/0's channel mode, megolm-0 §5.2): the
 * padlock with a small "M" at its foot, its words "Encrypted channel
 * (Megolm)". Its state is the Megolm chat's (the encryption sheet's).
 */
export function megolmGlyph(size = 14): TemplateResult {
    const title = t('Encrypted channel (Megolm)');
    return html`<span class="megolm-glyph" data-megolm="1" role="img" aria-label=${title} title=${title} style="position:relative;display:inline-flex"
        >${icon('lock', size)}<span
            aria-hidden="true"
            style="position:absolute;right:-3px;bottom:-3px;font-size:${Math.max(7, Math.round(size * 0.5))}px;font-weight:700;line-height:1;background:var(--bg, Canvas);border-radius:2px;padding:0 1px"
            >M</span
        ></span
    >`;
}
