import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { chatActions, roomOf } from '../state/chat-actions.js';

/*
 * Rename… and Remove… for a contact or a bookmarked room: the chat list's
 * row menu (contacts.ts), Contacts & Bookmarks and its roster page. Apart
 * from contacts.ts, which pulls in every sheet it opens, so a page of
 * Contacts & Bookmarks can use them without importing its own sheet back.
 */

/** An empty answer is the Tk dialogs' "cancelled", and an unchanged name is not worth a write. */
export async function rename(store: Store, acc: string, chat: ChatEntry, current: string): Promise<void> {
    const room = chat.groupchat;
    const jid = roomOf(chat.jid);
    const name = await store.ui.prompt({
        title: room ? t('Edit bookmark') : t('Rename contact'),
        text: room ? t('Bookmark name for {jid}:', { jid }) : t('New name for {jid}:', { jid }),
        label: t('Name'),
        value: current,
        confirm: t('Save'),
    });
    const text = name?.trim() ?? '';
    if (!text || text === current) return;
    const actions = chatActions(store);
    if (room) actions.renameBookmark(acc, chat.jid, text);
    else actions.renameContact(acc, chat.jid, text);
}

export async function remove(store: Store, acc: string, chat: ChatEntry): Promise<void> {
    const room = chat.groupchat;
    const jid = roomOf(chat.jid);
    const ok = await store.ui.confirm({
        title: room ? t('Remove bookmark') : t('Remove contact'),
        text: room ? t('Remove the bookmark for {jid}?', { jid }) : t('Remove {jid} from your contacts?', { jid }),
        confirm: t('Remove'),
        danger: true,
    });
    if (!ok) return;
    const actions = chatActions(store);
    if (room) actions.removeBookmark(acc, chat.jid);
    else actions.removeContact(acc, chat.jid);
}
