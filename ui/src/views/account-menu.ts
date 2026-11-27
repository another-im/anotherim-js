import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { t } from '../i18n/index.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { chatActions, presenceTone } from '../state/chat-actions.js';
import { canOpenWindows, openWindow } from '../state/windows.js';
import { chatlistView } from '../state/chatlist-view.js';
import { contribute, menuItems } from './menus.js';
import { modules } from '../build-config.js';
import { xmlConsoleDock } from '../state/xml-console-dock.js';
import { openSelfChat, savedMessages } from '../state/self-chat.js';
import { workspaces } from '../state/workspaces.js';
import { confirmRemove } from './account-fields.js';
import { shortcut } from './shortcuts.js';
import './contacts-sheet.js';
import './account-page.js';
import './sheets/server-info.js';
import './sheets/disco-browser.js';

/*
 * Since the drawer (the user, 2026-11-23; views/drawer.ts) there is no
 * account menu: the drawer has the accounts and, since 2026-11-26, the
 * menu's entries again (`accountMenuItems`, also the header's account menu
 * while there is one account); the account's page keeps Disconnect,
 * Disable, Log out and its tools as well; the list title's right-click
 * the view switches (`viewMenuItems`). What is left here is shared by
 * them: an account's line and dot (`accountLine`), its windows, Ctrl+N
 * and My profile's More. The history of the menu, kept for the rulings:
 *
 * The account menu, opened from the account row at the top of the chat
 * list -- our picture, name and status, the whole row (chat-list.ts) -- as
 * Telegram's (the user, 2026-10-12: "Reference is telegram ... So we have
 * account selector and then Add account. After that: Set status; My
 * profile; Saved messages; Contacts; Settings; delimeter; Connection info",
 * and "maybe we even need "More" burger dot menu like in Telegram, whereas
 * will go Connection info, Server commands, Service discovery"):
 *
 *   every account, its picture with a dot in its presence's tone while
 *   connected (the connection's otherwise -- all of them connect at
 *   start), its name over its status or connection, the one in front
 *   ticked, each other with what waits in it; picking one brings it to the
 *   front. Then Add account.
 *   Set status, My profile (contact info about oneself), Contacts (the
 *   Contacts window, contacts-sheet.ts), Settings.
 *   More ›: XML console and Service discovery (the
 *   gateways to other networks inside it since 2026-10-25) together -- a
 *   second menu in the first one's place -- Night
 *   mode, a switch for the theme there and then, as Preferences'
 *   (picking it stops following the system; the user, 2026-10-12)
 *   -- and, in the desktop app, New window: another window on the account
 *   in front (state/windows.ts; the user, 2026-10-12: 'in "More..."
 *   account menu add "New window" that opens new window with same db (i.e.
 *   for opening 2 accounts)'). There each account also has, on a
 *   right-click, "Open in this window" and "Open in new window", as
 *   upstream tacky's account menu has.
 *   XML console is its own entry again, as the old account menu had it
 *   before this one (the user, 2026-10-16: "I also guess we need to move
 *   back XML console to separate button under 'More...'"). Since
 *   2026-10-25 it shows and hides the console docked in the main window
 *   (state/xml-console-dock.ts) -- over the whole window on a phone --
 *   and says "Recording" under it while the console captures hidden.
 *   Connection info left More the same day, for My profile's More alone
 *   (the user: "Remove connection info from menu (More...) - keep only in
 *   My profile - more").
 *
 * Server commands left More for Service discovery, where the server's
 * commands are a card of their own (the user, 2026-10-19: "Server commands
 * should run into service discovery as it does similar or same thing"), and
 * Find people came in, right before the transports: the directory search
 * (XEP-0055) and the lookup through a gateway (XEP-0100) had no way in from
 * here, so nobody knew they were there (the user, 2026-10-19: "we should
 * also add command to discover people in jabber", and "there should be
 * possibility to add for example telegram contact if the transport supports
 * needed XEP"). docs/discovery.md has the screens.
 *
 * Transports left More on 2026-10-21, folded into Find people with each
 * network a section of it, and Service discovery moved up beside XML console
 * and Connection info, the other two that show the server as it is (the
 * user: "Service discovery is more like 'Advanced' feature, like XML console
 * and Connection info. but Find people should be light and easy"). My
 * profile wears one person, Contacts' two ("change icon of 'My profile' from
 * fingerprint to what 'Contacts' is but one human instead of two").
 *
 * Find people left More for the menu itself on 2026-10-21, beside Contacts,
 * as one thing: the server's people directory (the user: "find people
 * should go from 'More...' to main menu", and "I am queuing his name or his
 * number or his isikukood and the server returns a contact"). The networks
 * left it for Add contact (adding someone through one) and External
 * networks under More (linking and unlinking one, its commands), which
 * became Service discovery's Gateways to external networks on 2026-10-25.
 *
 * Find people left the menu again on 2026-10-22, for the Contacts window,
 * which Contacts opens now in place of the new-chat picker's Contacts tab:
 * the roster, the bookmarks and every way to someone new in one sheet (the
 * user: "contacts should be separate thing and should be called from main
 * menu -- that way it will have "Add contact", move "Find people" here (if
 * server supports), add "Manage roster" - and XMPP bookmarks go here").
 *
 * Stickers came in right before Contacts on 2026-10-27 (Calls stays right
 * after Contacts), out of Settings'
 * Appearance (the user: "Stickers management should go from the Settings to
 * the account menu"): the sticker packs of the account in front, which live
 * on its server (sticker-packs-sheet.ts). How a sticker is drawn (Show
 * stickers) stays in Settings, and Settings' search still finds the packs.
 *
 * On 2026-10-27 the menu split in two (the user: "left click to the account
 * name will open the account menu from "Set status" to "Calls" plus Service
 * discovery; while right click - account selector, newline, add an account
 * button, separator, xml console and (newline) and settings and open new
 * window. this things (except account selector) should be accessible in
 * burger "..." menu -- this button should stay left side from the search
 * button"). A click or a tap on the account row: Set status through Calls,
 * then Service discovery (`accountMenuItems`). A right-click, a long press
 * or the context-menu key on it: the accounts as before, then the app's own
 * items (`accountSwitcherItems`): Add an account, XML console, Settings, New
 * window, then whatever the app adds (`contribute('settings', …)`: Offline
 * mode, and Install app while a browser offers it). The list header's "…",
 * left of the search glass, held those app items alone; since the same
 * day's later ruling it is Settings, a line, XML console, New window and the
 * app's additions, Add an account having moved into Settings
 * (`headerMenuItems`, gone since 2026-11-01).
 * More went with it: Night mode left it (the theme is Settings' Appearance),
 * XML console and New window moved to the app items, and Service discovery,
 * the last one, onto the menu itself. New window has Ctrl+N (Cmd+N) too.
 *
 * Account settings was the menu's last entry for a few hours of
 * 2026-10-27 (the user: "We should move *all* account (and online)-dependant
 * things from Settings to the account menu in header") and left it the same
 * day (testing 0.7.10: "Why won't we removed account settings from account
 * menu?"): an account's page (account-page.ts) -- password and server, push,
 * blocked contacts, certificates, Link a device, disable and remove -- opens
 * from Settings, Accounts again, as in 0.7.0, which lists every account, a
 * disabled one too. A right-click or a long press on an account in the
 * switcher has that account's window entries alone, where there are any.
 * My profile's More has no Account settings either.
 * The rest of an account is the menu's: My profile (picture, name,
 * vCard, the people directory listing, its devices, Encryption for its
 * OMEMO keys, Connection info), Contacts, Service discovery (the
 * gateways) and Stickers; Calls is the "…" menu's.
 *
 * Saved messages left the menu on 2026-10-27 (the user: "Saved messages
 * button should be removed and moved to "Open chat" in My profile"): the
 * chat with oneself is opened from My profile now, and looks like any
 * contact's chat (state/self-chat.ts). It came back on 2026-10-29 as an
 * entry alone, right after My profile (the user: "We removed the 'Saved
 * messages' logic but the button in account menu should stay. It should
 * open chat with myself"): it opens that same chat, on the account the
 * menu is for, and the chat stays a contact's, with no pin or name of its
 * own.
 *
 * On 2026-10-29 the accounts not in front came back to the head of the
 * menu a click opens (#62, bmt: "other accounts are visible and switchable
 * on a normal click"): each as the aux menu draws it, a line, then Set
 * status and the rest; with one account the menu is as it was. The aux
 * menu keeps the accounts, Add an account and the app's items.
 *
 * On 2026-11-01 the menu a click opens was laid out again (the user:
 * "status, profile, saved, contacts, bookmarks, stickers, service
 * discovery, xml console, (delimeter), change account -> (account one,
 * account two, delimeter, add account...), disconnect/reconnect ..., log
 * out"): Set status, My profile, Saved messages, Contacts, Bookmarks (the
 * Contacts window's rooms alone), Stickers, Service discovery, XML console
 * (the account's own: the dock records and shows one account's stream);
 * a line; Change account ›, a second menu in this one's place with Back,
 * every account and, after a line, Add an account…, in place of the other
 * accounts at the head (#62); Disconnect, offline mode for this account
 * alone until Reconnect or Set status (accounts.ts `disconnect`), Reconnect
 * while it lasts; and Log out…, Settings' own, asked about first. The
 * list header's "…" is Calls, Settings, a line and Open new window (the
 * user: 'the "..." menu only "calls", "settings", (delimeter) and "open new
 * window" remains'); the app's additions, Install app, stay in the aux
 * menu. The app-wide Offline mode went on 2026-11-02 (the user: the
 * account-wide offline mode goes away, disconnect per account stays), so
 * Disconnect is the one offline mode there is.
 *
 * Later on 2026-11-01 the "…" went (the user: 'lets move "Calls" from "..."
 * menu to account menu - above Contacts; it shoudl represent calls only from
 * one account; then, move "Open new window..." after Change account. the
 * "..." change to gearbox icon which should open settings because except
 * settings there is nothing'): Calls is the account menu's, right after
 * Saved messages, and opens the call log of the account the menu is for
 * alone (calls-sheet.ts asks `calls history` of that account's store); Open
 * new window follows Change account ›, before Disconnect, where windows open
 * (Ctrl+N stays, and the aux menu keeps its own); and the list header's
 * button left of the search glass is a gear that opens Settings, no menu
 * (chat-list.ts).
 *
 * On 2026-11-05 the two menus were split again (the user: 'move
 * "Disconnect" and "Log out" to the right click menu, as well as "XML
 * Console" ... Only "Switch account" stays, but it is shown ONLY when we
 * have more than 1 accounts ... In the left click menu to the account only
 * stays what we have now from "Set status" to "Service discovery"'). A
 * click: Set status through Service discovery, then Change account › with
 * more than one account alone. A right-click, a long press or the
 * context-menu key: the accounts and Add an account…; a line, XML console,
 * Disconnect (Reconnect) and Log out…; a line, Settings, Open new window
 * and the app's additions; a line, then the list's view switches: Show
 * workspaces, Show groups (Show tags before 0.9.0-beta7), Show search bar
 * and Sort by name (by name, or by activity unticked).
 * Offline is a status in Set status since, the same Disconnect.
 *
 * On 2026-11-27 Disconnect, Log out… and Add an account… went under
 * Account › (the user: "after the separator keep only Account"), Edit
 * account beside them; XML console joined the first group, and Open new
 * window, New workspace and Install app went to the list title's
 * right-click (`viewMenuItems`).
 */

