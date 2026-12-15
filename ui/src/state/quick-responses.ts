import { t } from '../i18n/index.js';
import { eventKey, keyArgs, keyOf, type MsgKey } from '../protocol/message-key.js';
import type { Message, QuickAction, QuickResponse } from '../protocol/model.js';
import { messageBody } from '../protocol/model.js';
import { QUICK_PRESSED_KEY } from './local-keys.js';
import { errorText, Observable } from './observable.js';
import { askOfflineSend } from './offline-send.js';
import type { Store } from './store.js';

/**
 * XEP-0439 Quick Responses, what tackygram turns a
 * Telegram bot's keyboards into. A message's `actions` (an inline
 * keyboard) are buttons under its bubble, on any message, old or new:
 * pressing one is `message select_action`, a body-less stanza to the bot,
 * and the bot answers with a message or by correcting the one with the
 * buttons; on an encrypted row it is the button's label sent as an
 * ordinary message (`pressAction`). A pressed encrypted row's buttons
 * give way to a chip with the choice (`QuickPressed`); a plain row's stay.
 * A message's `responses` (a reply keyboard) are canned replies drawn as
 * buttons in its bubble too, the same way: pressable only on the chat's
 * most recent received message with something in it (the XEP's rule,
 * `respondingRow`), dimmed and disabled on any older one, whose keyboard
 * a later message took away; choosing one sends its value as an ordinary
 * message, and nothing stops the reader typing something else. The labels
 * come from the wire, so nothing here needs words of its own but the
 * refusal.
 *
 * Since libtacky 1.4.0: a room's plain row draws its actions too (a bot in
 * a gateway's group; the press is a private message to that occupant,
 * never the room), never its responses; a `keyboard` (keyboard/1) lays
 * the buttons out in rows with link buttons in place (`keyboardRows`),
 * links that ask before they leave the app; and the sender's answer to a
 * press (`message <ActionAnswered>`, a bot's toast or alert) is a toast.
 */

/**
 * Press the action `id` of the row `key` in `chat` with `message
 * select_action`; true when it went, false after a toast saying why not.
 */
export async function selectAction(store: Store, acc: string, chat: string, key: MsgKey, id: string): Promise<boolean> {
    try {
        await store.api.wire.message.select_action({ acc, chat, ...keyArgs(key, 'message_id'), id });
    } catch (err) {
        store.ui.toast(t('Could not send: {why}', { why: errorText(err) }), 4000);
        return false;
    }
    // (a test's bare store has no features)
    if (typeof store.feature === 'function') quickPending(store).start(acc, chat, key, id);
    return true;
}

/** How long a press waits for its answer before its button is pressable again. */
export const PENDING_MS = 30_000;

/**
 * The plain row's action pressed and not answered yet, by account, chat and
 * row key: its button draws a spinner. The
 * answer ends it: the sender correcting the row (`message <Edited>`, a
 * gateway's notice corrected to the file its Retry fetched), a new message
 * from the chat (a bot's reply), the sender refusing the press (`message
 * <ActionRefused>`, told as a toast with its words), or PENDING_MS with
 * none. The buttons stay pressable meanwhile (a bot's Refresh pressed
 * again). Nothing here knows what an action does: any sender's any action.
 */
export class QuickPending extends Observable {
    #pending = new Map<string, { id: string; timer: ReturnType<typeof setTimeout> }>();
    readonly #waitMs: number;

    constructor(store: (Pick<Store, 'backend' | 'ui'> & Partial<Pick<Store, 'state'>>) | null, waitMs = PENDING_MS) {
        super();
        this.#waitMs = waitMs;
        if (!store?.backend) return;
        store.backend.on('message', 'ActionRefused', (a) => {
            const acc = String(a.acc ?? '');
            const chat = String(a.chat ?? '');
            const key = eventKey(a, 'message_id');
            if (!this.end(acc, chat, key)) return;
            const why = String(a.text ?? '') || String(a.condition ?? '');
            store.ui.toast(why ? t('Refused: {why}', { why }) : t('Refused'), 5000);
        });
        // The sender's words for a press of ours (keyboard/1's <answer/>, a
        // bot's toast or alert): told under the sender's name, so they never
        // pass for the app's own notice; the press answered. An alert stays
        // up longer; nothing here has a dialog of one button.
        store.backend.on('message', 'ActionAnswered', (a) => {
            const acc = String(a.acc ?? '');
            const chat = String(a.chat ?? '');
            this.end(acc, chat, eventKey(a, 'message_id'));
            const text = String(a.text ?? '');
            if (!text) return;
            const who = answerSender(store, acc, chat, String(a.from ?? ''));
            store.ui.toast(t('{who}: {text}', { who, text }), a.alert ? 10_000 : 4000);
        });
        store.backend.on('message', 'Edited', (a) => {
            const m = a.message as { id?: string; timestamp?: number } | undefined;
            this.end(String(a.acc ?? ''), String(a.jid ?? ''), keyOf(m) || eventKey(a));
        });
        store.backend.on('message', 'New', (a) => {
            const m = a.message as { is_outgoing?: boolean } | undefined;
            if (m && !m.is_outgoing) this.endChat(String(a.acc ?? ''), String(a.jid ?? ''));
        });
    }

