import type { MessageSendArgs } from '../protocol/generated/api.js';
import type { JsonValue } from '../protocol/frames.js';
import { eventKey, replyArgs, type MsgKey } from '../protocol/message-key.js';
import type { ChatEntry, Message, QuickAction } from '../protocol/model.js';
import { drafts } from './drafts.js';
import { isMtproto } from './mtproto.js';
import { Observable } from './observable.js';
import { isSecret } from './secret-chat.js';
import type { Store } from './store.js';
import { rowIsMegolm } from '../protocol/megolm.js';

/**
 * Sending XEP-0439 Quick Responses (libtacky's `message send
 * -responses/-actions`): a message of ours can offer reply chips (each a
 * label that is also the value sent back) and action buttons (a label and
 * an id made here), and a reader's <action-selected/> on one of ours comes
 * back as `message <ActionSelected>`, kept in memory only to say who
 * pressed what under the bubble. The reading side is quick-responses.ts.
 */

/** At most this many chips and this many buttons on one message. */
export const QUICK_MAX = 8;
/** A label's length, as libtacky cuts the ones it reads. */
export const QUICK_LABEL_MAX = 64;

/**
 * Whether the pinned libtacky's `message send` takes `responses` and
 * `actions`. Read off the generated schema types: the line below
 * fails to compile should a pin lack them again.
 */
type SendTakesQuick = 'responses' extends keyof MessageSendArgs ? true : false;
export const SEND_QUICK_RESPONSES: boolean = true satisfies SendTakesQuick;

/** A label as sent: spaces folded, control characters gone, cut to the bound. */
export function cleanLabel(s: string): string {
    // eslint-disable-next-line no-control-regex
    return [...s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, QUICK_LABEL_MAX).join('');
}

/** `list` with `label` added once (case and spacing aside), within the bound; unchanged otherwise. */
export function addLabel(list: readonly string[], label: string): string[] {
    const l = cleanLabel(label);
    if (!l || list.length >= QUICK_MAX || list.some((x) => x.toLowerCase() === l.toLowerCase())) return [...list];
    return [...list, l];
}

/** The actions to send for `labels`: ids made here, short and unique within the message. */
export function actionsOf(labels: readonly string[]): QuickAction[] {
    return labels.map((label, i) => ({ id: `a${i + 1}`, label }));
}

/** The `message send` arguments of a message offering `responses` and `actions`. */
export function quickSendArgs(
    acc: string,
    chat: string,
    body: string,
    responses: readonly string[],
    actions: readonly string[],
    replyTo: MsgKey = '',
): MessageSendArgs {
    return {
        acc,
        chat,
        body,
        ...replyArgs(replyTo),
        ...(responses.length ? { responses: [...responses] } : {}),
        ...(actions.length ? { actions: actionsOf(actions) } : {}),
    } as MessageSendArgs;
}

/**
 * Whether a chat can be sent buttons: not a room (libtacky refuses them in
 * a room's chat), not a Telegram or OTR secret chat (their protocols carry
 * none) and not a Megolm chat, where only the fallback text would arrive.
 */
export function quickChat(chat: ChatEntry): boolean {
    return !chat.groupchat && !isMtproto(chat) && !isSecret(chat) && !rowIsMegolm(chat);
}

/** Who pressed what under one of our rows: action id by sender, the latest press of each. */
type Presses = Map<string, string>;

/** How many of our rows' presses are kept (the oldest forgotten first). */
const ROWS_KEPT = 200;

export class QuickReplies extends Observable {
    #store: Store;
    #presses = new Map<string, Presses>();
    /** Whether Quick replies can be sent (`SEND_QUICK_RESPONSES`); a test sets it. */
    canSend = SEND_QUICK_RESPONSES;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('message', 'ActionSelected', (args) => this.#pressed(args));
    }

    #pressed(args: Readonly<Record<string, JsonValue>>): void {
        const acc = String(args.acc ?? '');
        const chat = String(args.chat ?? args.jid ?? '');
        const row = eventKey(args, 'message_id');
        const id = String(args.id ?? '');
        const from = String(args.from ?? '');
        if (!acc || !chat || !row || !id || !from) return;
        const k = rowKey(acc, chat, row);
        const p = this.#presses.get(k) ?? new Map<string, string>();
        // Moved to the end: the newest pressed rows are the ones kept.
        this.#presses.delete(k);
        p.set(from, id);
        this.#presses.set(k, p);
        while (this.#presses.size > ROWS_KEPT) this.#presses.delete(this.#presses.keys().next().value!);
        this.changed();
    }

    /** Each sender's latest press under our row `row`, by sender. */
    presses(acc: string, chat: string, row: MsgKey): ReadonlyMap<string, string> {
        return this.#presses.get(rowKey(acc, chat, row)) ?? new Map();
    }

    /**
     * Send `body` into `chat` with its chips and buttons, as a reply to the
     * draft's reply when one is up; the draft's words and reply go, as a
     * Send from the composer takes them. Rejects as the send does.
     */
    async send(acc: string, chat: string, body: string, responses: readonly string[], actions: readonly string[]): Promise<void> {
        if (this.#store.refuseGone(acc, chat)) return;
        const d = drafts(this.#store);
        const replyTo = d.get(acc, chat).reply?.key ?? '';
        await this.#store.api.wire.message.send<number>(quickSendArgs(acc, chat, body.trim(), responses, actions, replyTo));
        d.setText(acc, chat, '');
        d.cancelReply(acc, chat);
        d.onSent?.(acc, chat);
    }
}

function rowKey(acc: string, chat: string, row: MsgKey): string {
    return `${acc}\n${chat}\n${row}`;
}

/** The store's one `QuickReplies`. */
export function quickReplies(store: Store): QuickReplies {
    return store.feature('quick-replies', (s) => new QuickReplies(s));
}

/**
 * The line under our row `m` saying who pressed its buttons: in a 1:1 chat
 * "Pavel pressed Yes" (`name`, the peer's), in a room each button's count
 * of senders, "Yes 2 · No 1"; '' when nobody pressed one it offers.
 */
export function pressedLine(
    presses: ReadonlyMap<string, string>,
    m: Pick<Message, 'actions'>,
    room: boolean,
    name: string,
    words: { one: (name: string, label: string) => string; many: (list: string) => string },
): string {
    const labels = new Map((m.actions ?? []).map((a) => [a.id, a.label || a.id]));
    const pressed = [...presses.values()].filter((id) => labels.has(id));
    if (!pressed.length) return '';
    if (!room) return words.one(name, labels.get(pressed.at(-1)!)!);
    const counts = new Map<string, number>();
    for (const id of pressed) counts.set(id, (counts.get(id) ?? 0) + 1);
    // In the order the buttons are.
    const list = [...labels.keys()].filter((id) => counts.has(id)).map((id) => `${labels.get(id)} ${counts.get(id)}`);
    return words.many(list.join(' · '));
}
