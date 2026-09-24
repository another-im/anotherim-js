import type { ChatEntry } from '../protocol/model.js';
import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import { isSecretChat, secretChats } from '../state/secret-chats.js';
import { onStoreOpen } from '../state/store.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { canStartSecretChat, endSecretChat, forgetSecretChat, startSecretChat } from './secret-chat-flow.js';
import './secret-chat-bar.js';
import './secret-chat-smp.js';
import './secret-chat-fingerprints.js';
import './secret-chat-start.js';

/*
 * Secret chats (GROUPCALLS.md §4.5), the feature module: the menu entries --
 * "Start secret chat" on a contact's row and header, and a secret chat's own
 * verbs on its row and header -- plus the sheets and the bar this file
 * imports for their registrations. The state is `state/secret-chats.ts`.
 */

/** The verbs of a `kind secret` entry, shared by its row and header menus. */
function secretVerbs(acc: string, chat: ChatEntry, store: Store): MenuItem[] {
    const s = secretChats(store).stateOf(acc, chat.jid, chat);
    const open = (kind: string, props: Record<string, unknown> = {}) => () => store.ui.open(kind, { acc, jid: chat.jid, ...props });
    const items: MenuItem[] = [];
    if (s.state === 'encrypted') items.push({ label: t('Verify…'), icon: 'fingerprint', run: open('secret-chat-smp', { mode: 'start' }) });
    items.push({ label: t('Fingerprints…'), icon: 'lock', run: open('secret-chat-fingerprints') });
    if (s.state === 'finished') {
        items.push({ label: t('Forget secret chat…'), danger: true, separator: true, run: () => void forgetSecretChat(store, acc, chat) });
    } else {
        items.push({ label: t('End secret chat…'), danger: true, separator: true, run: () => void endSecretChat(store, acc, chat) });
    }
    return items;
}

/* A contact's row and header: after Start call, before the pin. */
contribute('chat-row', 110, ({ acc, chat }, store) => [
    canStartSecretChat(chat) && { label: t('Start secret chat'), icon: 'lock', run: () => void startSecretChat(store, acc, chat.jid) },
]);

contribute('chat-header', 95, ({ acc, chat }, store) => [
    canStartSecretChat(chat) && { label: t('Start secret chat'), icon: 'lock', run: () => void startSecretChat(store, acc, chat.jid) },
]);

/* A secret chat's own menus. */
contribute('chat-row', 110, ({ acc, chat }, store) => (isSecretChat(chat) ? secretVerbs(acc, chat, store) : []));

contribute('chat-header', 95, ({ acc, chat }, store) => (isSecretChat(chat) ? secretVerbs(acc, chat, store) : []));

/* The module's `<Error>` for a chat that is not open is still worth a line. */
onStoreOpen((store) => {
    store.backend.on('otr', 'Error', (args) => {
        const jid = String(args.jid ?? '');
        if (jid && jid === store.state.openChat) return;
        store.ui.toast(t('{who}: {text}', { who: jid || t('Secret chat'), text: String(args.text ?? t('error')) }), 5000);
    });
});