/**
 * One account's line: its status while connected, else its connection in
 * words; and the dot's tone. A disabled account is "Disconnected", the
 * account menu's Disconnect being the app's one offline mode (2026-11-02);
 * `off` words it otherwise, as Settings does beside its Enable account.
 */
export function accountLine(store: Store, acc: string, off = t('Disconnected')): { text: string; tone: '' | 'good' | 'free' | 'recent' | 'busy' | 'xa' | 'bad' | 'idle' } {
    const a = accountsState(store);
    const state = a.connState(acc);
    const enabled = a.enabled(acc);
    const known = a.known(acc);
    if (known && !enabled) return { text: off, tone: stateTone(state, enabled, known) };
    // Taken off the network by Disconnect for this run: enabled still, offline.
    if (a.disconnected(acc)) return { text: t('Disconnected'), tone: stateTone('disconnected', false, known) };
    if (state !== 'connected') return { text: stateText(state, enabled, known, a.routeKind(acc)), tone: stateTone(state, enabled, known) };
    const me = ownPresence(store).of(acc);
    return { text: ownPresence(store).line(acc), tone: presenceTone(me.show) || 'good' };
}

/**
 * The account menu, for the account in front `acc`: the drawer's entries
 * under its head with two accounts or more, the header's account menu with
 * one (chat-list.ts; the user, 2026-11-26: one builder for both), as 0.8's
 * account menus had them (the user, 2026-11-26: "restore 0.8's
 * account functions"; only Change account stays the head's ▾):
 * Set status…, My profile, Saved messages (Chat with myself while
 * Appearance draws the chat as our own contact), Calls, Contacts,
 * Bookmarks, Stickers, Service discovery, XML console; a line, Account ›
 * (`accountSubItems`: Disconnect, Edit account, Log out…, a line, Add an
 * account…) and Settings last (the user, 2026-11-27: "Disconnect, Log out,
 * Add account must be hidden under a sub-menu ... after the separator keep
 * only Account"; Settings stays last, the same day's earlier "Settings
 * should be last"). Open new window, New workspace and the app's additions
 * (Install app) went to the list title's right-click (`viewMenuItems`).
 * With `status: false` (the drawer, whose head has the status with its
 * pencil; the user, 2026-11-27) no Set status…. `addAccount` is Add an
 * account… in Account ›, where there is one.
 */
