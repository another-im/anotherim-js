import { t } from '../i18n/index.js';
import { keyArgs, type MsgKey } from '../protocol/message-key.js';
import type { Message, QuickAction, QuickResponse } from '../protocol/model.js';
import { messageBody } from '../protocol/model.js';
import { errorText } from './observable.js';
import type { Store } from './store.js';

/**
 * XEP-0439 Quick Responses (libtacky 1.1.7), what tackygram 0.3.8 turns a
 * Telegram bot's keyboards into. A message's `actions` (an inline
 * keyboard) are buttons under its bubble, on any message, old or new:
 * pressing one is `message select_action`, a body-less stanza to the bot,
 * and the bot answers with a message or by correcting the one with the
 * buttons. A message's `responses` (a reply keyboard) are canned replies
 * offered as chips over the composer, only for the chat's most recent
 * received message with something in it (the XEP's rule); choosing one
 * sends its value as an ordinary message, and nothing stops the reader
 * typing something else. The labels come from the wire, so nothing here
 * needs words of its own but the refusal.
 */

/** Press the action `id` of the row `key` in `chat`. */
export async function selectAction(store: Store, acc: string, chat: string, key: MsgKey, id: string): Promise<void> {
    try {
        await store.api.wire.message.select_action({ acc, chat, ...keyArgs(key, 'message_id'), id });
    } catch (err) {
        store.ui.toast(t('Could not send: {why}', { why: errorText(err) }), 4000);
    }
}

/**
 * The responses to offer over the composer of a chat whose loaded rows are
 * `messages` (oldest first): those of the newest message from the other
 * side that has words, buttons or replies in it, whoever sent it (a bot or
 * a person), none when that message offers none (a later message without
 * the keyboard took it away), none once we answered it (a message of ours
 * with something in it came after), and none for a room.
 */
export function offeredResponses(messages: readonly Message[], room = false): QuickResponse[] {
    if (room) return [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (m.retracted) continue;
        if (m.is_outgoing) {
            if (messageBody(m) || m.content?.type === 'media') return [];
            continue;
        }
        if (!m.responses?.length && !m.actions?.length && !messageBody(m)) continue;
        return m.responses ?? [];
    }
    return [];
}

/**
 * The actions a row draws as buttons: none on our own or a retracted one,
 * none in a room (`room`), where libtacky refuses the press and any
 * occupant could draw buttons under their words, and none on one that
 * came encrypted, whose press libtacky refuses since it would name the
 * action in the clear (the audit of 2026-10-27 final, #12).
 */
export function rowActions(m: Message, room = false): QuickAction[] {
    if (room || m.is_outgoing || m.retracted || m.encryption) return [];
    return m.actions ?? [];
}

/**
 * What our own row offered (state/quick-replies.ts sends them): its
 * buttons and its reply chips, drawn under our bubble as a received one's
 * are but not to be pressed by us; none on a retracted one.
 */
export function ownOffer(m: Message): { actions: QuickAction[]; responses: QuickResponse[] } {
    if (!m.is_outgoing || m.retracted) return { actions: [], responses: [] };
    return { actions: m.actions ?? [], responses: m.responses ?? [] };
}

/**
 * What a response's chip shows besides its label: the value it sends
 * (XEP-0439 sends the value, the label is only shown), when the two say
 * different things, so a chip never sends words the reader did not see
 * (the audit of 2026-10-27 final, #13). Empty when they match but for
 * case and spacing.
 */
export function shownValue(r: QuickResponse): string {
    const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
    return norm(r.label || r.value) === norm(r.value) ? '' : r.value;
}
