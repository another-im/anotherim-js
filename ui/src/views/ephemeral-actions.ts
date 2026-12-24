import { html, nothing } from 'lit';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { ephemeral, ephemeralLabel, timerJid } from '../state/ephemeral.js';
import { mailChats } from '../state/chatmail.js';
import { isMtproto, ttlShort } from '../state/mtproto.js';
import { isPm } from '../state/muc-pm.js';
import { isSecret } from '../state/secret-chat.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { icon } from './icon.js';
import { below, contribute } from './menus.js';

/*
 * Disappearing messages (XEP-0466, state/ephemeral.ts) from the chat's menu:
 * "Disappearing messages: Off" opens the timers, the one in force ticked;
 * the header carries a small timer mark beside the name while one runs, a
 * click on it opening the same menu. A 1:1 chat with a contact, and a
 * room we moderate: libtacky takes a room's timer only from the room or a
 * moderator, so a moderator gets the
 * timers, Off among them, and anyone else the plain mark. A PM shows the
 * mark only, and a Telegram secret chat has its own self-destruct timer
 * (e2e-bar.ts). An OTR secret chat has none: its id would be the contact's
 * bare JID, so a timer picked there would land on the ordinary chat.
 */

/** Whether the chat takes a timer from us whatever our role: a 1:1 chat with a contact. */
export function ephemeralChat(chat: ChatEntry): boolean {
    return !chat.groupchat && !isPm(chat) && !isMtproto(chat) && !isSecret(chat);
}

/** Whether we may set this chat's timer now: a contact's, or a room's we moderate. */
export function ephemeralSettable(store: Store, acc: string, chat: ChatEntry): boolean {
    if (ephemeralChat(chat)) return true;
    return !!chat.groupchat && ephemeral(store).moderates(acc, timerJid(chat));
}

function entry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    // libtacky refuses a timer for a Delta Chat chat; one the other side runs shows on its messages.
    if (mailChats(store).carries(acc, chat.jid)) return false;
    // A menu only reads what is there (the header asked when it drew).
    const ctl = ephemeral(store);
    if (!ctl.supported(acc) || !ephemeralSettable(store, acc, chat)) return false;
    const jid = timerJid(chat);
    return {
        label: t('Disappearing messages: {time}', { time: ephemeralLabel(ctl.timer(acc, jid)) }),
        icon: 'timer',
        run: () => ctl.menu(acc, jid, { x: innerWidth - 260, y: 64 }),
    };
}

contribute('chat-header', 130, ({ acc, chat }, store) => [entry(acc, chat, store)]);

/**
 * The header's mark while the chat's timer runs: the timer glyph and its
 * length ("1d"), a button to the timers where we may set them, a plain mark
 * in a room we do not moderate and in a PM. Nothing while it is off.
 */
export function ephemeralMark(store: Store | null | undefined, acc: string, chat: ChatEntry) {
    if (!store || isSecret(chat)) return nothing;
    const ctl = ephemeral(store);
    const jid = timerJid(chat);
    if (!isMtproto(chat)) ctl.ensure(acc, jid);
    const seconds = ctl.timer(acc, jid);
    if (!seconds) return nothing;
    const title = t('Disappearing messages: {time}', { time: ephemeralLabel(seconds) });
    if (isMtproto(chat) || !ephemeralSettable(store, acc, chat)) {
        return html`<span class="ephemeral-mark" role="img" title=${title} aria-label=${title}>${icon('timer', 13)}${ttlShort(seconds)}</span>`;
    }
    const open = (e: Event) => {
        e.stopPropagation();
        e.preventDefault();
        ctl.menu(acc, jid, below(e.currentTarget as Element));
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
