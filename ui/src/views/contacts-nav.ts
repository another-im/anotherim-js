import type { RosterItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';

/**
 * The pages Contacts & Bookmarks opens inside itself, over its own first
 * page (the user, 2026-10-22: "manage bookmarks and manage roster should
 * not open on top; they should be like a internal menu"): Show roster…,
 * Manage bookmarks…, and a bookmark's editor over either. One sheet, its
 * heading the page's, a back arrow before it; Esc and the Android back
 * gesture go back one page before they close the sheet (`Ui.onBack`), as
 * the preferences' categories do.
 */
export type ContactsPageSpec = { kind: 'roster' } | { kind: 'bookmarks' } | { kind: 'bookmark'; jid: string };

/** What a page asks of the sheet it is drawn in. */
export interface ContactsNav {
    readonly store: Store;
    readonly acc: string;
    /** The account's roster as the sheet last read it (it follows roster `<Changed>`). */
    roster(): RosterItem[];
    /** Open another page over this one. */
    push(page: ContactsPageSpec): void;
    /** Back one page. */
    back(): void;
    /** Close the whole sheet (a chat was opened). */
    closeSheet(): void;
    /** Draw the sheet again: the page's own state moved. */
    update(): void;
}

/**
 * One page: its heading, what goes in the sheet's body and in its actions
 * bar (`slot="actions"` buttons), and what it lets go of when it is left.
 */
export interface ContactsPage {
    readonly kind: ContactsPageSpec['kind'];
    heading(): string;
    body(): unknown;
    actions(): unknown;
    /** The element to focus once the page is up, by selector in the sheet's shadow root; the back arrow when absent. */
    focus?(): string;
    /** A step back (Esc, the back gesture, the arrow) taken by the page itself, as leaving a selection; true when it took it. */
    back?(): boolean;
    /** The sheet read the roster again. */
    rosterChanged?(): void;
    dispose(): void;
}
