import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { roomOf } from '../state/chat-actions.js';
import { muc3Channels, type ChannelInvite } from '../state/muc3-channel.js';
import { contribute } from './menus.js';
import { onStoreOpen } from '../state/store.js';
import './muc3-details.js';
import './muc3-notice.js';

/*
 * Channels (MUC3.md §3): persistent group chats without presence, a
 * `kind == "muc3"` row in the chat list. To the rest of the client a channel
 * is a groupchat; this module adds what tells one apart -- the Channel
 * details page in place of the room's (`muc3-details.ts`), Leave channel on
 * the row and header menus, the chat page's notices (`muc3-notice.ts`), the
 * dialog an invitation opens, and a toast for the module's `<Error>`.
 */

export function isChannel(chat: ChatEntry | null | undefined): boolean {
    return chat?.kind === 'muc3';
}

/** What an invitation says, and what accepting it does (`muc3 join`). */
export function offerInvite(store: Store, invite: ChannelInvite): Promise<boolean> {
    const name = invite.name || invite.jid;
    const lines = [t('{from} invites you to {name}.', { from: invite.from || t('Someone'), name })];
    if (invite.name) lines.push(invite.jid);
    if (invite.reason) lines.push(`“${invite.reason}”`);
    return store.ui
        .confirm({ title: t('Channel invitation'), text: lines.join('\n'), confirm: t('Join') })
        .then((ok) => {
            if (!ok) return false;
            muc3Channels(store)
                .join(invite.acc, invite.jid)
                .catch((err: unknown) => store.ui.toast(t('Could not join: {error}', { error: err instanceof Error ? err.message : String(err) }), 5000));
            return true;
        });
}

/** Leave, after asking; an owner who is the last one is refused by the service, and told so. */
function leave(store: Store, acc: string, chat: ChatEntry): void {
    const jid = roomOf(chat.jid);
    void store.ui
        .confirm({
            title: t('Leave channel'),
            text: t('Leave {channel}? You will stop receiving its messages.', { channel: chat.name || jid }),
            confirm: t('Leave'),
            danger: true,
        })
        .then((ok) => {
            if (!ok) return;
            muc3Channels(store)
                .leave(acc, jid)
                .catch((err: unknown) => store.ui.toast(t('Leave failed: {error}', { error: err instanceof Error ? err.message : String(err) }), 5000));
        });
}

/*
 * The module's account-wide events, wired once the store is open: an
 * invitation is a question, an error a toast. `onStoreOpen` rather than a
 * module-level side effect, so a test's store is not wired by another's.
 */
onStoreOpen((store) => {
    const channels = muc3Channels(store);
    channels.onInvite = (invite) => void offerInvite(store, invite);
    channels.onError = (_acc, jid, text) => store.ui.toast(`${jid}: ${text}`, 5000);
});

/* The chat header: Channel details… where a room gets Room details… (contacts.ts steps aside for kind muc3). */
contribute('chat-header', 90, ({ acc, chat }, store) =>
    isChannel(chat)
        ? [{ label: t('Channel details…'), icon: 'group', run: () => store.ui.open('muc3-details', { acc, jid: chat.jid }) }]
        : [],
);

contribute('chat-header', 400, ({ acc, chat }, store) =>
    isChannel(chat) ? [{ label: t('Leave channel…'), danger: true, separator: true, run: () => leave(store, acc, chat) }] : [],
);

/* The row menu: after Open chat and the pin, before the bookmark verbs. */
contribute('chat-row', 160, ({ acc, chat }, store) =>
    isChannel(chat)
        ? [
              { label: t('Channel details…'), icon: 'group', run: () => store.ui.open('muc3-details', { acc, jid: chat.jid }) },
              { label: t('Leave channel…'), danger: true, run: () => leave(store, acc, chat) },
          ]
        : [],
);
