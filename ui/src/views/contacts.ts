import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { chatActions, roomOf } from '../state/chat-actions.js';
import { openSavedMessages } from '../state/self-chat.js';
import { isPm } from '../state/muc-pm.js';
import { offersCommands } from '../state/peer-presence.js';
import { details } from '../state/details.js';
import { directories } from '../state/people.js';
import { contribute } from './menus.js';
import './chat-picker.js';
import './roster-sheet.js';
import './invite-sheet.js';
import './contact-info.js';
import './find-people-sheet.js';
import './command-sheet.js';

/*
 * The chat list's verbs: the row menu (`ChatRowMenu.qml`), the list's
 * overflow entries (`ConversationsPage.qml`) and the chat header's way to a
 * contact's or a room's page. The tail of the row menu -- Refresh avatar,
 * Copy address -- is common-actions.ts's; "Open in new window" has no
 * meaning in a page, so it is not offered.
 *
 * A room gets the bookmark verbs, anything else the contact verbs, and
 * `groupchat` picks between them, exactly as the Tk list's pair of menus do.
 */

contribute('chat-row', 100, ({ chat }, store) => [
    { label: t('Open chat'), icon: 'openInNew', run: () => void store.openChat(chat.jid) },
    // A room's calls are its occupants', not the room's; and a contact with
    // nothing online that can take a call is not offered one that would ring
    // out unanswered (`callable`, from the peer's caps).
    !chat.groupchat && chat.callable === true && { label: t('Start call'), icon: 'call', run: () => store.startCall(chat.jid) },
]);

/*
 * One entry that flips: the row is pinned or it is not, and offering the
 * other verb greyed out would say nothing the glyph does not. The same
 * entry sits on the chat header's menu, for whoever is there.
 */
function pinEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    const actions = chatActions(store);
    const pinned = (chat.pinned ?? 0) > 0;
    return {
        label: pinned ? t('Unpin chat') : t('Pin chat'),
        icon: 'pushPin',
        run: () => (pinned ? actions.unpin(acc, chat.jid) : actions.pin(acc, chat.jid)),
    };
}

/* "Mark read" (the user, 2026-10-12: "we also missing context menu item 'Mark read'"): a chat with unread messages, read up to its newest without opening it. */
contribute('chat-row', 140, ({ acc, chat }, store) => [
    chat.unread > 0 &&
        !!chat.last_message && {
            label: t('Mark read'),
            icon: 'doneAll',
            run: () => store.api.chatMarkRead(acc, chat.jid, chat.last_message!.timestamp),
        },
]);

contribute('chat-row', 150, ({ acc, chat }, store) => [pinEntry(acc, chat, store)]);

contribute('chat-row', 200, ({ acc, chat }, store) => {
    if (!chat.groupchat) return [];
    const actions = chatActions(store);
    return [
        {
            // The Tk list's "Join" tick: membership, not attendance. Ticked,
            // it leaves the room and forgets it; unticked, it joins and
            // remembers.
            label: t('Join'),
            icon: chat.autojoin ? 'check' : undefined,
            separator: true,
            run: () => (chat.autojoin ? actions.leaveRoom(acc, chat.jid) : actions.joinRoom(acc, chat.jid)),
        },
        { label: t('Force join request'), icon: 'login', run: () => actions.forceJoin(acc, chat.jid) },
    ];
});

contribute('chat-row', 300, ({ acc, chat }, store) => {
    const actions = chatActions(store);
    const title = chat.name || roomOf(chat.jid);
    const items: MenuItem[] = [];
    // Only a chat in neither the roster nor the bookmarks: the rest are
    // already somewhere this would put them. Not a room's private message,
    // whose JID is the occupant's in the room and nobody's address.
    if (!chat.groupchat && !isPm(chat) && chat.source === 'free') {
        items.push({ label: t('Add to contacts'), icon: 'personAdd', run: () => actions.addContact(acc, chat.jid) });
    }
    if (chat.groupchat || chat.source === 'roster') {
        items.push({
            label: chat.groupchat ? t('Edit name…') : t('Rename…'),
            icon: 'edit',
            run: () => void rename(store, acc, chat, title),
        });
        items.push({
            label: chat.groupchat ? t('Remove bookmark…') : t('Remove…'),
            icon: 'trash',
            danger: true,
            run: () => void remove(store, acc, chat),
        });
    }
    if (items[0]) items[0].separator = true;
    return items;
});

