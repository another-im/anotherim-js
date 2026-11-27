import { keyOf } from '../protocol/message-key.js';
import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { chatActions, roomOf } from '../state/chat-actions.js';
import { isPm } from '../state/muc-pm.js';
import { offersCommands } from '../state/peer-presence.js';
import { details } from '../state/details.js';
import { directories, directoryNote } from '../state/people.js';
import { contribute } from './menus.js';
import { rename, remove } from './contact-edits.js';
import { muteEntry } from './quiet-actions.js';
import { exitEntry, joinEntry, removeEntry, rowKind, selectEntry, workspaceEntry } from './chat-batch.js';
import './chat-picker.js';
import './invite-sheet.js';
import './contact-info.js';
import './find-people-sheet.js';
import './command-sheet.js';
import './room-follow-actions.js';
import './chat-groups.js';
import { isMtproto, mtprotoPeer } from '../state/mtproto.js';
import { isSecret, personOf } from '../state/secret-chat.js';
import { isSelfChat } from '../state/self-chat.js';
import { shownJid } from '../protocol/jid.js';

// Rename… and Remove…, kept in contact-edits.ts so a page can use them without this module's views.
export { rename, remove };

/*
 * The chat list's verbs: the row menu (`ChatRowMenu.qml`), the list's
 * overflow entries (`ConversationsPage.qml`) and the chat header's way to a
 * contact's or a room's page. "Open in new window" has no meaning in a page,
 * so it is not offered.
 *
 * The row menu's groups (#147; reworked 2026-11-27, the user: "too many
 * close buttons -- rework the context menus"), frequent first, destructive
 * last, each shown when it has an entry:
 *
 * - `act`: Pin chat, Notifications (quiet-actions.ts), Mark read, Join (a
 *   room we are out of), Start call, Start secret chat (secret-chats.ts),
 *   Add to contacts;
 * - a room's follow verbs, a secret chat's own (their own lines);
 * - `organize`: Move to workspace › (chat-batch.ts), Add to group ›
 *   (chat-groups.ts), Select (the list's selection mode);
 * - `edit`: Rename… (Edit name… for a plain room), Refresh avatar
 *   (common-actions.ts);
 * - `close`: the one way out (Close chat, Leave and close…, Leave room…
 *   for a MUX room), Clear history… (local-delete.ts);
 * - `remove`: Block… (quiet-actions.ts), Remove… for a contact or Delete
 *   bookmark… for a room, red and last.
 *
 * No "Open chat": a click on the row opens it. No "Copy address": the
 * address is under the menu's title, copied on a click (chat-list.ts).
 */

/*
 * One entry that flips: the row is pinned or it is not, and offering the
 * other verb greyed out would say nothing the glyph does not. The same
 * entry sits on the chat header's menu, for whoever is there.
 */
export function pinEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    const actions = chatActions(store);
    // The workspace in front's pins (each workspace has its own), else the account's.
    const pinned = actions.pinPlace(acc, chat) > 0;
    return {
        label: pinned ? t('Unpin chat') : t('Pin chat'),
        icon: 'pushPin',
        run: () => (pinned ? actions.unpin(acc, chat.jid) : actions.pin(acc, chat.jid)),
    };
}

contribute('chat-row', 110, ({ acc, chat }, store) => [pinEntry(acc, chat, store)], 'act');

/* "Mark read" (the user, 2026-10-12: "we also missing context menu item 'Mark read'"): a chat with unread messages, read up to its newest without opening it. */
contribute(
    'chat-row',
    130,
    ({ acc, chat }, store) => [
        chat.unread > 0 &&
            !!chat.last_message && {
                label: t('Mark read'),
                icon: 'doneAll',
                run: () => store.api.chatMarkRead(acc, chat.jid, keyOf(chat.last_message)),
            },
    ],
    'act',
);

// A room's calls are its occupants', not the room's; a contact whose
// devices take no call is not offered one, and one who appears offline is
// rung after a confirm (store.startCall, state/call-reach.ts). Under the
// row's own account, not the active one (RV18 L4). Nor the chat with
// ourselves, which nobody answers (#140).
contribute(
    'chat-row',
    140,
    ({ acc, chat }, store) => [
        !chat.groupchat &&
            !isSelfChat(chat, acc) &&
            store.reachOf(chat, acc || chat.acc || store.state.activeAccount) !== 'no' && {
                label: t('Start call'),
                icon: 'call',
                run: () => store.startCall(chat.jid, false, acc || chat.acc || undefined),
            },
    ],
    'act',
);

// Only a chat in neither the roster nor the bookmarks: the rest are already
// somewhere this would put them. Not a room's private message, whose JID is
// the occupant's in the room and nobody's address. Nor the chat with
// ourselves, which is no stranger (#140).
contribute(
    'chat-row',
    160,
    ({ acc, chat }, store) => [
        !chat.groupchat &&
            !isPm(chat) &&
            !isSelfChat(chat, acc) &&
            chat.source === 'free' && { label: t('Add to contacts'), icon: 'personAdd', run: () => chatActions(store).addContact(acc, chat.jid) },
    ],
    'act',
);

