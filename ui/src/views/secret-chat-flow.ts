import type { ChatEntry } from '../protocol/model.js';
import { errorText } from '../state/observable.js';
import { bareOf, resourceOf, secretChats } from '../state/secret-chats.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';

/*
 * The three verbs of a secret chat as the menus, the contact sheet and the
 * bar run them (GROUPCALLS.md §4.5). Kept apart from the elements so the bar
 * and the menu module can both call them without importing each other.
 */

/** Whether "Start secret chat" is offered for a row: a 1:1 with someone, not a room, not already secret. */
export function canStartSecretChat(chat: Pick<ChatEntry, 'kind' | 'groupchat' | 'jid'> | null | undefined): boolean {
    if (!chat || chat.groupchat) return false;
    if (chat.kind === 'secret') return false;
    return chat.jid.includes('@');
}

/**
 * Start with a contact: one online resource goes straight in, several open
 * the picker, none gets the explanation -- OTR is per resource, so there is
 * nobody to talk to until one of their devices is online.
 */
export async function startSecretChat(store: Store, acc: string, jid: string): Promise<void> {
    const bare = bareOf(jid);
    const sc = secretChats(store);
    let resources: string[];
    try {
        resources = await sc.resources(acc, bare);
    } catch (err) {
        store.ui.toast(t('Could not start a secret chat: {error}', { error: errorText(err) }), 5000);
        return;
    }
    if (resources.length === 0) {
        await store.ui.confirm({
            title: t('Nobody online'),
            text: t("A secret chat is with one of {who}'s devices, and none of them is online right now. Try again when they are.", { who: bare }),
            confirm: t('OK'),
        });
        return;
    }
    if (resources.length === 1) {
        await startWith(store, acc, resources[0]!);
        return;
    }
    store.ui.open('secret-chat-start', { acc, jid: bare, resources });
}

/** `otr start` with one full JID, then open the entry the module makes. */
export async function startWith(store: Store, acc: string, fullJid: string): Promise<void> {
    try {
        await secretChats(store).start(acc, fullJid);
    } catch (err) {
        store.ui.toast(t('Could not start a secret chat: {error}', { error: errorText(err) }), 5000);
        return;
    }
    void store.openChat(fullJid);
}

export async function endSecretChat(store: Store, acc: string, chat: ChatEntry): Promise<void> {
    const who = resourceOf(chat.jid) || chat.name || chat.jid;
    const ok = await store.ui.confirm({
        title: t('End secret chat'),
        text: t('End the secret chat with {who}? Both sides throw their keys away; the messages stay on this device until you forget the chat.', { who }),
        confirm: t('End'),
        danger: true,
    });
    if (!ok) return;
    try {
        await secretChats(store).end(acc, chat.jid);
    } catch (err) {
        store.ui.toast(t('Could not end the secret chat: {error}', { error: errorText(err) }), 5000);
    }
}

export async function forgetSecretChat(store: Store, acc: string, chat: ChatEntry): Promise<void> {
    const who = resourceOf(chat.jid) || chat.name || chat.jid;
    const ok = await store.ui.confirm({
        title: t('Forget secret chat'),
        text: t('Forget the secret chat with {who}? Its messages are deleted from this device.', { who }),
        confirm: t('Forget'),
        danger: true,
    });
    if (!ok) return;
    try {
        await secretChats(store).forget(acc, chat.jid);
        if (store.state.openChat === chat.jid) void store.openChat('');
    } catch (err) {
        store.ui.toast(t('Could not forget the secret chat: {error}', { error: errorText(err) }), 5000);
    }
}
