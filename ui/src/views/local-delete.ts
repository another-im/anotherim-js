import type { Message, ChatEntry } from '../protocol/model.js';
import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import { isMtproto } from '../state/mtproto.js';
import { preservesHistory } from '../state/preferences.js';
import { reason } from '../state/reason.js';
import { isSecret } from '../state/secret-chat.js';
import { t, tn } from '../i18n/index.js';
import { contribute } from './menus.js';
import { noSuchMessage } from '../protocol/api.js';
import { buildProtocols } from '../state/build-protocols.js';

/*
 * What is deleted on this device alone: "Clear history…" on a chat's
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
            ? t("The message leaves this chat but stays in this device's archive. Nothing is deleted elsewhere.")
            : t('The message and its files are deleted from this device only.');
    }
    return keep
        ? t("The messages leave this chat but stay in this device's archive. Nothing is deleted elsewhere.")
        : t('The messages and their files are deleted from this device only.');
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

/** A row `message delete` can name: one with its id. */
export function deletableLocally(m: Message): boolean {
    return !!m.id;
}

/**
 * "Delete locally": the messages picked, asked first with their count,
 * then one `message delete` per chat with the ids of its rows. A message
 * picked file by file (`files`) loses only those files on
 * this device, one `message delete_files` each; picked so alone, the
 * question counts the files.
 */
export async function deleteLocally(
    store: Store,
    acc: string,
    picks: ReadonlyArray<{ chat: string; message: Message; files?: readonly number[] }>,
    opts: { asked?: boolean } = {},
): Promise<void> {
    const byChat = new Map<string, Set<string>>();
    const parts: Array<{ chat: string; id: string; files: readonly number[] }> = [];
    for (const { chat, message, files } of picks) {
        if (!deletableLocally(message)) continue;
        if (files?.length) {
            parts.push({ chat, id: message.id!, files });
            continue;
        }
        let ids = byChat.get(chat);
        if (!ids) byChat.set(chat, (ids = new Set()));
        ids.add(message.id!);
    }
    let n = 0;
    for (const ids of byChat.values()) n += ids.size;
    if (!n && !parts.length) return;
    // Asked already, by the choice that led here (chat-actions.ts chooseDelete).
    const ok = opts.asked || (await store.ui.confirm(deleteQuestion(store, n, parts)));
    if (!ok) return;
    const failed = (err: unknown) => {
        // A row the store has no more is deleted already (another device's
        // clear, a fold, an expiry since it was drawn): nothing to say.
        if (noSuchMessage(err)) {
            console.debug('anotherim: delete of a row already gone:', reason(err));
            return;
        }
        store.ui.toast(t('Could not delete: {reason}', { reason: reason(err) }), 5000);
    };
    await Promise.all([
        ...[...byChat].map(([chat, ids]) =>
            store.api.messageDelete(acc, chat, [...ids]).then(
                () => undefined,
                async (err: unknown) => {
                    // libtacky before 1.3.2 deletes all or none: one row gone
                    // already keeps the rest, which go one by one then.
                    if (!noSuchMessage(err) || ids.size < 2) return failed(err);
                    await Promise.all([...ids].map((id) => store.api.messageDelete(acc, chat, [id]).catch(failed)));
                },
            ),
        ),
        ...parts.map((p) => store.api.messageDeleteFiles(acc, p.chat, p.id, p.files).catch(failed)),
    ]);
}

/** The question before deleting `n` whole messages and some files of others (`parts`). */
function deleteQuestion(store: Store, n: number, parts: ReadonlyArray<{ files: readonly number[] }>) {
    const danger = { confirm: t('Delete'), danger: true };
    if (!parts.length) {
        return {
            title: n === 1 ? t('Delete the message locally?') : tn('Delete {n} message locally?', 'Delete {n} messages locally?', n),
            text: localDeleteText(store, n),
            ...danger,
        };
    }
    if (!n) {
        const files = parts.reduce((sum, p) => sum + p.files.length, 0);
        return {
            title: tn('Delete {n} file locally?', 'Delete {n} files locally?', files),
            text: tn('The file is deleted from this device only.', 'The files are deleted from this device only.', files),
            ...danger,
        };
    }
    const all = n + parts.length;
    return {
        title: tn('Delete {n} message locally?', 'Delete {n} messages locally?', all),
        text: `${localDeleteText(store, n)} ${t('Of the others, only the ticked files.')}`,
        ...danger,
    };
}

/**
 * The menus' "Clear history…", for any chat but a live secret one: a broom, not
 * red, red being for what removes or blocks the contact. On the row's
 * menu beside Close chat (contacts.ts), on the header's a line of its own.
 */
function clearEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    // A secret chat clears its own, unless this build has none of it.
    const own = (isMtproto(chat) || isSecret(chat)) && !buildProtocols(store).gone(acc, chat.jid);
    return (
        !own && {
            label: t('Clear history…'),
            icon: 'broom',
            run: () => void clearHistoryLocally(store, acc, chat.jid),
        }
    );
}

contribute('chat-row', 410, ({ acc, chat }, store) => [clearEntry(acc, chat, store)], 'close');
contribute('chat-header', 400, ({ acc, chat }, store) => {
    const item = clearEntry(acc, chat, store);
    return [item && { ...item, separator: true }];
});

// The message menu's "Delete locally" (any row we cannot retract, a call's,
// a sticker, a tombstone, theirs) is chat-actions.ts's, beside our own
// message's "Delete…".
