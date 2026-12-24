import { html, type TemplateResult } from 'lit';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';

/** Why nothing can be written in a MUX room or channel for its encryption, in a line; '' where one can. */
export function roomModeLine(chat: Pick<ChatEntry, 'mux_encryption'> | undefined): string {
    if (chat?.mux_encryption === 'unknown') return t('Waiting for the room to answer…');
    return chat?.mux_encryption === 'unsupported' ? t("This room's encryption needs a newer app.") : '';
}

/**
 * What stands in the composer's place while nothing can be written in a MUX
 * room or channel because of its encryption (the row's `mux_encryption`):
 * `unknown`, it has not said yet what it is; `unsupported`, it is encrypted
 * in a way this app does not know. Null where one can write. The draft is
 * kept.
 */
export function roomModeGate(chat: Pick<ChatEntry, 'mux_encryption'>): TemplateResult | null {
    const line = roomModeLine(chat);
    return line ? html`<div class="composer-gate room-mode" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">${line}</div>` : null;
}