export function accountMenuItems(store: Store, acc: string, opts: { addAccount?: () => void; status?: boolean } = {}): MenuItem[] {
    const has = !!acc;
    const dock = xmlConsoleDock(store);
    const sub = accountSubItems(store, acc, opts);
    return [
        // Set status ends a Disconnect too (own-presence.ts `#shown`).
        ...(opts.status === false ? [] : [{ label: t('Set status…'), icon: 'edit', disabled: !has, run: () => store.ui.open('presence', { acc }) } satisfies MenuItem]),
        { label: t('My profile'), icon: 'person', disabled: !has, run: () => store.ui.open('contact-info', { acc, jid: acc }) },
        savedMessages(store)
            ? { label: t('Saved messages'), icon: 'bookmark', disabled: !has, run: () => void openSelfChat(store, acc) }
            : { label: t('Chat with myself'), icon: 'chatBubble', disabled: !has, run: () => void openSelfChat(store, acc) },
        ...(modules.calls ? [{ label: t('Calls'), icon: 'call', disabled: !has, run: () => store.ui.show('calls', { acc }) } satisfies MenuItem] : []),
        { label: t('Contacts'), icon: 'group', disabled: !has, run: () => store.ui.show('contacts', { acc }) },
        { label: t('Bookmarks'), icon: 'forum', disabled: !has, run: () => store.ui.show('contacts', { acc, only: 'rooms' }) },
        { label: t('Stickers'), icon: 'sticker', disabled: !has, run: () => store.ui.open('sticker-packs', { acc, tab: 'all' }) },
        { label: t('Service discovery'), icon: 'search', disabled: !has, run: () => store.ui.show('disco', { acc, jid: domainOf(acc) }) },
        {
            label: t('XML console'),
            icon: 'code',
            disabled: !has,
            ...(has && dock.recording && dock.acc === acc ? { subtitle: t('Recording') } : {}),
            run: () => dock.toggle(acc),
        },
        {
            label: t('Account'),
            icon: 'contactCard',
            separator: true,
            more: true,
            stay: true,
            submenu: sub,
            // In a menu: its items in this menu's place, Back first (Left and Esc pick it).
            run: () => {
                const menu = store.ui.state.menu;
                if (!menu) return;
                store.ui.menu({ ...menu, items: [{ label: t('Back'), back: true, run: () => store.ui.menu(menu) }, ...sub] });
            },
        },
        { label: t('Settings'), icon: 'settings', run: () => store.ui.open('preferences') },
    ];
}

