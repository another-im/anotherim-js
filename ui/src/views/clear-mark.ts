import { html, nothing } from 'lit';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';

/** The open padlock on the row of a channel made without encryption, the header's own mark and words. */
export function clearMark(clear: boolean) {
    return clear ? html`<span class="state clear" title=${t('Not end-to-end encrypted')}>${icon('lockOpen', 14)}</span>` : nothing;
}