    /** The action id pressed under row `key` of `chat` and not answered yet, '' for none. */
    pending(acc: string, chat: string, key: MsgKey): string {
        return this.#pending.get(pressedKey(acc, chat, key))?.id ?? '';
    }

    /** `id` pressed under row `key` of `chat`: pending until answered or PENDING_MS. */
    start(acc: string, chat: string, key: MsgKey, id: string): void {
        const k = pressedKey(acc, chat, key);
        const old = this.#pending.get(k);
        if (old) clearTimeout(old.timer);
        const timer = setTimeout(() => this.end(acc, chat, key), this.#waitMs);
        this.#pending.set(k, { id, timer });
        this.changed();
    }

    /** Row `key`'s press answered; true when one was pending. */
    end(acc: string, chat: string, key: MsgKey): boolean {
        const k = pressedKey(acc, chat, key);
        const p = this.#pending.get(k);
        if (!p) return false;
        clearTimeout(p.timer);
        this.#pending.delete(k);
        this.changed();
        return true;
    }

    /** Every press pending in `chat` answered (a new message from it). */
    endChat(acc: string, chat: string): void {
        const prefix = pressedKey(acc, chat, '');
        let any = false;
        for (const [k, p] of this.#pending) {
            if (!k.startsWith(prefix)) continue;
            clearTimeout(p.timer);
            this.#pending.delete(k);
            any = true;
        }
        if (any) this.changed();
    }
}

/**
 * Who answered a press (`message <ActionAnswered>` `from`): a room
 * occupant's nick, else the contact's name in the chat list, else its
 * address without the domain.
 */
export function answerSender(store: Partial<Pick<Store, 'state'>>, acc: string, chat: string, from: string): string {
    if (chat.endsWith('?join')) {
        const slash = from.indexOf('/');
        if (slash >= 0 && slash < from.length - 1) return from.slice(slash + 1);
    }
    const bare = (from || chat).split('/')[0]!;
    const row = store.state?.chats?.find((c) => c.acc === acc && c.jid === bare);
    return row?.name || bare.split('@')[0] || bare;
}

/** The store's one `QuickPending`. */
export function quickPending(store: Store): QuickPending {
    return store.feature('quick-pending', (s) => new QuickPending(s));
}

/** How many pressed rows are remembered (the oldest forgotten first). */
const PRESSED_KEPT = 500;

/**
 * The action we pressed under each received row, by account, chat and row
 * key, kept in this device's localStorage (QUICK_PRESSED_KEY, dropped with
 * the account and on Start over) so the chip survives a restart; in memory
 * alone where there is no storage. A row draws the chip only while its
 * current actions still offer the id (`chosenAction`), so a correction
 * that takes the buttons away, or brings new ones, is not hidden by it.
 */
export class QuickPressed extends Observable {
    #pressed = new Map<string, string>();
    #storage: Pick<Storage, 'getItem' | 'setItem'> | null;

    constructor(storage: Pick<Storage, 'getItem' | 'setItem'> | null = localStorageOrNull()) {
        super();
        this.#storage = storage;
        try {
            const raw = JSON.parse(storage?.getItem(QUICK_PRESSED_KEY) ?? '[]') as unknown;
            if (Array.isArray(raw)) {
                for (const e of raw) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') this.#pressed.set(e[0], e[1]);
            }
        } catch {
            // Unreadable: start with none.
        }
    }

    /** The action id pressed under row `key` of `chat`, '' for none. */
    chosen(acc: string, chat: string, key: MsgKey): string {
        return this.#pressed.get(pressedKey(acc, chat, key)) ?? '';
    }

