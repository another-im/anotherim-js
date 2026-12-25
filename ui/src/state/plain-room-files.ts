import { t, tn } from '../i18n/index.js';
import { rowIsMegolm } from '../protocol/megolm.js';
import { sameChat } from '../protocol/model.js';
import { plainTargets } from './forward.js';
import { gatewayChats } from './gateway-chat.js';
import { omemoChats } from './omemo-chat.js';
import { orAfter } from './or-after.js';
import { neverPlainFiles } from './preferences.js';
import { isSecretChatJid } from './secret-chat.js';
import { chatWord, roomWord } from './room-word.js';
import type { Store } from './store.js';
import { chatNameOf } from './person-name.js';

/*
 * Files sent into a chat whose message goes in the clear (libtacky issue
 * #79; rooms first, one-to-one chats by the owner's ruling of 2026-12-11).
 * Such a file goes up in the clear, an https link beside the message
 * (libtacky 1.4.0: an upload is encrypted exactly when its message is;
 * through 1.4.0-rc4 it went as an `aesgcm://` link whose key rode in the
 * clear beside it). With "Always encrypt files before sending" on
 * (`neverPlainFiles`, the default) the user is asked first, once for the
 * whole send, as a forward into such a chat is (state/forward.ts
 * `confirmPlainForward`): Cancel keeps the tray and the words, "Send
 * unencrypted" sends them in the clear. Off, nothing is asked. Words alone
 * are never asked about (the owner, 2026-12-15).
 *
 * Not asked: a secret chat (OTR or Telegram, its own encryption) and a
 * gateway's contact (a Telegram chat is never end-to-end encrypted, and
 * libtacky sends its files to the gateway's own upload in the clear).
 */

/** How long Send's question waits for libtacky's word, each time it asks for one. */
const GATE_MS = 250;

/**
 * Whether `count` files may go into `jid` now: true at once where nothing
 * is to ask (the setting off, a Matrix chat's Megolm, a chat under OMEMO, a
 * secret chat, a gateway's contact), else the question's answer.
 *
 * Send waits for it with its words and its files still in the field, so
 * libtacky has GATE_MS to say how the chat goes; one that is busy says it to
 * the files' rows, and the question stays owed. `late` is given by that
 * asking, and called where it is still not known: it has the time it takes,
 * and leaves the next send's marks alone. So has Send in an app that is not connected: there
 * the file is libtacky's at once, and no row of the page's asks (Store.#sendByPath).
 */
export async function askPlainRoomFiles(store: Store, acc: string, jid: string, count: number, late?: () => void): Promise<boolean> {
    const mark = (owed: boolean, answered = false) => (late ? owed && late() : store.oweAsk(acc, jid, owed, answered));
    mark(false);
    if (count < 1 || !neverPlainFiles(store.settings)) return true;
    const row = store.state.chats.find((c) => sameChat(c, acc, jid));
    if (!jid || (row && rowIsMegolm(row)) || isSecretChatJid(store.state.chats, acc, jid)) return true;
    // A room's own chat (room?join) not listed yet is a room's all the same (Store.openChat).
    const room = row ? !!row.groupchat : /\?join$/.test(jid);
    if (!room && gatewayChats(store).encryptionGateway(acc, jid)) return true;
    // A yes is the file's own: one that waits for the network after it is not asked about again.
    const ask = async (known = true) => {
        const yes = await store.ui.confirm({
            // Not known: nothing here says it goes in the clear.
            title: known ? tn('Send this file unencrypted?', 'Send these files unencrypted?', count) : tn('Send this file?', 'Send these files?', count),
            text: !known ? t('Whether {chat} is encrypted is not known yet: the server may be able to read this.', { chat: row?.name || chatNameOf(store, acc, jid) }) : tn(
                '{chat} is not end-to-end encrypted: the file can be read by the server.',
                '{chat} is not end-to-end encrypted: the files can be read by the server.',
                count,
                { chat: row?.name || chatNameOf(store, acc, jid) },
            ),
            confirm: known ? t('Send unencrypted') : t('Send'),
            safeFocus: true,
        });
        if (yes) mark(false, true);
        return yes;
    };
    // A room that has not said yet what it is, a contact whose devices are being looked for: nothing to ask about it. Its files wait, and the question stays owed (Store.#roomFirst).
    const whole = !!late || (store.backend.hostUploads && store.state.connState[acc] !== 'connected');
    const soon = <T, F>(p: Promise<T>, busy: F): Promise<T | F> => (whole ? p : orAfter(p, GATE_MS, busy));
    if ((await soon((room ? roomWord : chatWord)(store.api, acc, jid).catch(() => 'clear'), 'unknown')) === 'unknown') {
        // A contact's chat drawn as "Not encrypted" by what was last written in it is asked about at once, as ever; a yes holds whatever is heard then.
        // Not connected in an app, the file is libtacky's at once and no row could ask later: now.
        if ((!whole || late) && (room || omemoChats(store).get(acc, jid).reason !== 'last_clear')) {
            mark(true);
            return true;
        }
        return ask(!whole || !!late);
    }
    const plain = await soon(plainTargets(store, acc, [{ jid, name: row?.name ?? '', groupchat: room }]), null);
    if (!plain) mark(true);
    return !plain?.length || ask();
}

