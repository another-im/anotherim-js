import type { SharedPin } from '../protocol/generated/api.js';
import { sameChat, type ChatEntry, type Message } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { isQuiet, mutes } from './mute.js';
import { sharedPins } from './shared-pins.js';
import type { Store } from './store.js';
import { chatTitle } from './stranger-name.js';

/**
 * A line in the chat for a message pinned for both or for everyone
 * (issue #176): "Name pinned “text”", "You pinned “text”" for our own on
 * every device, a press going to the pinned message. libtacky keeps no row
 * for the pin's marker, only the chat's shared pins (`chats shared_pins`,
 * state/shared-pins.ts), so the lines are drawn from those, each where its
 * pin was set; an unpinned message's line goes with its pin. "Pin for me"
 * (state/pins.ts) draws none.
 */

/** The prefix of a pin line's id: a row of no backend, told apart by it. */
export const PIN_LINE = 'sharedpin:';

/**
 * The lines for `chat`'s shared pins, as service rows of kind `pin`, among
 * `messages` (the rows on screen): those set within or after them, the
 * pinned message's first line from them when it is there.
 */
export function pinLines(store: Store, acc: string, chat: ChatEntry, messages: readonly Message[]): Message[] {
    const pins = sharedPins(store).list(acc, chat.jid);
    if (!pins.length) return [];
    const from = messages[0]?.timestamp ?? 0;
    const out: Message[] = [];
    for (const p of pins) {
        const ts = Number(p.at) * 1_000_000;
        if (!ts || ts < from) continue;
        const pinned = messages.find((m) => (p.message_id && m.id === p.message_id) || (p.timestamp && m.timestamp === p.timestamp));
        const body = pinned?.content?.type === 'text' || pinned?.content?.type === 'media' ? (pinned.content.body ?? '') : '';
        out.push({
            id: `${PIN_LINE}${p.id}`,
            timestamp: ts,
            is_outgoing: p.own,
            from_jid: p.own ? acc : chat.groupchat ? `${chat.jid.split('?')[0]}/${p.by}` : p.by,
            reply_to_id: p.id,
            reply_body: body,
            content: { type: 'service', kind: 'pin', actor: p.own ? acc : p.by },
        } as Message);
    }
    return out;
}

/** `list` with the pin lines put in their places by time. */
export function withPinLines(store: Store, acc: string, chat: ChatEntry, list: readonly Message[]): readonly Message[] {
    const lines = pinLines(store, acc, chat, list);
    if (!lines.length) return list;
    return [...list, ...lines].sort((a, b) => a.timestamp - b.timestamp);
}

/** The pin a line stands for, for a press on it: its pinned message's stamp here, 0 while it is not stored. */
export function pinLineTarget(store: Store, acc: string, jid: string, key: string): number {
    if (!key.startsWith(PIN_LINE)) return 0;
    const id = key.slice(PIN_LINE.length);
    return Number(sharedPins(store).list(acc, jid).find((p) => p.id === id)?.timestamp ?? 0);
}

/** A pin set by someone else this long ago or less is news; older ones came with the history. */
const FRESH_S = 120;

/**
 * Tell a pin someone else set, live, as a notice of its chat (issue #176):
 * under the chat's own notification setting (none while it is muted or
 * quiet), never for our own or for what a list read brought from history.
 * `deliver` is the notifier's, `onScreen` whether the chat is in front.
 */
export function useSharedPinNotices(
    store: Store,
    deliver: (acc: string, jid: string, title: string, body: string) => void,
    onScreen: (acc: string, jid: string) => boolean,
): void {
    const seen = new Map<string, Set<string>>();
    store.backend.on('chats', 'SharedPins', (a: Record<string, unknown>) => {
        const acc = typeof a.acc === 'string' ? a.acc : '';
        const jid = typeof a.jid === 'string' ? a.jid : '';
        if (!acc || !jid) return;
        const pins = (Array.isArray(a.pins) ? a.pins : []) as SharedPin[];
        const key = `${acc}\n${jid}`;
        const before = seen.get(key);
        seen.set(key, new Set(pins.map((p) => p.id)));
        const now = Date.now() / 1000;
        for (const p of pins) {
            if (p.own || before?.has(p.id) || now - Number(p.at) > FRESH_S) continue;
            const row = store.state.chats.find((c) => sameChat(c, acc, jid.replace(/\?join$/, '')) || sameChat(c, acc, jid));
            if (!row || isQuiet(row) || mutes(store).silences(acc, row.jid, false) || onScreen(acc, row.jid)) continue;
            const name = row.groupchat ? p.by : chatTitle(store, acc, row);
            deliver(acc, row.jid, chatTitle(store, acc, row), t('{name} pinned a message', { name }));
        }
    });
}
