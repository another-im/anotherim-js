import { nothing, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { telegramHandler } from '../state/telegram-handler.js';
import { toggleRow } from './settings-rows.js';

/** "Open Telegram links here": beside the linked Telegram gateway and in the settings' search; nothing while none is linked, or where the system cannot be told. */
export function telegramLinksRow(store: Store): TemplateResult | typeof nothing {
    const handler = telegramHandler(store);
    if (!handler.offered) return nothing;
    return toggleRow({
        title: t('Open Telegram links here'),
        subtitle: t('Links from other apps'),
        checked: handler.on,
        cls: 'telegram-links',
        keywords: 'Telegram t.me tg',
        onChange: (on) => handler.set(on),
    });
}
