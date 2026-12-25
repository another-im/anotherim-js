import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { isEncryptedChannel, isMux } from '../protocol/mux.js';
import { chatLevel } from './mute.js';
import { omemoRooms } from './omemo-room.js';
import type { Push } from './push.js';
import type { Store } from './store.js';

/**
 * Whether the app says that a mention in an encrypted room does not ring
 * while it is closed. The account's server holds a mentions-only room's
 * messages back but for the mentions it can read, and it reads none in an
 * encrypted one. Not where it wakes this device to look (`Push.sealedWakes`,
 * the Android app alone), nor while that is not known. The one switch for
 * the line: false takes it out everywhere.
 */
export const CLOSED_MENTIONS_LINE = true;

/** That line, for an encrypted room (a MUX channel too) on mentions only, by choice or by default; '' for any other. */
export function closedMentionsLine(store: Store, acc: string, chat: ChatEntry | undefined, level: string = chatLevel(chat)): string {
    if (!CLOSED_MENTIONS_LINE || !chat?.groupchat || level !== 'mentions') return '';
    // Of a channel that has not said yet nothing is claimed.
    const sealed = isMux(chat) || chat.mux_encryption ? isEncryptedChannel(chat) && chat.mux_encryption !== 'unknown' : omemoRooms(store).get(acc, chat.jid).enabled;
    const push = store.peekFeature<Push>('push');
    return sealed && (!push || push.sealedWakes(acc) === false) ? t('With the app closed, mentions here do not ring.') : '';
}
