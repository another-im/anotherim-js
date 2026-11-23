import type { Store } from './store.js';
import type { ChatEntry } from '../protocol/model.js';
import { Observable } from './observable.js';
import { isMuted } from './mute.js';
import { accountsState } from './accounts.js';
import { ownPresence } from './own-presence.js';
import { t, tc } from '../i18n/index.js';
import { canOpenWindows, openWindow } from './windows.js';
import { Coalesced } from './batch.js';

/**
 * The desktop shell's system tray (src-tauri/src/tray.rs), the page's half:
 *
 * - the unread total across every account, reported to the shell as it
 *   changes, which puts a red dot on the tray icon while it is not 0;
 * - the menu's words, in the page's language (the shell has none of its own);
 * - the tray's Status submenu: Online, Away and Do not disturb set every
 *   account's presence (`presence set`, as the account menu's "Set status…"
 *   does, keeping each account's status text), Offline disconnects every
 *   enabled account (`account disable`, the account screen's switch) and the
 *   next status connects again the ones it took offline, and only those;
 * - "Show icon in the tray" for Preferences (on by default), offered only
 *   where the system can show one (`supported`: on Linux a
 *   StatusNotifierWatcher, which the shell follows as hosts come and go),
 *   and "Stay connected when closed", which can be turned on only while
 *   the icon is shown (`available`): with it on, closing the window hides
 *   it in the tray; otherwise the close quits the app (the user,
 *   2026-10-12). On Windows and Linux it reads on until turned off while
 *   the icon is shown, the shell's default (the user, 2026-11-16);
 * - Quit (Ctrl+Q, `views/tray-keys.ts`), which the shell does;
 * - on macOS, the menu bar's and the Dock menu's words (`menuWords`) and
 *   their Settings… and New Window, which the page carries out.
 *
 * Desktop only: Android's shell has no tray and the browser no shell, so
 * `trayOf` is null there and nothing here runs.
 */

/** The shell's word on the tray: what the system can do, and the two settings as stored. */
export interface TrayState {
    /** The system can show a tray icon at all. */
    supported: boolean;
    /** The icon is shown now: supported, and "Show icon in the tray" on. */
    available: boolean;
    showIcon: boolean;
    stayConnected: boolean;
    /**
     * With no icon to show, the desktop's own list of apps running in the
     * background (the Flatpak's Background portal; GNOME's quick settings
     * lists them): '' none, `possible` not asked yet, `granted` the app is
     * allowed and listed there (linux-8). Absent from an older shell.
     */
    background?: '' | 'possible' | 'granted';
}

/** What the page asks of the shell; the Tauri commands, or a test's fake. */
export interface TrayShell {
    status(): Promise<TrayState>;
    set(part: Partial<Pick<TrayState, 'showIcon' | 'stayConnected'>>): Promise<TrayState>;
    unread(count: number): Promise<void>;
    labels(words: TrayLabels): Promise<void>;
    quit(): Promise<void>;
    /** A tray host came or went: whether the system can show the icon now. */
    onHost(fn: (supported: boolean) => void): void;
    /** A status picked in the tray's submenu. */
    onStatus(fn: (show: string) => void): void;
    /** Settings… or New Window picked in macOS's menu bar or Dock menu (`app-menu://pick`). */
    onMenu?(fn: (what: string) => void): void;
}

export interface TrayLabels {
    show: string;
    hide: string;
    status: string;
    online: string;
    away: string;
    dnd: string;
    offline: string;
    quit: string;
    /** macOS's menu bar and Dock menu (src-tauri/src/app_menu.rs), by `tray_logic::MENU_WORDS`' keys. */
    menu: Record<string, string>;
}

/**
 * The words of macOS's menu bar and Dock menu, in the page's language. In
 * their own context, as a menu bar words them: "Edit" is the menu, not the
 * verb a message's Edit is.
 */
