import { t, tn } from '../i18n/index.js';
import { shownJid } from '../protocol/jid.js';
import { rowIsMegolm } from '../protocol/megolm.js';
import { sameChat } from '../protocol/model.js';
import { plainTargets } from './forward.js';
import { neverPlainFiles } from './preferences.js';
import type { Store } from './store.js';

/*
 * Files sent into a room that is not end-to-end encrypted (libtacky issue
 * #79). With "Encrypt files before sending" on (`neverPlainFiles`, libtacky's
 * file_never_plain) every upload is an `aesgcm://` share, but in a room
 * without OMEMO its url, key and all, goes in a plain groupchat message: the
 * server and the room read the file anyway. So the user is asked first,
 * once for the whole send, as a forward into such a chat is asked
 * (state/forward.ts `confirmPlainForward`): Cancel or Send unencrypted.
 *
 * A one-to-one chat in the clear has the same case in libtacky; it is not
 * asked about here (the owner's ruling covers rooms).
 */

/**
 * Whether `count` files may go into `jid` now: true at once where nothing
 * is to ask (the setting off, not a room, a Matrix room's Megolm, a room
 * under OMEMO), else the question's answer.
 */
export async function askPlainRoomFiles(store: Store, acc: string, jid: string, count: number): Promise<boolean> {
    if (count < 1 || !neverPlainFiles(store.settings)) return true;
    const row = store.state.chats.find((c) => sameChat(c, acc, jid));
    if (!row?.groupchat || rowIsMegolm(row)) return true;
    const plain = await plainTargets(store, acc, [{ jid, name: row.name ?? '', groupchat: true }]);
    if (!plain.length) return true;
    return store.ui.confirm({
        title: tn('Send this file unencrypted?', 'Send these files unencrypted?', count),
        text: tn(
            '{chat} is not end-to-end encrypted: the file can be read by the server.',
            '{chat} is not end-to-end encrypted: the files can be read by the server.',
            count,
            { chat: row.name || shownJid(jid) },
        ),
        confirm: t('Send unencrypted'),
        safeFocus: true,
    });
}
