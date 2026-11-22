import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { isMtproto } from '../state/mtproto.js';
import { isSecret } from '../state/secret-chat.js';
import type { ChatEntry } from '../protocol/model.js';

/*
 * The chat-row entries every chat has, whatever else contributes. Also the
 * smallest example of a feature module -- contribute from here, import it
 * in features.ts, done -- and of a translated one: every string a person
 * reads goes through `t()`, the toast included, and stays English in the
 * source (docs/i18n.md).
 */

/**
 * The address the row menu shows under its title, copied on a click (#147,
 * in place of a "Copy address" item): none for a Telegram secret chat or an
 * OTR one, whose address is no one's to copy.
 */
export function rowAddress(chat: ChatEntry): string {
    return isMtproto(chat) || isSecret(chat) ? '' : chat.jid.replace(/\?join$/, '');
}

// A Telegram secret chat's picture is the contact's. With Rename… (contacts.ts).
contribute(
    'chat-row',
    310,
    ({ acc, chat }, store) =>
        isMtproto(chat) || isSecret(chat)
            ? []
            : [
                  {
                      label: t('Refresh avatar'),
                      icon: 'refresh',
                      run: () => store.avatars.refresh(acc, chat.jid),
                  },
              ],
    'edit',
);