/**
 * The account menu's Account › (the user, 2026-11-27): Disconnect
 * (Reconnect while it lasts), Edit account (the account's page in
 * Settings, account-page.ts), Appearance (that page at its Appearance
 * card, 2026-11-28), Log out…, asked about first; a line and Add
 * an account… with `addAccount`. The account's page keeps Disconnect,
 * Disable and Log out too.
 */
export function accountSubItems(store: Store, acc: string, opts: { addAccount?: () => void } = {}): MenuItem[] {
    const has = !!acc;
    const accounts = accountsState(store);
    // Disconnect is for an enabled account; a disabled one is the account page's Enable.
    const live = has && (!accounts.known(acc) || accounts.enabled(acc));
    const off = live && accounts.disconnected(acc);
    return [
        off
            ? { label: t('Reconnect'), icon: 'refresh', run: () => void accounts.reconnect(acc) }
            : { label: t('Disconnect'), icon: 'cloudOff', disabled: !live, run: () => accounts.disconnect(acc) },
        { label: t('Edit account'), icon: 'tune', disabled: !has, run: () => store.ui.open('account', { acc }) },
        { label: t('Appearance'), icon: 'palette', disabled: !has, run: () => store.ui.open('account', { acc, card: 'account-appearance' }) },
        {
            label: t('Log out…'),
            icon: 'logout',
            danger: true,
            disabled: !has,
            run: () =>
                void confirmRemove(store, acc).then((ok) => {
                    if (ok) accounts.remove(acc);
                }),
        },
        ...(opts.addAccount ? [{ label: t('Add an account…'), icon: 'add', separator: true, run: opts.addAccount } satisfies MenuItem] : []),
    ];
}

