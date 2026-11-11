import type { TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { omemoChats } from '../state/omemo-chat.js';
import { reason } from '../state/reason.js';
import type { Store } from '../state/store.js';
import { toggleRow } from './settings-rows.js';

/**
 * "Only devices with modern encryption" (the user, 2026-11-07): a chat's
 * OMEMO mode as one switch, on its details page under its encryption, for a
 * room (`jid` its bare JID) or a 1:1 chat. On is `modern` (`omemo set_mode`):
 * messages go only to devices with OMEMO 2; off is `auto`. A `legacy` mode
 * set elsewhere reads as off, and nothing here ever writes it.
 *
 * The caller shows it only for a chat encrypted with OMEMO. Greyed while the
 * account is not connected or the mode is still being read; a refusal is
 * said in a toast and the switch goes back (`setMode` puts the old mode back).
 */
export function modernOnlyRow(store: Store, acc: string, jid: string, room: boolean): TemplateResult {
    const chats = omemoChats(store);
    const mode = chats.mode(acc, jid);
    const online = accountsState(store).connState(acc) === 'connected';
    return toggleRow({
        title: t('Only devices with modern encryption'),
        subtitle: room
            ? t("Members on older apps won't be able to read your messages.")
            : t("Older apps of theirs won't be able to read your messages."),
        checked: mode === 'modern',
        disabled: !online || mode === null,
        cls: 'modern-only',
        onChange: (on) => {
            chats.choose(acc, jid, on ? 'modern' : 'auto').catch((err: unknown) => {
                store.ui.toast(t('Could not change the encryption: {reason}', { reason: reason(err) }), 5000);
            });
        },
    });
}
