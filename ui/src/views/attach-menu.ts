import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { isMtproto } from '../state/mtproto.js';
import { matrixE2eEnabled } from '../state/preferences.js';
import type { Store } from '../state/store.js';
import { contribute, menuItems } from './menus.js';
import { canLocate } from './sheets/send-location.js';
import './sheets/share-contact.js';
import './sheets/send-location.js';
import './quick-reply-sheet.js';
import { pollsAllowed } from './sheets/poll-sheet.js';

/**
 * The paperclip's menu (the user, 2026-10-27: "keep it file only (left
 * click/tap) but right click/long tap can add location or whatever"): a
 * click or a tap on the paperclip opens the file picker as it always did;
 * a right click or a long press opens this menu. File, the picker; Location,
 * one fix sent as a place, where the platform can locate (a browser tab, and
 * the Android app through its shell's own location call; WebKitGTK is given
 * none); Contact, a card of someone in the roster. A Telegram secret chat
 * carries files alone, and an encrypted Matrix chat takes no location
 * (libtacky 1.2 refuses one there rather than send it in the clear, {MATRIX
 * REFUSED location}). Poll opens the poll sheet (urn:fluux:poll:0) in a
 * one-to-one chat or a room, where `pollsAllowed` says the protocol goes.
 */

/** Whether a chat takes more than files from the attach menu. */
function rich(chat: ChatEntry): boolean {
    return !isMtproto(chat);
}

contribute('attach', 100, ({ pickFiles }) => [{ label: t('File'), icon: 'attachFile', run: pickFiles }]);

contribute('attach', 200, ({ acc, chat }, store) => [
    rich(chat) &&
        !(matrixE2eEnabled(store.settings) && chat.matrix?.encrypted === true) &&
        canLocate() && {
            label: t('Location'),
            icon: 'mapPin',
            run: () => store.ui.open('send-location', { acc, jid: chat.jid }),
        },
    rich(chat) && {
        label: t('Contact'),
        icon: 'contactCard',
        run: () => store.ui.open('share-contact', { acc, jid: chat.jid }),
    },
    pollsAllowed(store, acc, chat) && {
        label: t('Poll'),
        icon: 'poll',
        run: () => store.ui.open('poll', { acc, jid: chat.jid }),
    },
]);

/** Open the attach menu for `chat` at `at` (the paperclip's top left). */
export function openAttachMenu(store: Store, acc: string, chat: ChatEntry, at: { x: number; y: number }, pickFiles: () => void): void {
    const items = menuItems('attach', { acc, chat, pickFiles }, store);
    // Files alone: the picker at once, as the paperclip always was.
    if (items.length === 1) return items[0]!.run();
    store.ui.menu({ x: at.x, y: at.y, items });
}
