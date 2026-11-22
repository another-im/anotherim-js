import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import type { SenderRef } from '../protocol/api.js';
import { trustedSenders } from '../state/trusted-senders.js';
import { errorText } from '../state/observable.js';
import { t } from '../i18n/index.js';
import { bareJid } from './jid.js';

/**
 * "Auto-download their files" (the user, 2026-11-22: "we should have an
 * option to whitelist a sender (basically we can virtually add them to
 * contacts)"): a switch in a person's menu -- contact info's More for a
 * one-to-one chat, a room member's menu -- that has their files download by
 * themselves as a mutual contact's do (`state/trusted-senders.ts`), under
 * the same "Auto-download from mutual contacts" switch. Not there for a
 * mutual contact or ourselves, whose files already come, nor for a room's
 * occupant the room shows neither a JID nor an occupant id for.
 */
export function autoDownloadItem(store: Store, acc: string, who: SenderRef, nick = ''): MenuItem | false {
    const trust = trustedSenders(store);
    if (!acc || !trust.canTrust(who)) return false;
    const jid = who.jid ? bareJid(who.jid).toLowerCase() : '';
    if (jid && (jid === bareJid(acc).toLowerCase() || store.state.roster.some((r) => r.jid.toLowerCase() === jid && r.subscription === 'both'))) {
        return false;
    }
    const on = trust.trusts(acc, who);
    return {
        label: t('Auto-download their files'),
        icon: 'download',
        toggle: true,
        checked: on,
        run: () => void trust.setTrusted(acc, who, !on, nick).catch((err: unknown) => store.ui.toast(errorText(err))),
    };
}
