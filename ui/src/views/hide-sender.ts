import type { ChatEntry, Message, Occupant } from '../protocol/model.js';
import { isNotice, roomOf } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { hiddenSenders, senderOf } from '../state/hidden-senders.js';
import { mentionSource } from '../state/mentions.js';
import { isPm } from '../state/muc-pm.js';
import type { Store } from '../state/store.js';
import { voiceRequests } from '../state/voice-requests.js';
import type { MenuItem } from '../state/ui.js';
import { contribute } from './menus.js';

/*
 * "Hide messages from …" on a room message (state/hidden-senders.ts): on
 * another's message for anyone in the room but a visitor; Hide and "Stop
 * hiding" on one shown by Show; and the folded row's own menu, Show and
 * Stop hiding.
 */

/** The room's people now, for the real JID behind a nick or an occupant id; [] while not read. */
function hereOf(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'>): readonly Occupant[] {
    return mentionSource(store, acc, chat)?.here?.() ?? [];
}

/** Whether a message is a room message of someone else, whose sender can be hidden. */
export function hideable(chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'pm' | 'kind'>, m: Message): boolean {
    return !!chat.groupchat && !isPm(chat) && !m.is_outgoing && !m.retracted && !isNotice(m) && !m.unreadable && !!senderOf(m);
}

/** Whether the open chat's row is drawn folded: its sender hidden, and Show not pressed on it. */
export function veiled(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'pm' | 'kind'>, m: Message): boolean {
    return hideable(chat, m) && hiddenSenders(store).veils(acc, roomOf(chat.jid), m, hereOf(store, acc, chat));
}

function stopHiding(store: Store, acc: string, chat: ChatEntry, m: Message) {
    const who = senderOf(m, hereOf(store, acc, chat));
    return (
        !!who && {
            label: t('Stop hiding'),
            icon: 'person' as const,
            run: () => void hiddenSenders(store).unhide(acc, roomOf(chat.jid), who),
        }
    );
}

// Past View XML, before Delete: "Hide messages from …", or Hide and "Stop hiding" on a hidden one shown.
contribute('message', 940, ({ acc, chat, message: m }, store) => {
    if (!hideable(chat, m)) return [];
    const room = roomOf(chat.jid);
    const here = hereOf(store, acc, chat);
    const who = senderOf(m, here);
    if (!who) return [];
    const hidden = hiddenSenders(store);
    if (hidden.hides(acc, room, who)) {
        const stop = stopHiding(store, acc, chat, m);
        const items: MenuItem[] = [];
        // Shown by Show: Hide folds it again.
        if (hidden.shown(acc, room, m)) items.push({ label: t('Hide'), icon: 'eyeOff', run: () => hidden.unshow(acc, room, m) });
        if (stop) items.push(stop);
        return items.map((i, n) => (n ? i : { ...i, separator: true }));
    }
    // A visitor has no voice in the room, and no hiding either.
    if (voiceRequests(store).isVisitor(acc, room)) return [];
    const nick = who.nick || m.nick || '';
    return [
        {
            label: t('Hide messages from {nick}', { nick }),
            icon: 'eyeOff',
            separator: true,
            run: () => void hidden.hide(acc, room, who, nick),
        },
    ];
});

contribute('hidden-message', 100, ({ acc, chat, message: m }, store) => [
    { label: t('Show'), icon: 'eye', run: () => hiddenSenders(store).show(acc, roomOf(chat.jid), m) },
    stopHiding(store, acc, chat, m),
]);