/**
 * The accounts that are on: listed and enabled, or not yet known to be off
 * (at start, before the backend says which are enabled, so one account's
 * header does not flash the ☰). Disconnect keeps an account enabled.
 */
export function onAccounts(store: Store): string[] {
    const a = accountsState(store);
    return a.listed(store.state.accounts).filter((x) => a.enabled(x) || !a.known(x));
}

/**
 * The one account that is on, while there is exactly one: the list
 * header is then that account, its menu the account menu (chat-list.ts);
 * "" with none or more, when it is the ☰ and the drawer.
 */
export function soleAccount(store: Store): string {
    const on = onAccounts(store);
    return on.length === 1 ? on[0]! : '';
}

/**
 * The list's view switches (the user, 2026-11-23), on a right-click, a long
 * press or the menu key on the list header's title (chat-list.ts; the
 * account row's aux menu had them before the drawer; Show workspaces
 * became the Use workspaces switch of Settings, Behaviour, 2026-11-27): the
 * groups' bar, the search field; then the order; then, after a
 * line, the windows (`windowItems`).
 */
export function viewMenuItems(store: Store): MenuItem[] {
    const actions = chatActions(store);
    const byName = actions.sort === 'name';
    const view = chatlistView(store);
    return [
        { label: t('Show groups'), icon: 'folder', toggle: true, checked: view.groupsShown, run: () => view.setGroupsShown(!view.groupsShown) },
        { label: t('Show search bar'), icon: 'search', toggle: true, checked: view.searchShown, run: () => view.setSearchShown(!view.searchShown) },
        { label: t('Sort by name'), icon: 'sortLines', toggle: true, checked: byName, run: () => actions.setSort(byName ? 'activity' : 'name') },
        ...windowItems(store),
    ];
}

/**
 * The view menu's last group (the user, 2026-11-27: "Open new window goes
 * into the right-click menu; New workspace too"), out of the account menu:
 * Open new window on the account in front where windows open, New
 * workspace while the rail is away (its "+"), and what the app adds
 * (`contribute('settings', …)`: Install app, in a browser tab, where a
 * right-click or a long press reaches this menu). The first draws the line.
 */
function windowItems(store: Store): MenuItem[] {
    const acc = store.state.activeAccount;
    const newWorkspace = !workspaces(store).railShown && chatlistView(store).workspacesShown;
    const items: MenuItem[] = [
        ...(canOpenWindows() ? [{ label: t('Open new window'), icon: 'openInNew', disabled: !acc, run: () => openWindow(acc) } satisfies MenuItem] : []),
        ...(newWorkspace ? [{ label: t('New workspace'), icon: 'add', run: () => store.ui.open('workspace-editor', {}) } satisfies MenuItem] : []),
        ...menuItems('settings', {}, store),
    ];
    return items.map((i, n) => (n === 0 ? { ...i, separator: true } : i));
}

/** An account's own menu in the drawer's account list (a right-click on it): which window to open it in. */
export function accountWindowItems(store: Store, acc: string): MenuItem[] {
    return [
        { label: t('Open in this window'), icon: 'chatBubble', run: () => store.selectAccount(acc) },
        { label: t('Open in new window'), icon: 'openInNew', run: () => openWindow(acc) },
    ];
}

// Ctrl+N (Cmd+N on a Mac): another window on the account in front, as Open
// new window in the drawer. Only where windows can be opened (the desktop app);
// in a browser tab the key stays the browser's own new window, and Android
// has none.
shortcut('Ctrl+N', (_e, store) => {
    if (!canOpenWindows()) return false;
    const acc = store.state.activeAccount;
    if (!acc) return false;
    openWindow(acc);
});

// Contact info's More, about oneself (My profile): one's presence, an
// invitation for someone new, the connection, the account's settings.
contribute('contact-info', 50, ({ acc, kind }, store) =>
    kind !== 'self'
        ? []
        : [
              { label: t('Set status…'), icon: 'edit', run: () => store.ui.open('presence', { acc }) },
              { label: t('Invite a contact…'), icon: 'qrCode', run: () => store.ui.open('invite', { acc }) },
              { label: t('Connection info'), icon: 'globe', run: () => store.ui.open('server-info', { acc }) },
          ],
);

/** The account's own server. */
export function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}
