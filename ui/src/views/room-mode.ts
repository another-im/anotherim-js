import { html, type TemplateResult } from 'lit';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';

/** What a MUX room's or channel's encryption leaves to say, in a line: not said yet, or not known to this app; '' otherwise. */
export function roomModeLine(chat: Pick<ChatEntry, 'mux_encryption'> | undefined): string {
    if (chat?.mux_encryption === 'unknown') return t('Waiting for the room to answer…');
    return chat?.mux_encryption === 'unsupported' ? t("This room's encryption needs a newer app.") : '';
}

/**
 * What stands in the composer's place while nothing can be written in a MUX
 * room or channel because it is encrypted in a way this app does not know
 * (the row's `mux_encryption` `unsupported`). Null where one can write; so
 * one can in a room that has not said yet what it is (`unknown`): libtacky
 * keeps the line till it has, and goes by that. The draft is kept.
 */
export function roomModeGate(chat: Pick<ChatEntry, 'mux_encryption'>): TemplateResult | null {
    const line = chat.mux_encryption === 'unknown' ? '' : roomModeLine(chat);
    return line ? html`<div class="composer-gate room-mode" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">${line}</div>` : null;
}
