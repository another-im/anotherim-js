import type { Store } from './store.js';
import { t, tn } from '../i18n/index.js';
import { Observable } from './observable.js';
import { ACTIVE_MS } from './idle.js';
import { isNotice } from '../protocol/model.js';
import { accChatKey } from './per-account.js';
import { privacyChoices, type PrivacyKey } from './privacy-choices.js';

/**
 * Typing notifications, XEP-0085 chat states: received from contacts, and
 * sent while typing where Settings allow.
 *
 * Tacky does the protocol both ways. In: `message <ChatState>` for a
 * contact, a private message's partner or a room occupant (`nick`), never
 * for our own echoes and carbons. Out: `message chat_state`, which goes
 * out only once the peer has shown it takes them (§5.1), carries a no-store
 * hint, and is silent while the account's `send_chat_states` is off
 * (its effective value, state/privacy-choices.ts). A message we send carries <active/> by itself.
 *
 * In: who is composing in each chat, until `LINGER_MS` after they pause
 * or go active, at once when their message comes or they leave, or after
 * `STALE_MS` of silence -- a peer whose client went away mid-word is not
 * typing for ever. Out: `composing` on the first keystroke, `paused` after `PAUSE_MS`
 * without one, `active` when the field is emptied, and `inactive` for a
 * chat left while composing or paused. Composing is not repeated while the
 * words keep coming (§5.6); the receiver's own timeout is the reader's.
 */

/** The account setting: "0" sends no chat states (state/privacy-choices.ts). */
export const SEND_CHAT_STATES = 'send_chat_states' satisfies PrivacyKey;

/** No keystroke for this long: `paused`. */
export const PAUSE_MS = 5_000;
/** A peer's `composing` with nothing after it for this long is let go. */
export const STALE_MS = 60_000;
/**
 * A peer's `paused` or `active` lets them go only after this long, and a
 * `composing` within it keeps them typing: a client that pauses after a
 * few seconds' rest, or a second device of theirs saying `active`, no
 * longer flips the header and the row between "typing" and the status
 * line. Their message, `inactive` and `gone`
 * still end it at once.
 */
export const LINGER_MS = 3_000;
/** A Telegram secret chat's `composing` again after this long while typing goes on. */
export const REPEAT_MS = 5_000;

type Sent = 'composing' | 'paused';

export class Typing extends Observable {
    #store: Store;
    /** acc \n chat -> nick ('' in a 1:1 or a PM) -> its staleness timer. */
    #in = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
    /** The chat we last told something other than active, and what. */
    #out: { acc: string; jid: string; state: Sent } | null = null;
    /** The page's open chat when that began: leaving it is leaving the chat. */
    #where = '';
    #pause: ReturnType<typeof setTimeout> | undefined;
    /** acc \n peer -> when they last said they were in the chat (active, composing, paused). */
    #focus = new Map<string, number>();
    /** How long a pause or active keeps a typer: `LINGER_MS`, shorter in the view tests. */
    linger = LINGER_MS;

    constructor(store: Store) {
        super();
        this.#store = store;
        privacyChoices(store).ensure();
        store.backend.on('message', 'ChatState', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            const nick = String(args.nick ?? '');
            // A 1:1 peer in the chat (XEP-0085 active, or writing in it) counts
            // as online for ACTIVE_MS (state/idle.ts); inactive and gone end it.
            let focusMoved = false;
            if (!nick) {
                const k = accChatKey(acc, jid);
                const state = String(args.state ?? '');
                const was = this.engaged(acc, jid);
                if (state === 'active' || state === 'composing' || state === 'paused') this.#focus.set(k, Date.now());
                else if (state === 'inactive' || state === 'gone') this.#focus.delete(k);
                focusMoved = was !== this.engaged(acc, jid) && state !== 'composing' && state !== 'paused';
            }
            if (args.state === 'composing') this.#start(acc, jid, nick);
            else if (args.state === 'paused' || args.state === 'active') this.#linger(acc, jid, nick);
            else this.#stop(acc, jid, nick);
            // Typing tells the views itself; a focus that came or went alone does here.
            if (focusMoved) this.changed();
        });
        // A message that arrives ends its sender's typing, whether or not
        // it carried a state of its own.
        store.backend.on('message', 'New', (args) => {
            const m = args.message as
                | { is_outgoing?: boolean; nick?: string; from_jid?: string; unreadable?: string; retracted?: unknown; content?: { type?: string } }
                | undefined;
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? args.chat ?? '');
            // A day's run of unreadable messages is nobody's message, nor is
            // a notice libtacky wrote (an OMEMO 0.3 session begun), nor an
            // archive's tombstone of an old one (a retracted <New>).
            if (!acc || !jid || !m || m.is_outgoing || m.unreadable === 'run' || isNotice(m) || m.retracted === true || m.retracted === 1) return;
            if (!this.#in.has(accChatKey(acc, jid))) return;
            // A 1:1 or a PM keys its typer as '', a room by nick: a room's
            // chat JID need not carry the chat list's `?join`, so both go --
            // the key that is not this chat's is never there.
            const nick = String(m.nick || (m.from_jid ?? '').split('/')[1] || '');
            this.#stop(acc, jid, '');
            if (nick) this.#stop(acc, jid, nick);
        });
        // A chat left with words half typed: say so, once.
        store.subscribe(() => {
            const out = this.#out;
            if (out && this.#open() !== this.#where) this.#send(out.acc, out.jid, 'inactive');
        });
    }

