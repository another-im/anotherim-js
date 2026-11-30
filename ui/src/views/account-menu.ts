import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { t } from '../i18n/index.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { chatActions, presenceTone } from '../state/chat-actions.js';
import { canOpenWindows, thisView } from '../state/windows.js';
import { dockThisWindow, newWindow } from '../state/undocked.js';
import { chatlistView } from '../state/chatlist-view.js';
import { contribute, menuItems } from './menus.js';
import { modules } from '../build-config.js';
import { xmlConsoleDock } from '../state/xml-console-dock.js';
import { openSelfChat, savedMessages } from '../state/self-chat.js';
import { workspaces } from '../state/workspaces.js';
import { confirmRemove } from './account-fields.js';
import { shortcut } from './shortcuts.js';
import { storageControl } from '../state/storage.js';
import { desktopKey } from '../state/desktop-key.js';
import { canLockNow, deviceLock, lockLine } from '../state/device-lock.js';
import { errorText } from '../state/observable.js';
import './contacts-sheet.js';
import './account-page.js';
import './sheets/server-info.js';
import './sheets/disco-browser.js';
import { domainOf } from '../protocol/jid.js';

/*
 * There is no separate account menu: the drawer (views/drawer.ts) has the
 * accounts and the menu's entries (`accountMenuItems`), with one account
 * and with several (issue #173); the account's page keeps
 * Disconnect, Disable, Log out and its tools as well; the list title's
 * right-click has the view switches (`viewMenuItems`). What is here is
 * shared by them: an account's line and dot (`accountLine`), its windows,
 * Ctrl+N (Cmd+N) and My profile's More.
 */

/**
 * One account's line: its status while connected, else its connection in
 * words; and the dot's tone. A disabled account is "Disconnected", the
 * account menu's Disconnect being the app's one offline mode;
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
 * under its head, whose pencil is Set status:
 * My profile, Saved messages (Chat with myself while
 * Appearance draws the chat as our own contact), Calls, Contacts,
 * Bookmarks, Stickers, Service discovery, XML console; a line, Account ›
 * (`accountSubItems`: Disconnect, Edit account, Log out…, a line, Add an
 * account…) and Settings last. New window, New docked window and the app's
 * additions (Install app) are on the list title's right-click (`viewMenuItems`).
 * `addAccount` is Add an account… in Account ›, where there is one.
 */
/** The key that locks, as a menu shows it: Ctrl+L, as Telegram's; ⌘L on a Mac. */
export const LOCK_KEY = 'Ctrl+L';
export function lockKeyLabel(): string {
    return /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘L' : LOCK_KEY;
}

/**
 * Whether "Lock now" means anything here (`canLockNow`): an open store whose
 * messages open again only with the person -- Windows Hello, Touch ID, the
 * phone's own lock. The same rule Settings used while the row stood there.
 */
export function canLock(store: Store): boolean {
    const c = storageControl(store);
    const dk = desktopKey(store);
    const desktop = dk.present && !c.deviceAvailable;
    return canLockNow(store.state.storageStatus, lockLine(c, desktop ? dk : null));
}

/** Close the messages at once; they open again with the person. A refusal is said. */
export function lockNow(store: Store): void {
    void deviceLock(store)
        .lockNow()
        .catch((err) => store.ui.toast(errorText(err)));
}

// "Lock now" by its key, from anywhere in the window; not taken where there is nothing to lock (a browser tab keeps Ctrl+L).
shortcut(LOCK_KEY, (_e, store) => {
    if (!canLock(store)) return false;
    lockNow(store);
    return true;
});

export function accountMenuItems(store: Store, acc: string, opts: { addAccount?: () => void } = {}): MenuItem[] {
    const has = !!acc;
    const dock = xmlConsoleDock(store);
    const sub = accountSubItems(store, acc, opts);
    return [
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
        // Lock the app (out of Settings, into this menu, its key shown): only where it means anything.
        ...(canLock(store) ? [{ label: t('Lock the app'), icon: 'lock', trail: lockKeyLabel(), run: () => lockNow(store) } satisfies MenuItem] : []),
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
 * The account menu's Account ›: Disconnect
 * (Reconnect while it lasts), Edit account (the account's page in
 * Settings, account-page.ts), Appearance (that page at its Appearance
 * card), Log out…, asked about first; a line and Add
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
 * The one account set up here, while there is exactly one, enabled or
 * not: the list header's title is then that account (chat-list.ts); ""
 * with none or more, when it names the workspace. Either way the ☰ and a
 * press on that account open the drawer (issue #173). Counted over the
 * accounts set up, not the ones on, so disabling one of two keeps the
 * workspace's title.
 */
export function soleAccount(store: Store): string {
    const all = accountsState(store).listed(store.state.accounts);
    return all.length === 1 ? all[0]! : '';
}

/**
 * The list's view switches, on a right-click, a long press or the menu key
 * on the list header's title (chat-list.ts; Use workspaces is a switch in
 * Settings, Behaviour): the groups' bar, the search field; then the order; then, after a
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
 * The view menu's last group:
 * New window where windows open (a window record of its own,
 * state/undocked.ts), Dock window in a window of its own, New docked
 * window while the dock is away (its "+"), and what the app adds
 * (`contribute('settings', …)`: Install app, in a browser tab, where a
 * right-click or a long press reaches this menu). The first draws the line.
 */
function windowItems(store: Store): MenuItem[] {
    const newDocked = !thisView() && !workspaces(store).railShown && chatlistView(store).workspacesShown;
    const items: MenuItem[] = [
        ...(canOpenWindows() ? [{ label: t('New window'), icon: 'openInNew', run: () => void newWindow(store) } satisfies MenuItem] : []),
        ...(thisView() ? [{ label: t('Dock window'), icon: 'dock', run: () => dockThisWindow(store) } satisfies MenuItem] : []),
        ...(newDocked ? [{ label: t('New docked window'), icon: 'add', run: () => store.ui.open('workspace-editor', {}) } satisfies MenuItem] : []),
        ...menuItems('settings', {}, store),
    ];
    return items.map((i, n) => (n === 0 ? { ...i, separator: true } : i));
}

/** An account's own menu in the drawer's account list (a right-click on it): which window to open it in. */
export function accountWindowItems(store: Store, acc: string): MenuItem[] {
    return [
        { label: t('Open in this window'), icon: 'chatBubble', run: () => store.selectAccount(acc) },
        { label: t('Open in new window'), icon: 'openInNew', run: () => void newWindow(store, acc) },
    ];
}

// Ctrl+N (Cmd+N on a Mac): a new window, as New window in the drawer. Only where windows can be opened (the desktop app);
// in a browser tab the key stays the browser's own new window, and Android
// has none.
shortcut('Ctrl+N', (_e, store) => {
    if (!canOpenWindows()) return false;
    void newWindow(store);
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