    /** Remember `id` as pressed under row `key` of `chat`. */
    note(acc: string, chat: string, key: MsgKey, id: string): void {
        const k = pressedKey(acc, chat, key);
        this.#pressed.delete(k);
        this.#pressed.set(k, id);
        while (this.#pressed.size > PRESSED_KEPT) this.#pressed.delete(this.#pressed.keys().next().value!);
        try {
            this.#storage?.setItem(QUICK_PRESSED_KEY, JSON.stringify([...this.#pressed]));
        } catch {
            // Full or blocked: kept in memory for this run.
        }
        this.changed();
    }
}

function pressedKey(acc: string, chat: string, key: MsgKey): string {
    return `${acc}\u001f${chat}\u001f${key}`;
}

function localStorageOrNull(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** The store's one `QuickPressed`. */
export function quickPressed(store: Store): QuickPressed {
    return store.feature('quick-pressed', () => new QuickPressed());
}

/**
 * The action `chosen` names among the current actions of row `m`, null when
 * it offers it no more, and null on a plain row, whose buttons stay
 * pressable (a bot's Refresh or Next is pressed again and again).
 */
export function chosenAction(m: Pick<Message, 'encryption'>, actions: readonly QuickAction[], chosen: string): QuickAction | null {
    if (!m.encryption) return null;
    return (chosen && actions.find((a) => a.id === chosen)) || null;
}

/**
 * The row whose responses are live in a chat whose loaded rows are
 * `messages` (oldest first): the newest message from the other side that
 * has words, buttons or replies in it, whoever sent it (a bot or a person),
 * when it offers responses; null when it offers none (a later message
 * without the keyboard took it away), once we answered it (a message of
 * ours with something in it came after), in a room, and while the loaded
 * rows are not the chat's newest (`atTail` false: the newest is not here
 * to say). Every other row's responses are drawn disabled.
 */
export function respondingRow(messages: readonly Message[], room = false, atTail = true): Message | null {
    if (room || !atTail) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (m.retracted) continue;
        if (m.is_outgoing) {
            if (messageBody(m) || m.content?.type === 'media') return null;
            continue;
        }
        if (!m.responses?.length && !m.actions?.length && !messageBody(m)) continue;
        return m.responses?.length ? m : null;
    }
    return null;
}

/**
 * The responses a received row draws as buttons in its bubble, live or
 * not (`respondingRow` says which): none on our own or a retracted one,
 * and none in a room, where any occupant could draw them.
 */
export function rowResponses(m: Message, room = false): QuickResponse[] {
    if (room || m.is_outgoing || m.retracted) return [];
    return m.responses ?? [];
}

/**
 * The actions a row draws as buttons: none on our own or a retracted one.
 * An encrypted row's are drawn too in a 1:1 chat: their press is an
 * ordinary message (`pressAction`). In a room (`room`, libtacky 1.4.0) a
 * plain row's alone (a bot in a gateway's group): its press is a private
 * message to the occupant who offered it (libtacky's select_action), so it
 * reaches nobody else; an encrypted room row's would be its label posted
 * to every member, and is not drawn.
 */
export function rowActions(m: Message, room = false): QuickAction[] {
    if (m.is_outgoing || m.retracted) return [];
    if (room && m.encryption) return [];
    return m.actions ?? [];
}

/** One button of a keyboard row as drawn: an action of the row, or a link. */
export type KeyButton = { kind: 'action'; action: QuickAction } | { kind: 'link'; url: string; label: string };

/** A link button's url as drawn: http or https with a host and no userinfo, else ''. */
export function linkButtonUrl(url: string | undefined): string {
    if (!url || url.length > 2048 || /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u.test(url)) return '';
    try {
        const u = new URL(url);
        if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.host || u.username || u.password) return '';
        return url;
    } catch {
        return '';
    }
}

/**
 * The rows a row's buttons are drawn in, from its `keyboard` (keyboard/1):
 * each row its buttons in order, an action named by id among `actions`
 * (`rowActions`'s, so none in a place they are not drawn), a link button
 * whose url passes `linkButtonUrl`; the actions the keyboard names
 * nowhere a last row. Null when the row gives no keyboard: the actions
 * are then one wrapping strip, as before.
 */
export function keyboardRows(m: Pick<Message, 'keyboard' | 'is_outgoing' | 'retracted'>, actions: readonly QuickAction[]): KeyButton[][] | null {
    if (!m.keyboard?.length || m.is_outgoing || m.retracted) return null;
    const byId = new Map(actions.map((a) => [a.id, a] as const));
    const used = new Set<string>();
    const rows: KeyButton[][] = [];
    for (const row of m.keyboard) {
        const out: KeyButton[] = [];
        for (const b of row.buttons ?? []) {
            if (b.action) {
                const a = byId.get(b.action);
                if (!a || used.has(a.id)) continue;
                used.add(a.id);
                out.push({ kind: 'action', action: a });
            } else {
                const url = linkButtonUrl(b.url);
                if (url) out.push({ kind: 'link', url, label: b.label || url });
            }
        }
        if (out.length) rows.push(out);
    }
    const rest = actions.filter((a) => !used.has(a.id)).map((action): KeyButton => ({ kind: 'action', action }));
    if (rest.length) rows.push(rest);
    return rows;
}

/** What pressing `id` of an encrypted row `m` sends: the action's label, else its id. */
export function actionText(m: Pick<Message, 'actions'>, id: string): string {
    const a = m.actions?.find((x) => x.id === id);
    return (a?.label || id).trim();
}

/**
 * Press the action `id` of the row `key` (`m`, when loaded) in `chat`. A
 * plain row's press is `select_action`; an encrypted row's is its label
 * sent as an ordinary message, a XEP-0461 reply to the row, as libtacky's
 * select_action asks (its body-less stanza would name the action in the
 * clear): it goes encrypted like any message, and the reply's quote is a
 * XEP-0428 fallback, so a reader that strips it reads the label alone. It
 * takes the response buttons' way (`askOfflineSend`, then `Store.send` in the
 * open chat), so the chat's encryption applies as to a typed message. An
 * encrypted press that went is remembered (`QuickPressed`); a plain row's
 * is not, its buttons stay pressable.
 */
export async function pressAction(store: Store, acc: string, chat: string, key: MsgKey, m: Message | undefined, id: string): Promise<void> {
    // A button its message marks as a web app of the sender's opens that app (state/webapps.ts) instead.
    const action = m?.actions?.find((a) => a.id === id);
    if (await opensApp(store, acc, chat, action, !!m?.encryption)) return;
    if (!m?.encryption) {
        // A plain row keeps its buttons: a bot (a Telegram keyboard behind
        // tackygram) reuses them, Refresh or Next, and answers by itself.
        await selectAction(store, acc, chat, key, id);
        return;
    }
    const text = actionText(m, id);
    if (!text || !(await askOfflineSend(store, acc))) return;
    const { activeAccount, openChat } = store.state;
    if (activeAccount === acc && openChat === chat) {
        store.send(text, key);
    } else {
        try {
            await store.api.messageSend(acc, chat, text, { replyTo: key });
        } catch (err) {
            store.ui.toast(t('Could not send: {why}', { why: errorText(err) }), 4000);
            return;
        }
    }
    quickPressed(store).note(acc, chat, key, id);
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
 * What a response's button shows besides its label: the value it sends
 * (XEP-0439 sends the value, the label is only shown), when the two say
 * different things, so a button never sends words the reader did not see.
 * Empty when they match but for
 * case and spacing.
 */
export function shownValue(r: QuickResponse): string {
    const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
    return norm(r.label || r.value) === norm(r.value) ? '' : r.value;
}

/**
 * A button or reply its message marks as a gateway contact's web app
 * (`app` with an `app_ref`, a plain row's: libtacky refuses a ref an
 * encrypted message offered): opened, and true. False for any other,
 * whose press stays the ordinary one.
 */
export async function opensApp(store: Store, acc: string, chat: string, b: { app?: boolean; app_ref?: string } | undefined, encrypted: boolean): Promise<boolean> {
    // A room's buttons open no app (libtacky asks only a 1:1 bot).
    if (!b?.app || !b.app_ref || encrypted || chat.endsWith('?join')) return false;
    const row = store.state.chats.find((c) => c.acc === acc && c.jid === chat);
    const { webapps } = await import('./webapps.js');
    await webapps(store).open({ acc, chat, title: row?.name || chat, ref: b.app_ref });
    return true;
}

/** Whether a button or reply opens a web app (its mark is drawn). */
export function marksApp(b: { app?: boolean; app_ref?: string }, encrypted: boolean): boolean {
    return !!b.app && !!b.app_ref && !encrypted;
}
