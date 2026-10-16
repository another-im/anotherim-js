import type { Store } from './store.js';
import { Observable } from './observable.js';
import { DETAILS_PANE } from './preferences.js';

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
 *
 * A room's people are the column's other page (the user, 2026-10-13: "people
 * button that opens sidebar with MUC participants"): the header's People
 * button puts them beside the chat whatever the preference, since they are
 * a list to keep an eye on rather than a page to read once, and as a sheet
 * only at phone width. The column shows one page at a time.
 */
/** Which page the column shows: the open chat's details, or a room's people. */
export type DetailsPanel = 'info' | 'people';

/**
 * The narrowest the chat is let get beside the column. Narrower, the column
 * steps out of the way until the window is wide again, rather than leaving a
 * sliver of chat between the list and the column (the user, 2026-10-16:
 * "Then I open people in group chat and resize window it is overlaying the
 * chat. At some point only contacts and people stays").
 */
export const MIN_CHAT_BESIDE_COLUMN = 380;

export class Details extends Observable {
    #store: Store;
    #shown = false;
    #panel: DetailsPanel = 'info';
    /** Whether the window has room for the column beside the chat (the shell measures it, `setRoom`). */
    #room = true;

    constructor(store: Store) {
        super();
        this.#store = store;
        // Switched back to the sheet while the column is up: it goes, rather
        // than staying as the one column the preference no longer allows.
        store.settings.subscribe((key, value) => {
            if (key === DETAILS_PANE && value !== 'sidebar' && this.#shown && this.#panel === 'info') this.close();
        });
    }

    /** Whether the side column is up. It shows `store.state.openChat` on `store.state.activeAccount`. */
    get shown(): boolean {
        return this.#shown;
    }

    /**
     * Whether the column is on screen: up, and room for it beside the chat.
     * Up but without room it is kept, out of sight, and comes back with the
     * room; meanwhile what opens a page opens it as the sheet.
     */
    get visible(): boolean {
        return this.#shown && this.#room;
    }

    /** The shell's measure of whether the column fits beside the chat (MIN_CHAT_BESIDE_COLUMN). */
    setRoom(room: boolean): void {
        if (room === this.#room) return;
        this.#room = room;
        this.changed();
    }

    /** The column's page while it is up. */
    get panel(): DetailsPanel {
        return this.#panel;
    }

    /** The page about `jid`: the column when the preference and the window allow it, else the sheet. */
    open(acc: string, jid: string, groupchat: boolean): void {
        if (this.#sidebar()) {
            this.#show('info');
            return;
        }
        // One page for every person, a room's member in a private message
        // too (contact-info.ts); a room has its own.
        this.#store.ui.open(groupchat ? 'muc-details' : 'contact-info', { acc, jid });
    }

    close(): void {
        if (!this.#shown) return;
        this.#shown = false;
        this.changed();
    }

    /** The header's tap with the details on screen puts them away; otherwise as `open`. */
    toggle(acc: string, jid: string, groupchat: boolean): void {
        if (this.visible && this.#panel === 'info') this.close();
        else this.open(acc, jid, groupchat);
    }

    /** The People button: the room's people in the column, put away by a second tap; a sheet on a phone. */
    togglePeople(acc: string, jid: string): void {
        if (this.visible && this.#panel === 'people') {
            this.close();
            return;
        }
        if (this.#wide()) this.#show('people');
        else this.#store.ui.open('muc-people', { acc, jid });
    }

    #show(panel: DetailsPanel): void {
        if (this.#shown && this.#panel === panel) return;
        this.#shown = true;
        this.#panel = panel;
        this.changed();
    }

    /** The preference says column, and the window is wider than a phone. */
    #sidebar(): boolean {
        return this.#store.settings.get(DETAILS_PANE, 'modal') === 'sidebar' && this.#wide();
    }

    /** Wider than a phone (the shell's own 720px), and room beside the chat: a column fits there. */
    #wide(): boolean {
        const mm = typeof window === 'undefined' ? undefined : window.matchMedia;
        return this.#room && !(typeof mm === 'function' && mm.call(window, '(max-width: 720px)').matches);
    }
}

export function details(store: Store): Details {
    return store.feature('details', (s) => new Details(s));
}
