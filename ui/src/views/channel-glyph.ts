import { html, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { chatIsMegolm } from '../protocol/mux-megolm.js';
import { missingFeatures, needsAppText } from '../state/requires.js';
import { registerComposerGate } from './composer-gates.js';
import { icon } from './icon.js';

/*
 * A MUX channel's glyph (the tag, a Megolm channel's padlock with its M) and
 * the composer's gate of a channel that requires what this app lacks.
 */

/** A channel's glyph: a Megolm channel's padlock, else the tag. */
export function channelGlyph(chat: ChatEntry | null | undefined, size = 14): TemplateResult {
    return chat && chatIsMegolm(chat) ? megolmGlyph(size) : icon('tag', size);
}

export function megolmGlyph(size = 14): TemplateResult {
    const title = t('Encrypted channel (Matrix)');
    return html`<span class="megolm-glyph" data-megolm="1" role="img" aria-label=${title} title=${title} style="position:relative;display:inline-flex"
        >${icon('lock', size)}<span
            aria-hidden="true"
            style="position:absolute;right:-3px;bottom:-3px;font-size:${Math.max(7, Math.round(size * 0.5))}px;font-weight:700;line-height:1;background:var(--bg, Canvas);border-radius:2px;padding:0 1px"
            >M</span
        ></span
    >`;
}

// Any channel that requires what this app lacks: why, in the composer's place.
registerComposerGate(({ store, acc, chat }) => {
    const lacks = missingFeatures(store, acc, chat);
    return lacks.length ? html`<div class="composer-gate needs-gate" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">${needsAppText(lacks)}</div>` : null;
});