/*
 * Close the chat, last on the row menu and on the chat header's: "Close
 * chat" takes it off the list with its history kept, and a new message or
 * opening it again brings it back; a room we are in is "Leave and close…",
 * which asks first and keeps the bookmark with autojoin off. Saved messages
 * has neither.
 */
function closeEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | null {
    const item = chatActions(store).closeEntry(acc, chat);
    return item && { ...item, separator: true };
}

contribute('chat-row', 1000, ({ acc, chat }, store) => [closeEntry(acc, chat, store)]);

contribute('chat-header', 1000, ({ acc, chat }, store) => [closeEntry(acc, chat, store)]);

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

/*
 * The ways to someone new, first on the list's overflow menu as they are on
 * the Qt one. Each opens its sheet on the account the list is showing.
 */
// The pencil's menu (the user, 2026-10-10: "saved messages, join room, etc
// goes to write message (this will be popup menu like now burger)"): New
// chat first (chat-list.ts), then Saved messages, the chat with oneself
// (STORAGE.md §6.3).
contribute('compose', 10, (_ctx, store) => {
    const acc = store.state.activeAccount;
    return [{ label: t('Saved messages'), icon: 'bookmark', disabled: !acc, run: () => void openSavedMessages(store) }];
});

// Join room... sits before these, from rooms.ts.
// Find people greyed out, with the reason under it, where the server has no
// people directory (the user, 2026-10-22); enabled while that is not known.
contribute('compose', 120, (_ctx, store) => {
    const acc = store.state.activeAccount;
    const open = (kind: string) => () => store.ui.open(kind, { acc });
    const dirs = directories(store);
    dirs.ensure(acc);
    const none = dirs.has(acc) === false;
    return [
        {
            label: t('Find people\u2026'),
            icon: 'search',
            disabled: !acc || none,
            subtitle: none ? t('This server has no people directory.') : undefined,
            run: open('find-people'),
        },
        { label: t('Invite a contact\u2026'), icon: 'qrCode', disabled: !acc, run: open('invite') },
    ];
});

/*
 * The list's order is the sort button's beside the search field (chat-list.ts,
 * as Signal for the Mac has it), and Refresh left the burger (the user,
 * 2026-10-05: "in burger menu remove "Refresh" button"): the list follows
 * the backend's events, and a reconnect reads it again.
 */

/*
 * The chat header's way to the page about the other side, which tapping the
 * header opens in the Qt client: the contact's for a 1:1 chat, the room's
 * for a group chat, as a sheet or as the column beside the chat
 * (`state/details.ts`). Beside it, for a contact, "Commands…": what they
 * offer to do (XEP-0050) in the command sheet, its own entry rather than a
 * card on the contact's page (the user, 2026-10-02), there when one of
 * their online resources advertises commands (`offersCommands`).
 */
/*
 * Contact info's More (contact-info.ts): renaming a contact, their commands
 * (XEP-0050) when one of their resources offers some, and copying the
 * address -- the chat-row menu's verbs, where the person is on screen.
 */
contribute('contact-info', 100, ({ acc, jid, chat, kind, address }, store) => {
    const items: MenuItem[] = [];
    if (kind === 'contact') {
        const row = chat ?? ({ jid, groupchat: false, source: 'roster' } as ChatEntry);
        items.push({ label: t('Rename…'), icon: 'edit', run: () => void rename(store, acc, row, row.name || '') });
    }
    if ((kind === 'contact' || kind === 'stranger') && offersCommands(store, acc, jid)) {
        items.push({ label: t('Commands\u2026'), icon: 'terminal', run: () => store.ui.open('adhoc', { acc, jid, name: chat?.name || jid }) });
    }
    if (address) {
        items.push({ label: t('Copy address'), icon: 'contentCopy', run: () => void store.ui.copy(address, t('Address copied')) });
    }
    return items;
});

contribute('chat-header', 100, ({ acc, chat }, store) => [
    chat.groupchat
        ? { label: t('Room details\u2026'), icon: 'group', run: () => details(store).open(acc, chat.jid, true) }
        : { label: t('Details\u2026'), icon: 'fingerprint', run: () => details(store).open(acc, chat.jid, false) },
    !chat.groupchat &&
        offersCommands(store, acc, chat.jid) && {
            label: t('Commands\u2026'),
            icon: 'terminal',
            run: () => store.ui.open('adhoc', { acc, jid: chat.jid, name: chat.name || chat.jid }),
        },
    pinEntry(acc, chat, store),
]);
