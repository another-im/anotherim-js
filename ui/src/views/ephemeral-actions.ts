import { html, nothing } from 'lit';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { ephemeral, ephemeralLabel } from '../state/ephemeral.js';
import { isMtproto, ttlShort } from '../state/mtproto.js';
import { isPm } from '../state/muc-pm.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';

/*
 * Disappearing messages (XEP-0466, state/ephemeral.ts) from the chat's menu:
 * "Disappearing messages: Off" opens the timers, the one in force ticked;
 * the header carries a small timer mark beside the name while one runs, a
 * click on it opening the same menu. A 1:1 chat with a contact only: a
 * room's timer is the room's to set, and a Telegram secret chat has its own
 * self-destruct timer (e2e-bar.ts).
 */

/** Whether the chat takes a timer from us. */
export function ephemeralChat(chat: ChatEntry): boolean {
    return !chat.groupchat && !isPm(chat) && !isMtproto(chat);
}

function entry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    if (!ephemeralChat(chat)) return false;
    // A menu only reads what is there (the header asked when it drew).
    const ctl = ephemeral(store);
    if (!ctl.supported(acc)) return false;
    return {
        label: t('Disappearing messages: {time}', { time: ephemeralLabel(ctl.timer(acc, chat.jid)) }),
        icon: 'timer',
        run: () => ctl.menu(acc, chat.jid, { x: innerWidth - 260, y: 64 }),
    };
}

contribute('chat-header', 130, ({ acc, chat }, store) => [entry(acc, chat, store)]);

/**
 * The header's mark while the chat's timer runs: the timer glyph and its
 * length ("1d"), a button to the timers where we may set them, a plain mark
 * in a room. Nothing while it is off.
 */
export function ephemeralMark(store: Store | null | undefined, acc: string, chat: ChatEntry) {
    if (!store) return nothing;
    const ctl = ephemeral(store);
    if (!isMtproto(chat)) ctl.ensure(acc, chat.jid);
    const seconds = ctl.timer(acc, chat.jid);
    if (!seconds) return nothing;
    const title = t('Disappearing messages: {time}', { time: ephemeralLabel(seconds) });
    if (!ephemeralChat(chat)) {
        return html`<span class="ephemeral-mark" role="img" title=${title} aria-label=${title}>${icon('timer', 13)}${ttlShort(seconds)}</span>`;
    }
    const open = (e: Event) => {
        e.stopPropagation();
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        ctl.menu(acc, chat.jid, { x: r.left, y: r.bottom + 4 });
    };
    return html`<span
        class="ephemeral-mark"
        role="button"
        tabindex="0"
        title=${title}
        aria-label=${title}
        @click=${open}
        @keydown=${(e: KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && open(e)}
        >${icon('timer', 13)}${ttlShort(seconds)}</span
    >`;
}
