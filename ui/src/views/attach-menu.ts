import { t } from '../i18n/index.js';
import { DICE } from '../protocol/model.js';
import type { ChatEntry } from '../protocol/model.js';
import { androidShell } from '../state/android-shell.js';
import { gatewayFor } from '../state/gateway-chat.js';
import { isMtproto } from '../state/mtproto.js';
import { isPm } from '../state/muc-pm.js';
import { omemoRooms } from '../state/omemo-room.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { contribute, menuItems } from './menus.js';
import { canLocate } from './sheets/send-location.js';
import './sheets/poll-create.js';
import './sheets/share-contact.js';
import './sheets/send-location.js';

/**
 * The composer's paperclip (libtacky 1.1.5, the content spec's attach
 * menu): File, the picker as before; Location, one fix sent as a place,
 * where the platform can locate (a browser tab: WebKitGTK and the Android
 * WebView are given no location here); Poll; Contact, a card of someone in
 * the roster; Dice, the six Telegram rolls. A Telegram secret chat carries
 * files alone, and a room's private message no polls.
 */

/** Whether a chat takes more than files from the attach menu. */
function rich(chat: ChatEntry): boolean {
    return !isMtproto(chat);
}

/** The gateway a chat goes through, a room's included: where a poll may ask to be anonymous. */
function viaGateway(store: Store, acc: string, chat: ChatEntry): boolean {
    if (isPm(chat)) return false;
    return !!(chat.groupchat ? omemoRooms(store).gatewayOf(acc, chat.jid) : gatewayFor(store, acc, chat.jid));
}

contribute('attach', 100, ({ pickFiles }) => [{ label: t('File'), icon: 'attachFile', run: pickFiles }]);

contribute('attach', 200, ({ acc, chat }, store) => [
    rich(chat) &&
        canLocate() &&
        !androidShell() && {
            label: t('Location'),
            icon: 'mapPin',
            run: () => store.ui.open('send-location', { acc, jid: chat.jid }),
        },
    rich(chat) &&
        !isPm(chat) && {
            label: t('Poll'),
            icon: 'poll',
            run: () => store.ui.open('poll-create', { acc, jid: chat.jid, gateway: viaGateway(store, acc, chat) ? 1 : 0 }),
        },
    rich(chat) && {
        label: t('Contact'),
        icon: 'contactCard',
        run: () => store.ui.open('share-contact', { acc, jid: chat.jid }),
    },
    rich(chat) && {
        label: t('Dice'),
        icon: 'dice',
        more: true,
        run: () => openDice(store, acc, chat),
    },
]);

/** The six dice, a menu of their own where the attach menu was. */
function openDice(store: Store, acc: string, chat: ChatEntry): void {
    const at = lastAt;
    store.ui.menu({
        x: at.x,
        y: at.y,
        title: t('Roll'),
        items: Object.keys(DICE).map(
            (emoji): MenuItem => ({
                label: emoji,
                run: () => {
                    store.api.wire.message.send_dice({ acc, jid: chat.jid, emoji }).catch((err: unknown) => {
                        store.ui.toast(err instanceof Error ? err.message : String(err), 4000);
                    });
                },
            }),
        ),
    });
}

let lastAt = { x: 0, y: 0 };

/** Open the attach menu for `chat` at `at` (the paperclip's top left). */
export function openAttachMenu(store: Store, acc: string, chat: ChatEntry, at: { x: number; y: number }, pickFiles: () => void): void {
    lastAt = at;
    const items = menuItems('attach', { acc, chat, pickFiles }, store);
    // Files alone: the picker at once, as the paperclip always was.
    if (items.length === 1) return items[0]!.run();
    store.ui.menu({ x: at.x, y: at.y, items });
}