// And on contact info's More tile, for a contact or a stranger we have a
// chat with: Mute first (the user, 2026-10-25: "move 'mute' to 'more'"),
// then the pin.
contribute('contact-info', 100, ({ acc, kind, chat }, store) => [
    (kind === 'contact' || kind === 'stranger') && !!chat && muteEntry(acc, chat, store),
    (kind === 'contact' || kind === 'stranger') && !!chat && pinEntry(acc, chat, store),
]);

// A room we are not in: Join (one item where a Join tick and Force join
// request were: a room set to join and dropped is asked again).
contribute('chat-row', 135, ({ acc, chat }, store) => [joinEntry(acc, chat, store)], 'act');

// Where the chat goes: Move to workspace ›, Groups, Select (the user, 2026-11-27).
contribute('chat-row', 250, ({ acc, chat }, store) => [workspaceEntry(store, [{ acc, chat }])], 'organize');
contribute('chat-row', 260, ({ acc, chat }, store) => [selectEntry(acc, chat, store)], 'organize');

/**
 * A chat the roster or the bookmarks hold: the one Rename… and Remove… are
 * for. Not the chat with ourselves: it is named after our profile, so
 * Rename… would do nothing, and Remove… would be about our own roster
 * entry, if any (#140).
 */
function kept(acc: string, chat: ChatEntry): boolean {
    const kind = rowKind(acc, chat);
    return kind === 'room' || kind === 'contact';
}

contribute(
    'chat-row',
    300,
    ({ acc, chat }, store) => [
        kept(acc, chat) && {
            label: chat.groupchat ? t('Edit name…') : t('Rename…'),
            icon: 'edit',
            run: () => void rename(store, acc, chat, chat.name || roomOf(chat.jid)),
        },
    ],
    'edit',
);

/*
 * The chat's one way out (chat-batch.ts `exitEntry`): Close chat, Leave
 * and close… for a room we are in, Leave room… for a MUX room; none for
 * the chat with oneself. On the row's menu with Clear history… (#147);
 * last on the chat header's.
 */
contribute('chat-row', 400, ({ acc, chat }, store) => [exitEntry(acc, chat, store)], 'close');

contribute('chat-header', 1000, ({ acc, chat }, store) => {
    const item = exitEntry(acc, chat, store);
    return [item && { ...item, separator: true }];
});

// Red and last: Remove… for a contact, Delete bookmark… for a plain room (left, deleted and closed in one go).
contribute('chat-row', 510, ({ acc, chat }, store) => [removeEntry(acc, chat, store, remove)], 'remove');

/*
 * The ways to someone new, first on the list's overflow menu as they are on
 * the Qt one. Each opens its sheet on the account the list is showing.
 */
// The pencil's menu (the user, 2026-10-10: "saved messages, join room, etc
// goes to write message (this will be popup menu like now burger)"): New
// chat first (chat-list.ts). The chat with oneself left it on 2026-10-27
// for My profile's Open chat, as it left the account menu (the user:
// "Saved messages button should be removed and moved to "Open chat" in My
// profile").
// Join room... sits before these, from rooms.ts.
// Find people greyed out, with the reason under it, where the server has no
// people directory (the user, 2026-10-22), and while that is not known yet
// (#45: "we should not allow to execute it").
contribute('compose', 120, (_ctx, store) => {
    const acc = store.state.activeAccount;
    const open = (kind: string) => () => store.ui.open(kind, { acc });
    const dirs = directories(store);
    dirs.ensure(acc);
    const has = dirs.has(acc);
    return [
        {
            label: t('Find people'),
            icon: 'search',
            disabled: !acc || has !== true,
            subtitle: acc ? directoryNote(has) : undefined,
            run: open('find-people'),
        },
        { label: t('Invite a contact…'), icon: 'qrCode', disabled: !acc, run: open('invite') },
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
 * Contact info (contact-info.ts) has none of these in a menu: its name
 * renames a contact in place, its address copies on a tap, and Commands…
 * is a row of its own.
 */
contribute('chat-header', 100, ({ acc, chat }, store) => [
    chat.groupchat
        ? { label: t('Room details'), icon: 'group', run: () => details(store).open(acc, chat.jid, true) }
        : { label: t('Details'), icon: 'info', run: () => details(store).open(acc, isMtproto(chat) ? mtprotoPeer(chat) : personOf(chat), false) },
    // A room's way to invite someone, where it is looked for first (the
    // user, 2026-10-25: "i cannot invite even in '...' despite im an owner").
    chat.groupchat &&
        !isPm(chat) && {
            label: t('Invite\u2026'),
            icon: 'personAdd',
            run: () => store.ui.open('muc-invite', { acc, jid: roomOf(chat.jid), name: chat.name || roomOf(chat.jid) }),
        },
    !chat.groupchat &&
        !isMtproto(chat) &&
        !isSecret(chat) &&
        offersCommands(store, acc, chat.jid) && {
            label: t('Commands'),
            icon: 'terminal',
            run: () => store.ui.open('adhoc', { acc, jid: chat.jid, name: chat.name || shownJid(chat.jid) }),
        },
    pinEntry(acc, chat, store),
    workspaceEntry(store, [{ acc, chat }]),
]);
