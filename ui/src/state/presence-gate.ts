import type { ChatEntry, Message } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { edition } from '../edition.js';

/**
 * Presence first, messages after (another-im-qt docs/discovery.md): where the
 * server bounces a message to anyone who has not granted us their presence
 * -- mod_block_strangers -- a 1:1 chat with such a person has no composer,
 * only the request to send or the wait for its answer. `ChatPage.qml`'s
 * `presenceGate`, and `ChatModel::strangerBounced` for the bounce.
 *
 * The Estonian edition's, and drawn only there (`views/eesti/presence-gate.ts`
 * registers it); the plain client keeps its composer whatever the roster says.
 */

/** `open`: the composer. The others are the three lines the gate can say. */
export type GateState = 'open' | 'ask' | 'waiting' | 'bounced';

/** The setting, as `AppSettings::contactsFirst` keys it. */
export const CONTACTS_FIRST = 'contacts_first';

/**
 * Whether the chat page asks first. On by default in the Estonian edition,
 * off in the plain one, and a stored value overrides either: "" was never
 * written, "0" is off, anything else on (`AppSettings::applyValue`).
 */
export function contactsFirst(store: Store): boolean {
    const v = store.settings.get(CONTACTS_FIRST, '');
    return v === '' ? edition.eesti : v !== '0';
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
 * asks even then, since it has said so.
 */
export function presenceGate(chat: ChatEntry, messages: readonly Message[], askFirst: boolean): GateState {
    if (chat.groupchat) return 'open';
    const grant = chat.subscription ?? '';
    if (grant === 'to' || grant === 'both') return 'open';
    const bounced = strangerBounced(messages);
    if (!askFirst && !bounced) return 'open';
    if (chat.ask === 'subscribe') return 'waiting';
    return bounced ? 'bounced' : 'ask';
}

/** The gate's line, in `ChatPage.qml`'s words. */
export function gateText(state: GateState, name: string): string {
    switch (state) {
        case 'waiting':
            return t('Waiting for {name} to accept your contact request. Messages can be sent once they do.', { name });
        case 'bounced':
            return t('The server did not deliver your message: {name} has not accepted you as a contact yet. Ask first.', {
                name,
            });
        case 'ask':
            return t('{name} is not a contact yet. Ask first; messages to strangers are not delivered here.', { name });
        default:
            return '';
    }
}
