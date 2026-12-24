import type { ChatEntry } from '../protocol/model.js';
import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';
import { chatActions, inRoom } from '../state/chat-actions.js';
import { isPm } from '../state/muc-pm.js';
import { roomFollow } from '../state/room-follow.js';
import { errorText } from '../state/observable.js';
import { contribute } from './menus.js';

/*
 * A room's MUC/Sub verbs (state/room-follow.ts), on the chat header's menu
 * and the room page's, only where the room's service speaks it (the row
 * menu has the Follow verbs alone):
 *
 * - not followed: "Follow without joining" for a room we are out of,
 *   "Follow room" for one we are in (its messages then reach the push);
 * - followed: "Unfollow" -- a room we are in stays joined -- and, in a room
 *   we are in, "Leave, keep following".
 *
 * A MUX room or channel has none of them: what reaches us of it is chosen
 * in "Channel notifications…" (mux-notify.ts).
 *
 * A followed room is always offered its Unfollow, whatever the service is
 * known to say.
 */
export function followEntries(acc: string, chat: ChatEntry, store: Store, row = false): MenuItem[] {
    if (!chat.groupchat || isPm(chat) || chat.mux_room || chat.mux_encryption) return [];
    const follow = roomFollow(store);
    const followed = chat.followed === true || follow.followed(acc, chat.jid);
    if (!followed && follow.supported(acc, chat.jid) !== true) return [];
    const joined = inRoom(chat);
    const failed = (err: unknown) => store.ui.toast(t('Could not follow {room}: {reason}', { room: chat.name || chat.jid.replace(/\?join$/, ''), reason: errorText(err) }), 5000);
    if (!followed) {
        return [
            {
                label: joined ? t('Follow room') : t('Follow without joining'),
                icon: 'notifications',
                separator: true,
                run: () => void follow.follow(acc, chat.jid, chat.nick ?? '').catch(failed),
            },
        ];
    }
    if (row) return [];
    const items: MenuItem[] = [
        {
            label: t('Unfollow'),
            icon: 'notificationsOff',
            separator: true,
            run: () => void follow.unfollow(acc, chat.jid).catch((err: unknown) => store.ui.toast(errorText(err), 5000)),
        },
    ];
    if (joined) items.push({ label: t('Leave, keep following'), icon: 'logout', run: () => chatActions(store).leaveRoom(acc, chat.jid, true) });
    return items;
}

// The row keeps one way out: a followed room's
// Unfollow and "Leave, keep following" are the chat header's alone.
contribute('chat-row', 210, ({ acc, chat }, store) => followEntries(acc, chat, store, true));
contribute('chat-header', 210, ({ acc, chat }, store) => followEntries(acc, chat, store));
