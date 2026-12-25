import { html, nothing } from 'lit';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';

/** The open padlock on the row of a channel made without encryption and, smaller, on a reaction that went so; the header's own mark and words. */
export function clearMark(clear: boolean, size = 14) {
    return clear ? html`<span class="state clear" title=${t('Not end-to-end encrypted')}>${icon('lockOpen', size)}</span>` : nothing;
}