    /** Who is typing in a chat: [''] in a 1:1 or a PM, the nicks in a room. */
    who(acc: string, jid: string): string[] {
        return [...(this.#in.get(accChatKey(acc, jid))?.keys() ?? [])];
    }

    /**
     * Whether a 1:1 peer counts as online by their chat states: typing now,
     * or in the chat (active) within the last `ACTIVE_MS` -- the "typing
     * and/or focused" of state/idle.ts seenShow.
     */
    engaged(acc: string, jid: string, now = Date.now()): boolean {
        const k = accChatKey(acc, jid);
        if (this.#in.get(k)?.has('')) return true;
        const at = this.#focus.get(k);
        return at !== undefined && now - at < ACTIVE_MS;
    }

    /** The composer's words changed by typing. */
    typed(acc: string, jid: string, text: string): void {
        if (!this.#sending(acc)) return;
        clearTimeout(this.#pause);
        const here = this.#out && this.#out.acc === acc && this.#out.jid === jid ? this.#out : null;
        if (!text.trim()) {
            if (here) this.#send(acc, jid, 'active');
            return;
        }
        if (this.#out && !here) this.#send(this.#out.acc, this.#out.jid, 'inactive');
        // A Telegram secret chat's typing has no stop and lapses on the far
        // side: said again every REPEAT_MS while the words keep coming, as
        // Telegram's own clients do (libtacky sends it as setEncryptedTyping).
        if (here?.state !== 'composing' || (this.#repeats(acc, jid) && Date.now() - this.#composedAt >= REPEAT_MS)) {
            this.#where = this.#open();
            this.#send(acc, jid, 'composing');
        }
        this.#pause = setTimeout(() => this.#send(acc, jid, 'paused'), PAUSE_MS);
    }

    /**
     * A typer with no stop to come: a Telegram secret chat's peer
     * (`mtproto <Typing>`), typing for `ms` unless it is said again.
     */
    pulse(acc: string, jid: string, ms: number): void {
        this.#start(acc, jid, '');
        const chat = this.#in.get(accChatKey(acc, jid));
        clearTimeout(chat?.get(''));
        chat?.set('', setTimeout(() => this.#stop(acc, jid, ''), ms));
    }

    /** When `composing` last went out. */
    #composedAt = 0;

    #repeats(acc: string, jid: string): boolean {
        return this.#store.state.chats.some((c) => c.kind === 'mtproto' && c.jid === jid && (!c.acc || c.acc === acc));
    }

    /**
     * The device locks or the page goes out of sight with words half
     * typed: `paused` now, while the page can still say it. The pause
     * timer would fire in a page frozen, reloaded or with its tier closed
     * under the lock, and the contact would see typing until their own
     * timeout (a Telegram contact through the gateway: minutes). Said once;
     * nothing more goes until the next keystroke.
     */
    away(): void {
        clearTimeout(this.#pause);
        const out = this.#out;
        if (out?.state === 'composing') this.#send(out.acc, out.jid, 'paused');
    }

    /** A message went: it carries <active/> itself, so only forget. */
    sent(acc: string, jid: string): void {
        if (this.#out?.acc !== acc || this.#out.jid !== jid) return;
        clearTimeout(this.#pause);
        this.#out = null;
    }

    #open(): string {
        const s = this.#store.state;
        return accChatKey(s.activeAccount, s.openChat);
    }

    /** The account's send_chat_states (state/privacy-choices.ts); libtacky holds them back too. */
    #sending(acc: string): boolean {
        return privacyChoices(this.#store).on(acc, SEND_CHAT_STATES);
    }

    #send(acc: string, jid: string, state: Sent | 'active' | 'inactive'): void {
        if (state !== 'paused') clearTimeout(this.#pause);
        this.#out = state === 'composing' || state === 'paused' ? { acc, jid, state } : null;
        if (state === 'composing') this.#composedAt = Date.now();
        // A courtesy: the pause timer can fire after the backend stopped
        // (quit), and a chat state then is simply not sent; a lock says
        // `paused` before it (`away`).
        try {
            this.#store.backend.notify('message', 'chat_state', { acc, chat: jid, state });
        } catch {
            // not started or stopped: nothing to tell
        }
    }

    #start(acc: string, jid: string, nick: string): void {
        const k = accChatKey(acc, jid);
        let chat = this.#in.get(k);
        if (!chat) this.#in.set(k, (chat = new Map()));
        const fresh = !chat.has(nick);
        clearTimeout(chat.get(nick));
        chat.set(nick, setTimeout(() => this.#stop(acc, jid, nick), STALE_MS));
        if (fresh) this.changed();
    }

    /** Let a typer go after `LINGER_MS`, unless they compose again first. */
    #linger(acc: string, jid: string, nick: string): void {
        const chat = this.#in.get(accChatKey(acc, jid));
        if (!chat?.has(nick)) return;
        clearTimeout(chat.get(nick));
        chat.set(nick, setTimeout(() => this.#stop(acc, jid, nick), this.linger));
    }

    #stop(acc: string, jid: string, nick: string): void {
        const k = accChatKey(acc, jid);
        const chat = this.#in.get(k);
        if (!chat?.has(nick)) return;
        clearTimeout(chat.get(nick));
        chat.delete(nick);
        if (!chat.size) this.#in.delete(k);
        this.changed();
    }
}

/** The words for who is typing: "typing" in a 1:1, names in a room; nothing after them, the dots go before. */
export function typingText(who: readonly string[], room: boolean): string {
    if (!who.length) return '';
    if (!room) return t('typing');
    if (who.length === 1) return t('{name} is typing', { name: who[0]! });
    if (who.length === 2) return t('{a} and {b} are typing', { a: who[0]!, b: who[1]! });
    return tn('{n} person is typing', '{n} people are typing', who.length);
}

export function typing(store: Store): Typing {
    return store.feature('typing', (s) => new Typing(s));
}
