import { roomOf, type ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';

/**
 * A group this device encrypted in became a MUX room in which some encrypt
 * and some do not (mux-0 §6.4 rule 4, libtacky 1.5's `mux_lobby_choice` on
 * its row). `ask`: we go on encrypting, and the user is asked once, as the
 * chat opens. `required`: encryption is not possible there any more, and
 * what is written waits for the user's word (the line under the chat's
 * header, views/chat-view.ts).
 *
 * The question counts as asked once it is up: noted at once (`dismiss`), so
 * that closing the app on it asks nothing again. Its answer is libtacky's
 * chat switch, which the account's other devices take over; Esc is "Keep
 * encrypting".
 */
const asked = new WeakMap<Store, Set<string>>();

export function askLobbyChoice(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'mux_lobby_choice'>): void {
    if (chat.mux_lobby_choice !== 'ask') return;
    const room = roomOf(chat.jid);
    let had = asked.get(store);
    if (!had) asked.set(store, (had = new Set()));
    const k = `${acc} ${room.toLowerCase()}`;
    if (had.has(k)) return;
    had.add(k);
    void lobbyChoice(store, acc, room, 'dismiss');
    void store.ui
        .choose({
            title: t('Keep encrypting your messages?'),
            text: t('Not everyone here encrypts.'),
            confirm: t('Keep encrypting'),
            alternate: t('Write unencrypted'),
            noCancel: true,
        })
        .then((answer) => lobbyChoice(store, acc, room, answer === 'alternate' ? 'clear' : 'encrypt'));
}

/** Tell libtacky the user's word on a room (`mux lobby_choice`); a refusal is said. */
export async function lobbyChoice(store: Store, acc: string, jid: string, choice: 'encrypt' | 'clear' | 'dismiss'): Promise<void> {
    try {
        await store.api.wire.mux.lobby_choice({ acc, room: roomOf(jid), choice });
    } catch (err) {
        console.warn('anotherim: mux lobby_choice failed:', err instanceof Error ? err.message : String(err));
        if (choice === 'clear') store.ui.toast(t('Encryption could not be turned off.'), 5000);
    }
}
