import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { t } from '../i18n/index.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { chatActions, presenceTone } from '../state/chat-actions.js';
import { unreadTotal } from '../state/unread.js';
import { canOpenWindows, openWindow } from '../state/windows.js';
import { xmlConsoleDock } from '../state/xml-console-dock.js';
import { shortJid } from './format.js';
import { chatlistView } from '../state/chatlist-view.js';
import { openSelfChat, savedMessages } from '../state/self-chat.js';
import { confirmRemove } from './account-fields.js';
import { contribute, menuItems } from './menus.js';
import { shortcut } from './shortcuts.js';
import { modules } from '../build-config.js';
import './contacts-sheet.js';
import './account-page.js';
import './sheets/server-info.js';
import './sheets/disco-browser.js';

/*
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

/** Up to this many accounts the menu lists them all; past it the rest fold under "Other accounts (N)" (#46). */
const ACCOUNTS_SHOWN = 3;
/** Of the folded accounts, this many with unread messages stay out, after the one in front. */
const UNREAD_SHOWN = 2;

/**
 * The account menu (a click or a tap on the account row): what the account
 * in front does, from Set status to Service discovery, Calls among it; then
 * Change account › while there is more than one account to change to. `at`
 * is where Change account draws its own menu, in this one's place.
 */
export function accountMenuItems(store: Store, acc: string, addAccount: () => void = () => undefined, at: { x: number; y: number } = { x: 0, y: 0 }): MenuItem[] {
    const has = !!acc;
    const many = accountsState(store).listed(store.state.accounts).length > 1;
    return [
        // Set status ends a Disconnect too (own-presence.ts `#shown`).
        { label: t('Set status…'), icon: 'edit', disabled: !has, run: () => store.ui.open('presence', { acc }) },
        { label: t('My profile'), icon: 'person', disabled: !has, run: () => store.ui.open('contact-info', { acc, jid: acc }) },
        // Saved messages is back as an entry only (the user, 2026-10-29: "the
        // button in account menu should stay. It should open chat with
        // myself"): the chat with ourselves, as My profile's Open chat opens
        // it, drawn there as any contact's (state/self-chat.ts). Named as
        // the chat is: "Saved messages" with Appearance's switch on, else
        // "Chat with myself" -- never "Saved messages" while the chat is
        // drawn as our own contact (the user, 2026-11-23).
        savedMessages(store)
            ? { label: t('Saved messages'), icon: 'bookmark', disabled: !has, run: () => void openSelfChat(store, acc) }
            : { label: t('Chat with myself'), icon: 'chatBubble', disabled: !has, run: () => void openSelfChat(store, acc) },
        // Calls, from the list header's "…" (the user, 2026-11-01: 'lets move
        // "Calls" from "..." menu to account menu - above Contacts; it shoudl
        // represent calls only from one account'): this account's log alone.
        ...(modules.calls ? [{ label: t('Calls'), icon: 'call', disabled: !has, run: () => store.ui.show('calls', { acc }) } satisfies MenuItem] : []),
        { label: t('Contacts'), icon: 'group', disabled: !has, run: () => store.ui.show('contacts', { acc }) },
        { label: t('Bookmarks'), icon: 'forum', disabled: !has, run: () => store.ui.show('contacts', { acc, only: 'rooms' }) },
        { label: t('Stickers'), icon: 'sticker', disabled: !has, run: () => store.ui.open('sticker-packs', { acc, tab: 'all' }) },
        { label: t('Service discovery'), icon: 'search', disabled: !has, run: () => store.ui.show('disco', { acc, jid: domainOf(acc) }) },
        // With one account there is nothing to change to: the aux menu has Add an account….
        ...(many
            ? [
                  {
                      label: t('Change account'),
                      icon: 'login',
                      more: true,
                      separator: true,
                      run: () => store.ui.menu({ ...at, items: changeAccountItems(store, acc, addAccount, at) }),
                  } satisfies MenuItem,
              ]
            : []),
    ];
}

/**
 * Change account ›: Back, to the account menu drawn again at `at` (the user,
 * 2026-11-01: "account menu -> change account -> no way back"; the Left
 * arrow picks it too, overlays.ts); every account, drawn as the aux menu
 * draws them (`accountRow`), the one in front ticked, picking one bringing
 * it to the front; a line; Add an account…. Without `at` (a caller with no
 * menu to go back to) there is no Back.
 */
export function changeAccountItems(store: Store, acc: string, addAccount: () => void, at?: { x: number; y: number }): MenuItem[] {
    const all = accountsState(store).listed(store.state.accounts);
    return [
        ...(at ? [{ label: t('Back'), back: true, run: () => store.ui.menu({ ...at, items: accountMenuItems(store, acc, addAccount, at) }) } satisfies MenuItem] : []),
        ...all.map((x) => accountRow(store, x, acc)),
        { label: t('Add an account…'), icon: 'add', separator: all.length > 0, run: addAccount },
    ];
}

/**
 * One account's entry, in the aux menu and at the head of the account
 * menu: its picture with the dot, its name over its status or connection,
 * ticked when in front, else with what waits in it; picking it brings it
 * to the front.
 */
function accountRow(store: Store, x: string, acc: string): MenuItem {
    const line = accountLine(store, x);
    const name = ownPresence(store).name(x) || shortJid(x);
    return {
        label: name,
        subtitle: line.text,
        dot: line.tone,
        avatar: { acc: x, jid: x, name },
        checked: x === acc,
        badge: x === acc ? 0 : unreadTotal(store).of(x),
        run: () => store.selectAccount(x),
        // Its own menu: its windows; its settings are Settings, Accounts' (2026-10-27).
        ...(canOpenWindows() ? { context: accountWindowItems(store, x) } : {}),
    };
}

