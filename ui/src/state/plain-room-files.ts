import { t, tn } from '../i18n/index.js';
import { shownJid } from '../protocol/jid.js';
import { rowIsMegolm } from '../protocol/megolm.js';
import { sameChat } from '../protocol/model.js';
import { plainTargets } from './forward.js';
import { gatewayChats } from './gateway-chat.js';
import { confirmPlainSend, neverPlainFiles } from './preferences.js';
import { isSecretChatJid } from './secret-chat.js';
import type { Store } from './store.js';

/*
 * Files sent into a chat that is not end-to-end encrypted (libtacky issue
 * #79; rooms first, one-to-one chats by the owner's ruling of 2026-12-11). With "Encrypt files before sending" on (`neverPlainFiles`, libtacky's
 * file_never_plain) every upload is an `aesgcm://` share, but in a room
 * without OMEMO its url, key and all, goes in a plain message: the server
 * (and a room's members) read the file anyway. So the user is asked first,
 * once for the whole send, as a forward into such a chat is asked
 * (state/forward.ts `confirmPlainForward`): Cancel or Send unencrypted.
 *
 * Not asked: a secret chat (OTR or Telegram, its own encryption) and a
 * gateway's contact (a Telegram chat is never end-to-end encrypted, and
 * libtacky sends its files to the gateway's own upload in the clear).
 */

/**
 * Whether `count` files may go into `jid` now: true at once where nothing
 * is to ask (the setting off, confirm_plain_send off, a Matrix chat's Megolm, a chat under OMEMO, a
 * secret chat, a gateway's contact), else the question's answer.
 */
export async function askPlainRoomFiles(store: Store, acc: string, jid: string, count: number): Promise<boolean> {
    if (count < 1 || !neverPlainFiles(store.settings) || !confirmPlainSend(store.settings)) return true;
    const row = store.state.chats.find((c) => sameChat(c, acc, jid));
    if (!jid || (row && rowIsMegolm(row)) || isSecretChatJid(store.state.chats, acc, jid)) return true;
    const room = !!row?.groupchat;
    if (!room && gatewayChats(store).gatewayFor(acc, jid)) return true;
    const plain = await plainTargets(store, acc, [{ jid, name: row?.name ?? '', groupchat: room }]);
    if (!plain.length) return true;
    return store.ui.confirm({
        title: tn('Send this file unencrypted?', 'Send these files unencrypted?', count),
        text: tn(
            '{chat} is not end-to-end encrypted: the file can be read by the server.',
            '{chat} is not end-to-end encrypted: the files can be read by the server.',
            count,
            { chat: row?.name || shownJid(jid) },
        ),
        confirm: t('Send unencrypted'),
        safeFocus: true,
    });
}
