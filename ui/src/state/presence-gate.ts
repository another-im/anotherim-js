import { chatAcc, type ChatEntry, type Message } from '../protocol/model.js';
import { isOwnServer } from '../protocol/jid.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { isSelfChat } from './self-chat.js';
import { bareJid } from '../views/jid.js';
import { privacyChoices } from './privacy-choices.js';

/**
 * Presence first, messages after (anotherim-desktop docs/discovery.md): where the
 * server bounces a message to anyone who has not granted us their presence
 * -- mod_block_strangers -- a 1:1 chat with such a person has no composer,
 * only the request to send or the wait for its answer. `ChatPage.qml`'s
 * `presenceGate`, and `ChatModel::strangerBounced` for the bounce.
 *
 * Drawn by `views/contacts-first.ts` when the preference is on; off unless
 * set, so a client keeps its composer whatever the roster says until someone
 * asks for the gate (the account's page, "Send messages to strangers" off).
 */

/** `open`: the composer. The others are the three lines the gate can say. */
export type GateState = 'open' | 'ask' | 'waiting' | 'bounced';

/** The account setting, as `AppSettings::contactsFirst` keys it; the app's, synced by libtacky (issue #88). */
export const CONTACTS_FIRST = 'contacts_first';

/** Whether the account's chat page asks first: its effective value (`setting privacy_status`), off unless chosen; asks while that is unread (fail private). */
export function contactsFirst(store: Store, acc: string): boolean {
    return privacyChoices(store).on(acc, CONTACTS_FIRST);
}

/**
 * The newest outgoing row decides: bounced as a stranger (`failed` with the
 * server's `policy-violation`), or through. Rows still pending say nothing
 * either way. `ChatModel::recomputeBounced`.
 */
export function strangerBounced(messages: readonly Message[]): boolean {
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (!m.is_outgoing) continue;
        const status = m.server_status ?? '';
        if (status === 'failed') return m.fail_reason === 'policy-violation';
        if (status === 'sent' || status === 'delivered' || status === 'acked') return false;
    }
    return false;
}

/**
 * What stands where the composer would. Rooms and anyone who granted us
 * their presence (`to`, `both`) get the composer; so does everyone else when
 * the setting is off -- unless the server has just bounced a message, which
 * asks even then, since it has said so. The chat with our own bare JID is
 * never a stranger's, though no roster item grants it: the server delivers
 * it to our own resources and archive. Nor is a contact behind a gateway
 * (`gateway`: Telegram, Matrix...): the gateway delivers to its network,
 * and it adds its contacts with no subscription the server would let it
 * set (issue #177); only a bounce asks there. `acc` is the account in
 * front, for a row that carries none of its own.
 */
export function presenceGate(chat: ChatEntry, messages: readonly Message[], askFirst: boolean, acc = '', gateway = false): GateState {
    if (chat.groupchat) return 'open';
    if (isSelfChat({ ...chat, jid: bareJid(chat.jid) }, bareJid(chatAcc(chat, acc)))) return 'open';
    // Our own server writes to us itself and takes no contact request.
    if (isOwnServer(bareJid(chatAcc(chat, acc)), chat.jid)) return 'open';
    const grant = chat.subscription ?? '';
    if (grant === 'to' || grant === 'both') return 'open';
    const bounced = strangerBounced(messages);
    if ((!askFirst || gateway) && !bounced) return 'open';
    if (chat.ask === 'subscribe') return 'waiting';
    return bounced ? 'bounced' : 'ask';
}

/** The gate's line, in `ChatPage.qml`'s words. */
export function gateText(state: GateState, name: string): string {
    switch (state) {
        case 'waiting':
            return t('You can write once {name} accepts your contact request.', { name });
        case 'bounced':
            return t('Not delivered: {name} has not accepted you as a contact yet.', {
                name,
            });
        case 'ask':
            return t('{name} is not a contact yet. Send a request first.', { name });
        default:
            return '';
    }
}
