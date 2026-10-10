import type { Store } from './store.js';
import { Observable } from './observable.js';
import { DETAILS_PANE } from './preferences.js';
import { isPmJid, pmNick, pmRoom } from './muc-pm.js';

/*
 * The page about the open conversation -- the contact's for a 1:1 chat, the
 * room's for a group chat -- and where it is drawn. As a sheet over the
 * panes by default, the way `ContactDetailsPage.qml` is pushed in the Qt
 * client; or, with Preferences' `details_pane` at `sidebar`, as a column
 * beside the chat that stays up while the chat is read and written in, as
 * Telegram for macOS keeps its info panel.
 *
 * The column has no conversation of its own: it always shows the open chat
 * on the active account, so opening another chat with it up shows that
 * one's page, and with no chat open the shell draws nothing. What is kept
 * here is only whether it is up. At phone width there is no room beside the
 * chat, and the sheet is opened whatever the preference says.
 *
 * The header's name and the chat-header menu's "Details…" both come here
 * rather than to `store.ui.open`, so the preference is asked in one place.
 */
export class Details extends Observable {
    #store: Store;
    #shown = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        // Switched back to the sheet while the column is up: it goes, rather
        // than staying as the one column the preference no longer allows.
        store.settings.subscribe((key, value) => {
            if (key === DETAILS_PANE && value !== 'sidebar' && this.#shown) this.close();
        });
    }

    /** Whether the side column is up. It shows `store.state.openChat` on `store.state.activeAccount`. */
    get shown(): boolean {
        return this.#shown;
    }

    /** The page about `jid`: the column when the preference and the window allow it, else the sheet. */
    open(acc: string, jid: string, groupchat: boolean): void {
        // A room's private message is about one occupant, whose card is a
        // sheet wherever the preference puts the rest (`muc-occupant.ts`).
        if (isPmJid(jid)) {
            const row = this.#store.state.chats.find((c) => c.jid === jid) ?? { jid };
            this.#store.ui.open('muc-occupant', { acc, jid: pmRoom(row), nick: pmNick(row) });
            return;
        }
        if (this.#sidebar()) {
            if (this.#shown) return;
            this.#shown = true;
            this.changed();
            return;
        }
        this.#store.ui.open(groupchat ? 'muc-details' : 'contact-details', { acc, jid });
    }

    close(): void {
        if (!this.#shown) return;
        this.#shown = false;
        this.changed();
    }

    /** The header's tap with the column up puts it away; otherwise as `open`. */
    toggle(acc: string, jid: string, groupchat: boolean): void {
        if (this.#shown && !isPmJid(jid)) this.close();
        else this.open(acc, jid, groupchat);
    }

    /** The preference says column, and the window is wider than a phone (the shell's own 720px). */
    #sidebar(): boolean {
        if (this.#store.settings.get(DETAILS_PANE, 'modal') !== 'sidebar') return false;
        const mm = typeof window === 'undefined' ? undefined : window.matchMedia;
        return !(typeof mm === 'function' && mm.call(window, '(max-width: 720px)').matches);
    }
}

export function details(store: Store): Details {
    return store.feature('details', (s) => new Details(s));
}