export function menuWords(): Record<string, string> {
    return {
        about: tc('macOS menu', 'About another.im'),
        settings: tc('macOS menu', 'Settings…'),
        services: tc('macOS menu', 'Services'),
        hide: tc('macOS menu', 'Hide another.im'),
        hide_others: tc('macOS menu', 'Hide Others'),
        show_all: tc('macOS menu', 'Show All'),
        quit: tc('macOS menu', 'Quit another.im'),
        edit: tc('macOS menu', 'Edit'),
        undo: tc('macOS menu', 'Undo'),
        redo: tc('macOS menu', 'Redo'),
        cut: tc('macOS menu', 'Cut'),
        copy: tc('macOS menu', 'Copy'),
        paste: tc('macOS menu', 'Paste'),
        select_all: tc('macOS menu', 'Select All'),
        view: tc('macOS menu', 'View'),
        full_screen: tc('macOS menu', 'Enter Full Screen'),
        window: tc('macOS menu', 'Window'),
        minimize: tc('macOS menu', 'Minimize'),
        zoom: tc('macOS menu', 'Zoom'),
        new_window: tc('macOS menu', 'New Window'),
        close_window: tc('macOS menu', 'Close Window'),
    };
}

/** The menu's words in the page's language. */
export function trayLabels(): TrayLabels {
    return {
        show: t('Show window'),
        hide: t('Hide window'),
        status: t('Status'),
        online: t('Online'),
        away: t('Away'),
        dnd: t('Do not disturb'),
        offline: t('Offline'),
        quit: t('Quit'),
        menu: menuWords(),
    };
}

/** The statuses the tray offers, as the shell names them. */
export type TrayStatus = 'available' | 'away' | 'dnd' | 'offline';

const STATUSES: readonly TrayStatus[] = ['available', 'away', 'dnd', 'offline'];

/** What a chat adds to the tray's count: its unread, or, muted, only its mentions. */
export function chatUnread(c: Pick<ChatEntry, 'unread' | 'unread_mentions' | 'muted' | 'muted_until'>, now = Date.now()): number {
    const unread = Math.max(0, Number(c.unread) || 0);
    if (!isMuted(c, now)) return unread;
    return Math.min(unread, Math.max(0, Number(c.unread_mentions) || 0));
}

/** Where the accounts the tray took offline are remembered, across a restart. */
const OFFLINE_KEY = 'anotherim.tray.offline';

type KeyStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storageOrNull(): KeyStore | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

export class Tray extends Observable {
    #store: Store;
    #shell: TrayShell;
    #storage: KeyStore | null;
    #supported = false;
    #showIcon = true;
    #stayConnected = false;
    #background: TrayState['background'] = '';
    #known = false;
    /** acc -> jid -> what that chat adds to the count. */
    #unread = new Map<string, Map<string, number>>();
    #reported = -1;
    #accounts: string[] = [];
    /** A row's count noted: the total (every row's) is worked out once per burst (`batch.ts`). */
    #reportSoon = new Coalesced(() => this.#report());

