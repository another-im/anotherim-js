import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { isMtproto } from '../state/mtproto.js';
import { isSecret } from '../state/secret-chat.js';

/*
 * The chat-row entries every chat has, whatever else contributes: the tail
 * of `ChatRowMenu.qml`. Also the smallest example of a feature module --
 * contribute from here, import it in features.ts, done -- and of a
 * translated one: every string a person reads goes through `t()`, the toast
 * included, and stays English in the source (docs/i18n.md).
 */

// A Telegram secret chat's address is no one's to copy, and its picture is the contact's.
contribute('chat-row', 900, ({ acc, chat }, store) => isMtproto(chat) || isSecret(chat) ? [] : [
    {
        label: t('Refresh avatar'),
        icon: 'refresh',
        separator: true,
        run: () => store.avatars.refresh(acc, chat.jid),
    },
    {
        label: t('Copy address'),
        icon: 'contentCopy',
        run: () => void store.ui.copy(chat.jid.replace(/\?join$/, ''), t('Address copied')),
    },
]);