/**
 * The aux account menu (a right-click, a long press or the context-menu key
 * on the account row): every account to switch to, then the app's own items
 * (`appMenuItems`). With more than three accounts only the one in front and
 * up to two others with unread messages are listed, the rest under "Other
 * accounts (N)", which redraws the menu in place with them slid in under it
 * (`expanded`) and turns into "Show fewer" (#46, bmt: "With many accounts
 * the account menu stretches to the full height of the window").
 */
export function accountSwitcherItems(store: Store, acc: string, addAccount: () => void, at: { x: number; y: number }, expanded = false): MenuItem[] {
    const unread = unreadTotal(store);
    const row = (x: string): MenuItem => accountRow(store, x, acc);
    const all = accountsState(store).listed(store.state.accounts);
    let accounts: MenuItem[];
    if (all.length <= ACCOUNTS_SHOWN) accounts = all.map(row);
    else {
        const others = all.filter((x) => x !== acc);
        const waiting = others.filter((x) => unread.of(x) > 0).slice(0, UNREAD_SHOWN);
        const shown = [...(all.includes(acc) ? [acc] : []), ...waiting];
        const hidden = others.filter((x) => !waiting.includes(x));
        const redraw = (open: boolean) => store.ui.menu({ ...at, items: accountSwitcherItems(store, acc, addAccount, at, open) });
        accounts = [
            ...shown.map(row),
            expanded
                ? { label: t('Show fewer'), icon: 'keyboardArrowUp', stay: true, run: () => redraw(false) }
                : {
                      label: t('Other accounts ({n})', { n: hidden.length }),
                      icon: 'keyboardArrowDown',
                      stay: true,
                      badge: hidden.reduce((sum, x) => sum + unread.of(x), 0),
                      run: () => redraw(true),
                  },
            ...(expanded ? hidden.map((x) => ({ ...row(x), sub: true })) : []),
        ];
    }
    return [...accounts, ...appMenuItems(store, acc, addAccount)];
}

/**
 * The aux account menu's items after the accounts: Add an account; a line,
 * the account in front's XML console, Disconnect (Reconnect while it is
 * disconnected) and Log out…; a line, Settings, New window (the desktop
 * app) and whatever the app contributes (`contribute('settings', …)`:
 * Install app while a browser offers it); a line, the chat list's view
 * check Sort by name.
 */
export function appMenuItems(store: Store, acc: string, addAccount: () => void): MenuItem[] {
    const has = !!acc;
    const accounts = accountsState(store);
    const { console, settings, window } = appItems(store, acc);
    // Taken off the network by Disconnect (for this run): Reconnect. A
    // disabled account has neither: Settings, Accounts enables it.
    const off = has && accounts.disconnected(acc);
    const disabled = has && accounts.known(acc) && !accounts.enabled(acc);
    const actions = chatActions(store);
    const byName = actions.sort === 'name';
    const view = chatlistView(store);
    return [
        { label: t('Add an account…'), icon: 'add', run: addAccount },
        { ...console, separator: true },
        // Set status ends a Disconnect too (own-presence.ts `#shown`), Offline there starts one.
        off
            ? { label: t('Reconnect'), icon: 'refresh', run: () => void accounts.reconnect(acc) }
            : { label: t('Disconnect'), icon: 'cloudOff', disabled: !has || disabled, run: () => accounts.disconnect(acc) },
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
        { ...settings, separator: true },
        ...(window ? [window] : []),
        ...menuItems('settings', {}, store),
        // The list's view switches (the user, 2026-11-23): the workspaces' rail, the groups' bar, the search field; then the order.
        { label: t('Show workspaces'), icon: 'desktop', toggle: true, checked: view.workspacesShown, separator: true, run: () => view.setWorkspacesShown(!view.workspacesShown) },
        { label: t('Show groups'), icon: 'folder', toggle: true, checked: view.groupsShown, run: () => view.setGroupsShown(!view.groupsShown) },
        { label: t('Show search bar'), icon: 'search', toggle: true, checked: view.searchShown, run: () => view.setSearchShown(!view.searchShown) },
        { label: t('Sort by name'), icon: 'sortLines', toggle: true, checked: byName, run: () => actions.setSort(byName ? 'activity' : 'name') },
    ];
}

/** The app items the menus share: XML console, Settings, and Open new window where windows can be opened. */
function appItems(store: Store, acc: string): { console: MenuItem; settings: MenuItem; window: MenuItem | null } {
    const dock = xmlConsoleDock(store);
    return {
        console: {
            label: t('XML console'),
            icon: 'code',
            disabled: !acc,
            ...(dock.recording && dock.acc === acc ? { subtitle: t('Recording') } : {}),
            run: () => dock.toggle(acc),
        },
        settings: { label: t('Settings'), icon: 'tune', run: () => store.ui.open('preferences') },
        window: canOpenWindows() ? { label: t('Open new window'), icon: 'openInNew', disabled: !acc, run: () => openWindow(acc) } : null,
    };
}

/** An account's own menu in the account switcher (a right-click on it): which window to open it in. */
export function accountWindowItems(store: Store, acc: string): MenuItem[] {
    return [
        { label: t('Open in this window'), icon: 'chatBubble', run: () => store.selectAccount(acc) },
        { label: t('Open in new window'), icon: 'openInNew', run: () => openWindow(acc) },
    ];
}

// Ctrl+N (Cmd+N on a Mac): another window on the account in front, as New
// window in the menus. Only where windows can be opened (the desktop app);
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