    constructor(store: Store, shell: TrayShell, storage: KeyStore | null = storageOrNull()) {
        super();
        this.#store = store;
        this.#shell = shell;
        this.#storage = storage;
        shell.onHost((supported) => {
            this.#supported = supported;
            this.changed();
            // The desktop's background list may have answered with it.
            void this.refresh();
        });
        shell.onStatus((show) => {
            if ((STATUSES as readonly string[]).includes(show)) void this.setStatus(show as TrayStatus);
        });
        shell.onMenu?.((what) => this.#menuPick(what));
        void shell.labels(trayLabels()).catch(() => undefined);
        void this.refresh();

        const { backend } = store;
        backend.on('chatlist', 'Item', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const item = args.item as unknown as ChatEntry | undefined;
            if (!acc || !item || typeof item.jid !== 'string') return;
            this.#chats(acc).set(item.jid, chatUnread(item));
            this.#reportSoon.request();
        });
        backend.on('chatlist', 'Remove', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            if (this.#unread.get(acc)?.delete(String(args.jid ?? ''))) this.#reportSoon.request();
        });
        backend.on('chatlist', 'Changed', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            if (acc) void this.#read(acc);
        });
        const follow = () => {
            const now = store.state.accounts;
            if (now === this.#accounts) return;
            const before = new Set(this.#accounts);
            this.#accounts = now;
            for (const acc of now) if (!before.has(acc)) void this.#read(acc);
            let dropped = false;
            for (const acc of [...this.#unread.keys()]) {
                if (!now.includes(acc)) dropped = this.#unread.delete(acc) || dropped;
            }
            if (dropped) this.#report();
        };
        store.subscribe(follow);
        follow();
    }

    /**
     * Settings… or New Window from macOS's menu bar or Dock menu: what the
     * page's own menus do (views/account-menu.ts), Settings, or another
     * window on the account in front.
     */
    #menuPick(what: string): void {
        if (what === 'settings') {
            this.#store.ui.open('preferences');
        } else if (what === 'new-window') {
            const acc = this.#store.state.activeAccount;
            if (acc && canOpenWindows()) openWindow(acc);
        }
    }

    /** Whether the system can show a tray icon, so "Show icon in the tray" can be offered. */
    get supported(): boolean {
        return this.#supported;
    }

    /**
     * Whether "Stay connected when closed" can be turned on: the icon is
     * shown, or the desktop lists background apps (or may, once asked).
     */
    get available(): boolean {
        return (this.#supported && this.#showIcon) || !!this.#background;
    }

    /** Where a window closed with "Stay connected" on is found again: the tray, the desktop's background apps, or nowhere (''). */
    get keptIn(): 'tray' | 'background' | '' {
        if (this.#supported && this.#showIcon) return 'tray';
        return this.#background ? 'background' : '';
    }

    /** "Show icon in the tray", as stored. */
    get showIcon(): boolean {
        return this.#showIcon;
    }

    /** "Stay connected when closed", as stored. */
    get stayConnected(): boolean {
        return this.#stayConnected;
    }

    /** "Stay connected when closed" as it acts: only while the icon is shown, or the desktop lists the app in the background. */
    get staysConnected(): boolean {
        return ((this.#supported && this.#showIcon) || this.#background === 'granted') && this.#stayConnected;
    }

    /** Whether the shell has answered at all. */
    get known(): boolean {
        return this.#known;
    }

    /** The unread total last worked out. */
    get total(): number {
        let n = 0;
        for (const chats of this.#unread.values()) for (const v of chats.values()) n += v;
        return n;
    }

    async refresh(): Promise<void> {
        try {
            this.#take(await this.#shell.status());
            this.#known = true;
        } catch {
            this.#supported = false;
        }
        this.changed();
    }

    /** Show or hide the icon; the shell does it at once. */
    async setShowIcon(on: boolean): Promise<void> {
        this.#take(await this.#shell.set({ showIcon: on }));
        this.changed();
    }

    async setStayConnected(on: boolean): Promise<void> {
        this.#take(await this.#shell.set({ stayConnected: on }));
        this.changed();
    }

    #take(s: TrayState): void {
        this.#supported = s.supported;
        this.#showIcon = s.showIcon;
        this.#stayConnected = s.stayConnected;
        this.#background = s.background ?? '';
    }

    quit(): Promise<void> {
        return this.#shell.quit();
    }

    /**
     * The tray's Status submenu. Offline disconnects every enabled account
     * for this run (accounts.ts `disconnect`, 0.9.0-beta7: nothing is kept,
     * the next start connects them); any other status connects the
     * disconnected ones again first (a disabled one stays so), then sets
     * every account's show alone, so each keeps its status text (the
     * account's mood, own-presence.ts) and whether it follows the mood.
     */
    async setStatus(show: TrayStatus): Promise<void> {
        const accounts = accountsState(this.#store);
        const all = this.#store.state.accounts;
        // The list an older build kept of the accounts it disabled for Offline: enabled again, once.
        const before = this.#takenOffline();
        if (before.length) {
            for (const acc of before) if (all.includes(acc) && accounts.known(acc) && !accounts.enabled(acc)) accounts.enable(acc);
            this.#remember([]);
        }
        if (show === 'offline') {
            for (const acc of all) if (accounts.enabled(acc)) accounts.disconnect(acc);
            return;
        }
        await Promise.all(all.filter((acc) => accounts.disconnected(acc)).map((acc) => accounts.reconnect(acc)));
        const own = ownPresence(this.#store);
        await Promise.all(
            all.map((acc) =>
                own.setShow(acc, show).catch((err: unknown) => console.warn(`anotherim: the tray could not set ${acc}'s status`, err)),
            ),
        );
    }

    #takenOffline(): string[] {
        try {
            const v = JSON.parse(this.#storage?.getItem(OFFLINE_KEY) ?? '[]') as unknown;
            return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
        } catch {
            return [];
        }
    }

    #remember(accs: string[]): void {
        try {
            if (accs.length) this.#storage?.setItem(OFFLINE_KEY, JSON.stringify(accs));
            else this.#storage?.removeItem(OFFLINE_KEY);
        } catch {
            // A storage that refuses: the next status connects nothing back.
        }
    }

    #chats(acc: string): Map<string, number> {
        let m = this.#unread.get(acc);
        if (!m) {
            m = new Map();
            this.#unread.set(acc, m);
        }
        return m;
    }

    async #read(acc: string): Promise<void> {
        let chats: ChatEntry[];
        try {
            chats = await this.#store.api.chatList(acc);
        } catch {
            return;
        }
        if (!this.#store.state.accounts.includes(acc)) return;
        const m = new Map<string, number>();
        for (const c of chats) if (typeof c.jid === 'string') m.set(c.jid, chatUnread(c));
        this.#unread.set(acc, m);
        this.#report();
    }

    #report(): void {
        this.#reportSoon.cancel();
        const n = this.total;
        if (n === this.#reported) return;
        this.#reported = n;
        void this.#shell.unread(n).catch(() => undefined);
    }
}

let shellMaker: (() => TrayShell | null) | null = null;

/**
 * Where the tray's shell comes from: `boot.ts` sets the Tauri one on the
 * desktop and nothing elsewhere; a test sets its fake.
 */
export function useTrayShell(make: (() => TrayShell | null) | null): void {
    shellMaker = make;
}

/** The store's tray, or null where there is none (a browser, Android). */
export function trayOf(store: Store): Tray | null {
    const shell = shellMaker;
    if (!shell) return null;
    return store.feature('tray', (s) => {
        const sh = shell();
        return sh ? new Tray(s, sh) : null;
    });
}

/**
 * A tray in memory, for the mock-backed page (`?tray`, boot.ts): the
 * settings kept as the shell keeps them, nothing drawn on a panel.
 */
export function mockTrayShell(supported: boolean): TrayShell {
    const st = { showIcon: true, stayConnected: false };
    const now = (): TrayState => ({ supported, available: supported && st.showIcon, ...st });
    return {
        status: async () => now(),
        set: async (part) => {
            Object.assign(st, Object.fromEntries(Object.entries(part).filter(([, v]) => v !== undefined)));
            return now();
        },
        unread: async () => undefined,
        labels: async () => undefined,
        quit: async () => undefined,
        onHost: () => undefined,
        onStatus: () => undefined,
    };
}

/** The desktop shell's tray commands and events (src-tauri/src/tray.rs). */
export function tauriTrayShell(): TrayShell {
    type Wire = { supported: boolean; available: boolean; show_icon: boolean; stay_connected: boolean; background?: string };
    const read = (w: Wire): TrayState => ({
        supported: !!w.supported,
        available: !!w.available,
        showIcon: !!w.show_icon,
        stayConnected: !!w.stay_connected,
        background: w.background === 'possible' || w.background === 'granted' ? w.background : '',
    });
    const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        const { invoke: call } = await import('@tauri-apps/api/core');
        return call<T>(cmd, args);
    };
    const listen = <T>(event: string, fn: (payload: T) => void) => {
        void import('@tauri-apps/api/event').then(({ listen: on }) => on<T>(event, (e) => fn(e.payload)));
    };
    return {
        status: async () => read(await invoke<Wire>('tray_status')),
        set: async (part) => read(await invoke<Wire>('tray_set', { showIcon: part.showIcon ?? null, stayConnected: part.stayConnected ?? null })),
        unread: (count) => invoke('tray_unread', { count }),
        labels: (labels) => invoke('tray_labels', { labels }),
        quit: () => invoke('app_quit'),
        onHost: (fn) => listen<{ supported: boolean }>('tray://host', (p) => fn(!!p.supported)),
        onStatus: (fn) => listen<{ show: string }>('tray://status', (p) => fn(String(p.show ?? ''))),
        onMenu: (fn) => listen<{ what: string }>('app-menu://pick', (p) => fn(String(p.what ?? ''))),
    };
}
