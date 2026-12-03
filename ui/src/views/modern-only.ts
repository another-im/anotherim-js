import { html, nothing, type TemplateResult } from 'lit';
import { t } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { omemoChats } from '../state/omemo-chat.js';
import { reason } from '../state/reason.js';
import type { Store } from '../state/store.js';
import { PQ, PQ_NAME } from '../protocol/omemo-pq.js';
import { toggleRow } from './settings-rows.js';

/**
 * A chat's OMEMO mode as two switches, on its details page under its
 * encryption, for a room (`jid` its bare JID) or a 1:1 chat:
 *
 * - "Post-quantum encryption": on is `pq` (`omemo set_mode`), PQ-OMEMO2
 *   alone. Only ever the user's choice (`auto` never picks it), and never
 *   left by itself: a send it cannot make fails and says so. Off goes back
 *   to `auto`, behind a confirm, since it is the one way out of it.
 * - "Only devices with modern encryption": on is `modern`, messages only to
 *   devices with OMEMO 2; off is `auto`. Hidden under `pq`, which reaches
 *   PQ-OMEMO2 devices alone anyway. A `legacy` mode set elsewhere reads as
 *   off, and nothing here ever writes it.
 *
 * The post-quantum switch is there only where the build carries PQ-OMEMO2
 * (`library version` omemo_pq), or for a chat already on it.
 *
 * The caller shows it only for a chat encrypted with OMEMO. Greyed while the
 * account is not connected or the mode is still being read; a refusal is
 * said in a toast and the switch goes back (`setMode` puts the old mode back).
 */
export function modernOnlyRow(store: Store, acc: string, jid: string, room: boolean): TemplateResult {
    const chats = omemoChats(store);
    const mode = chats.mode(acc, jid);
    const online = accountsState(store).connState(acc) === 'connected';
    const disabled = !online || mode === null;
    const failed = (err: unknown) => store.ui.toast(t('Could not change the encryption: {reason}', { reason: reason(err) }), 5000);
    // A build without PQ-OMEMO2 has no switch for it -- unless a chat is on it
    // already (set on another device), which must stay visible to be left.
    const pq = !chats.pqBuilt() && mode !== PQ ? nothing : toggleRow({
        title: t('Post-quantum encryption'),
        subtitle: room
            ? t("{protocol} only. Every member's app must support it.", { protocol: PQ_NAME })
            : t('{protocol} only. Their app must support it.', { protocol: PQ_NAME }),
        checked: mode === PQ,
        disabled,
        cls: 'pq-only',
        onChange: (on) => void setPq(store, acc, jid, on).catch(failed),
    });
    if (mode === PQ) return html`${pq}`;
    const modern = toggleRow({
        title: t('Only devices with modern encryption'),
        subtitle: room
            ? t("Members on older apps won't be able to read your messages.")
            : t("Older apps of theirs won't be able to read your messages."),
        checked: mode === 'modern',
        disabled,
        cls: 'modern-only',
        onChange: (on) => {
            chats.choose(acc, jid, on ? 'modern' : 'auto').catch(failed);
        },
    });
    return html`${modern}${pq}`;
}

/**
 * The post-quantum switch flipped: on at once; off only once the user said
 * so, since it is what lets the chat go back to classical encryption.
 */
export async function setPq(store: Store, acc: string, jid: string, on: boolean): Promise<void> {
    const chats = omemoChats(store);
    if (!on) {
        const ok = await store.ui.confirm({
            title: t('Turn off post-quantum encryption?'),
            text: t('New messages will use OMEMO 2 or 0.3.'),
            confirm: t('Turn off'),
        });
        if (!ok) return;
    }
    await chats.choose(acc, jid, on ? PQ : 'auto');
}
