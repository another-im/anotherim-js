import { t } from '../i18n/index.js';
import { withheld, withheldNow, withheldText } from '../state/mux-rights.js';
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
import { apps, appAccept } from '../state/apps.js';
import { isSecret } from '../state/secret-chat.js';
import { mailChats } from '../state/chatmail.js';
import { gatewayFor } from '../state/gateway-chat.js';
import { sealsTextOnly } from '../state/omemo-chat.js';
import { rowIsMegolm } from '../protocol/megolm.js';

/**
 * The paperclip's menu: a click or a tap on the paperclip opens the file picker;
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

/** No files here: File says why, so nobody looks for it. */
contribute('attach', 100, ({ acc, chat, pickFiles }, store) => [
    {
        label: t('File'),
        icon: 'attachFile',
        ...(withheld(store, acc, chat.jid, 'attach') ? { disabled: true, subtitle: withheldText('attach'), whole: true } : {}),
        run: pickFiles,
    },
]);

contribute('attach', 200, ({ acc, chat }, store) => [
    rich(chat) &&
        !(matrixE2eEnabled(store.settings) && chat.matrix?.encrypted === true) &&
        canLocate() && {
            label: t('Location'),
            icon: 'mapPin',
            run: () => store.ui.open('send-location', { acc, jid: chat.jid }),
        },
    // libtacky refuses a card in a Delta Chat chat.
    rich(chat) && !mailChats(store).carries(acc, chat.jid) && {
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

/**
 * App…: a .xdc picked here goes as a XEP-0491 app (`webxdc send_app`), its
 * thread the instance, rather than as a file. Not in a secret chat (text
 * only), an encrypted Matrix chat, a chat behind a gateway, where nothing
 * would run it, nor a MUX room that can seal words alone or keeps files from us.
 */
contribute('attach', 250, ({ acc, chat }, store) => [
    rich(chat) &&
        !isSecret(chat) &&
        !rowIsMegolm(chat) &&
        !gatewayFor(store, acc, chat.jid) &&
        !mailChats(store).carries(acc, chat.jid) &&
        !sealsTextOnly(store, acc, chat) &&
        !withheld(store, acc, chat.jid, 'attach') &&
        !!store.backend.files && {
            label: t('App…'),
            icon: 'apps',
            run: () => {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = appAccept();
                input.style.display = 'none';
                input.addEventListener('change', () => {
                    const file = input.files?.[0];
                    input.remove();
                    if (file) void apps(store).sendFile(acc, chat.jid, file);
                });
                document.body.append(input);
                input.click();
            },
        },
]);

/** Open the attach menu for `chat` at `at` (the paperclip's top left). */
export function openAttachMenu(store: Store, acc: string, chat: ChatEntry, at: { x: number; y: number }, pickFiles: () => void): void {
    // Given back meanwhile? The next press has it.
    if (withheld(store, acc, chat.jid, 'attach')) void withheldNow(store, acc, chat.jid, 'attach');
    const items = menuItems('attach', { acc, chat, pickFiles }, store);
    // Files alone: the picker at once, as the paperclip always was.
    if (items.length === 1 && !items[0]!.disabled) return items[0]!.run();
    store.ui.menu({ x: at.x, y: at.y, items });
}
