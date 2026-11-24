import { t } from '../i18n/index.js';
import { keyArgs, type MsgKey } from '../protocol/message-key.js';
import type { Message, QuickAction, QuickResponse } from '../protocol/model.js';
import { messageBody } from '../protocol/model.js';
import { errorText } from './observable.js';
import { askOfflineSend } from './offline-send.js';
import type { Store } from './store.js';

/**
 * XEP-0439 Quick Responses (libtacky 1.1.7), what tackygram 0.3.8 turns a
 * Telegram bot's keyboards into. A message's `actions` (an inline
 * keyboard) are buttons under its bubble, on any message, old or new:
 * pressing one is `message select_action`, a body-less stanza to the bot,
 * and the bot answers with a message or by correcting the one with the
 * buttons; on an encrypted row it is the button's label sent as an
 * ordinary message (`pressAction`). A message's `responses` (a reply keyboard) are canned replies
 * offered as chips over the composer, only for the chat's most recent
 * received message with something in it (the XEP's rule); choosing one
 * sends its value as an ordinary message, and nothing stops the reader
 * typing something else. The labels come from the wire, so nothing here
 * needs words of its own but the refusal.
 */

/** Press the action `id` of the row `key` in `chat` with `message select_action`. */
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
 * and none in a room (`room`), where libtacky refuses the press and any
 * occupant could draw buttons under their words. An encrypted row's are
 * drawn too: their press is an ordinary message (`pressAction`).
 */
export function rowActions(m: Message, room = false): QuickAction[] {
    if (room || m.is_outgoing || m.retracted) return [];
    return m.actions ?? [];
}

/** What pressing `id` of an encrypted row `m` sends: the action's label, else its id. */
export function actionText(m: Pick<Message, 'actions'>, id: string): string {
    const a = m.actions?.find((x) => x.id === id);
    return (a?.label || id).trim();
}

/**
 * Press the action `id` of the row `key` (`m`, when loaded) in `chat`. A
 * plain row's press is `select_action`; an encrypted row's is its label
 * sent as an ordinary message, as libtacky's select_action asks (its
 * body-less stanza would name the action in the clear), so it goes
 * encrypted like any message and stays in the history as our answer. It
 * takes the reply chips' way (`askOfflineSend`, then `Store.send` in the
 * open chat), so the chat's encryption applies as to a typed message.
 */
export async function pressAction(store: Store, acc: string, chat: string, key: MsgKey, m: Message | undefined, id: string): Promise<void> {
    if (!m?.encryption) return selectAction(store, acc, chat, key, id);
    const text = actionText(m, id);
    if (!text || !(await askOfflineSend(store, acc))) return;
    const { activeAccount, openChat } = store.state;
    if (activeAccount === acc && openChat === chat) {
        store.send(text);
        return;
    }
    try {
        await store.api.messageSend(acc, chat, text);
    } catch (err) {
        store.ui.toast(t('Could not send: {why}', { why: errorText(err) }), 4000);
    }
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
