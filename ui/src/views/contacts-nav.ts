import type { Store } from '../state/store.js';

/**
 * The one page the Contacts window opens inside itself, over its list (the
 * user, 2026-10-22: "manage bookmarks and manage roster should not open on
 * top; they should be like a internal menu"): a bookmark's editor, added
 * from the Rooms heading's "…" or edited from a room's. One sheet, its
 * heading the page's, a back arrow before it; Esc and the Android back
 * gesture go back to the list before they close the sheet (`Ui.onBack`), as
 * the preferences' categories do.
 */
export type ContactsPageSpec = { kind: 'bookmark'; jid: string };

/** What a page asks of the sheet it is drawn in. */
export interface ContactsNav {
    readonly store: Store;
    readonly acc: string;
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
    dispose(): void;
}
