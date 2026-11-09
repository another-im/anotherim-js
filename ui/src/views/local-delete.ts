import type { Message, ChatEntry } from '../protocol/model.js';
import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import { isMtproto } from '../state/mtproto.js';
import { preservesHistory } from '../state/preferences.js';
import { reason } from '../state/reason.js';
import { isSecret } from '../state/secret-chat.js';
import { t, tn } from '../i18n/index.js';
import { contribute } from './menus.js';

/*
 * What is deleted on this device alone (the user, 2026-11-07: "please add
 * clear local history with confirmation and even possibility to delete
 * single local message - or multi selected"): "Clear history…" on a chat's
 * row menu and header menu, `message clear_history`, and "Delete locally"
 * on a message's menu and on the selection header, `message delete` with
 * the rows' ids. Each asks first, in the words of the "Keep message
 * history" setting (`preserve_history`): on, the rows leave the chat for
 * this device's archive; off, they are deleted with their files. Nothing
 * goes on the server or for the other side either way. A secret chat has
 * its own verbs instead: a Telegram one "Clear history…" for both sides
 * (e2e-bar.ts), an OTR one "Delete secret chat…" (secret-chats.ts).
 */

/** The confirmation's words for `n` messages, by the "Keep message history" setting. */
export function localDeleteText(store: Store, n: number): string {
    const keep = preservesHistory(store.settings);
    if (n === 1) {
        return keep
            ? t('The message leaves this chat and stays in this device\'s archive. Nothing is deleted on the server or for the other side.')
            : t('The message is deleted from this device with its files. Nothing is deleted on the server or for the other side.');
    }
    return keep
        ? t('The messages leave this chat and stay in this device\'s archive. Nothing is deleted on the server or for the other side.')
        : t('The messages are deleted from this device with their files. Nothing is deleted on the server or for the other side.');
}

/** "Clear history…": the chat's rows off this device, asked first. */
export async function clearHistoryLocally(store: Store, acc: string, chat: string): Promise<void> {
    const ok = await store.ui.confirm({
        title: t('Clear the history?'),
        text: localDeleteText(store, 2),
        confirm: t('Clear'),
        danger: true,
    });
    if (!ok) return;
    try {
        await store.api.messageClearHistory(acc, chat);
    } catch (err) {
        store.ui.toast(t('Could not clear the history: {reason}', { reason: reason(err) }), 5000);
    }
}

/** A row `message delete` can name: one with its id (a scheduled row has none). */
export function deletableLocally(m: Message): boolean {
    return !!m.id;
}

/**
 * "Delete locally": the messages picked, asked first with their count,
 * then one `message delete` per chat with the ids of its rows.
 */
export async function deleteLocally(store: Store, acc: string, picks: ReadonlyArray<{ chat: string; message: Message }>): Promise<void> {
    const byChat = new Map<string, Set<string>>();
    for (const { chat, message } of picks) {
        if (!deletableLocally(message)) continue;
        let ids = byChat.get(chat);
        if (!ids) byChat.set(chat, (ids = new Set()));
        ids.add(message.id!);
    }
    let n = 0;
    for (const ids of byChat.values()) n += ids.size;
    if (!n) return;
    const ok = await store.ui.confirm({
        title: n === 1 ? t('Delete the message locally?') : tn('Delete {n} message locally?', 'Delete {n} messages locally?', n),
        text: localDeleteText(store, n),
        confirm: t('Delete'),
        danger: true,
    });
    if (!ok) return;
    await Promise.all(
        [...byChat].map(([chat, ids]) =>
            store.api.messageDelete(acc, chat, [...ids]).catch((err: unknown) => {
                store.ui.toast(t('Could not delete: {reason}', { reason: reason(err) }), 5000);
            }),
        ),
    );
}

/** The menus' "Clear history…", for any chat but a secret one. */
function clearEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    return (
        !isMtproto(chat) &&
        !isSecret(chat) && {
            label: t('Clear history…'),
            icon: 'trash',
            danger: true,
            separator: true,
            run: () => void clearHistoryLocally(store, acc, chat.jid),
        }
    );
}

contribute('chat-row', 400, ({ acc, chat }, store) => [clearEntry(acc, chat, store)]);
contribute('chat-header', 400, ({ acc, chat }, store) => [clearEntry(acc, chat, store)]);

// Any row of the chat, ours or theirs, a call's, a sticker, a tombstone.
// Last, on its own past a divider, far from Delete (for everyone) under
// Edit: one read for the other deletes the wrong thing (interop batch 1:
// the two one above the other were taken for each other).
contribute('message', 950, ({ acc, chat, message: m }, store) => [
    deletableLocally(m) && {
        label: t('Delete locally'),
        icon: 'trash',
        danger: true,
        separator: true,
        run: () => void deleteLocally(store, acc, [{ chat: chat.jid, message: m }]),
    },
]);
