import { t } from '../i18n/index.js';
import { messageAttachments, roomOf, type ChatEntry, type Message } from '../protocol/model.js';
import type { Mux } from './mux.js';
import type { Store } from './store.js';

/*
 * What a MUX channel may keep from us beside writing (mux-perm-0 §3): files
 * (`attach`), polls (`send-polls`), pins for everyone (`pin`). The service
 * refuses what it can see from 0.4-rc5 on; inside the encryption it sees
 * nothing, so there this app alone holds to it.
 *
 * Held back only where the service said so: rights not read yet, a room
 * that is no MUX one, and a service that does not know the right all pass.
 *
 * A file is what the service takes for one: pictures, voice and video
 * messages, GIFs, stickers, apps (.xdc), long words sent as a text file,
 * and a forward of any of these. A place, a contact and a forwarded poll
 * (its words) are none.
 */
export type ChannelRight = 'attach' | 'send-polls' | 'pin';

/** The room and the channel of a chat of ours, null for one that is no MUX channel. */
function channelOf(store: Store, acc: string, jid: string): { room: string; channel: string } | null {
    const at = roomOf(jid).toLowerCase();
    const row = store.state.chats.find((c: ChatEntry) => !!c.mux_room && !!c.groupchat && (!c.acc || c.acc === acc) && roomOf(c.jid).toLowerCase() === at);
    return row?.mux_room ? { room: roomOf(row.mux_room).toLowerCase(), channel: at } : null;
}

/** Whether the channel is known to keep `right` from us. */
export function withheld(store: Store, acc: string, jid: string, right: ChannelRight): boolean {
    const c = channelOf(store, acc, jid);
    // Peeked, not imported: the senders this guards are what mux.ts is built on.
    return !!c && !!store.peekFeature<Mux>('mux')?.withholds(acc, c.room, c.channel, right);
}

/** The same by the channel's answer of this moment (`Mux.withholdsNow`): asked where something is about to go. */
export async function withheldNow(store: Store, acc: string, jid: string, right: ChannelRight): Promise<boolean> {
    const c = channelOf(store, acc, jid);
    return !!c && !!(await store.peekFeature<Mux>('mux')?.withholdsNow(acc, c.room, c.channel, right));
}

export function withheldText(right: ChannelRight): string {
    switch (right) {
        case 'attach':
            return t('You may not send files here.');
        case 'send-polls':
            return t('You may not send polls here.');
        default:
            return t('You may not pin messages here.');
    }
}

/** `withheld`, said in a line. */
export function heldBack(store: Store, acc: string, jid: string, right: ChannelRight): boolean {
    if (!withheld(store, acc, jid, right)) return false;
    store.ui.toast(withheldText(right), 5000);
    return true;
}

/** `withheldNow`, said in a line. */
export async function heldBackNow(store: Store, acc: string, jid: string, right: ChannelRight): Promise<boolean> {
    if (!(await withheldNow(store, acc, jid, right))) return false;
    store.ui.toast(withheldText(right), 5000);
    return true;
}

/** Whether a message goes as a file: its attachments, a sticker. */
export function hasFiles(m: Message): boolean {
    return !m.retracted && (m.sticker === true || messageAttachments(m).length > 0);
}

/** `heldBack` for a row of ours sent again: by what it carries. */
export function rowHeldBack(store: Store, acc: string, jid: string, m: Message): boolean {
    return (hasFiles(m) && heldBack(store, acc, jid, 'attach')) || (!!m.content?.poll && heldBack(store, acc, jid, 'send-polls'));
}
