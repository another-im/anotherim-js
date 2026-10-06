import type { Store } from './store.js';
import type { ChatEntry } from '../protocol/model.js';
import { Observable } from './observable.js';
import { isMuted } from './mute.js';
import { accountsState } from './accounts.js';
import { ownPresence } from './own-presence.js';
import { t } from '../i18n/index.js';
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
 * - "Close to tray" for Preferences, offered only while the shell says a
 *   tray host shows the icon (`available`), which it says again when a host
 *   comes or goes;
 * - Quit (Ctrl+Q, `views/tray-keys.ts`), which the shell does.
 *
 * Desktop only: Android's shell has no tray and the browser no shell, so
 * `trayOf` is null there and nothing here runs.
 */

/** What the page asks of the shell; the Tauri commands, or a test's fake. */
export interface TrayShell {
    status(): Promise<{ available: boolean; closeToTray: boolean }>;
    setCloseToTray(on: boolean): Promise<{ available: boolean; closeToTray: boolean }>;
    unread(count: number): Promise<void>;
    labels(words: TrayLabels): Promise<void>;
    quit(): Promise<void>;
    /** A tray host came or went. */
    onHost(fn: (available: boolean) => void): void;
    /** A status picked in the tray's submenu. */
    onStatus(fn: (show: string) => void): void;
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
    #available = false;
    #closeToTray = false;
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
        shell.onHost((available) => {
            this.#available = available;
            this.changed();
        });
        shell.onStatus((show) => {
            if ((STATUSES as readonly string[]).includes(show)) void this.setStatus(show as TrayStatus);
        });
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

    /** Whether a tray shows the icon, so "Close to tray" can be offered. */
    get available(): boolean {
        return this.#available;
    }

    get closeToTray(): boolean {
        return this.#closeToTray;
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
            const s = await this.#shell.status();
            this.#available = s.available;
            this.#closeToTray = s.closeToTray;
            this.#known = true;
        } catch {
            this.#available = false;
        }
        this.changed();
    }

    async setCloseToTray(on: boolean): Promise<void> {
        const s = await this.#shell.setCloseToTray(on);
        this.#available = s.available;
        this.#closeToTray = s.closeToTray;
        this.changed();
    }

    quit(): Promise<void> {
        return this.#shell.quit();
    }

    /**
     * The tray's Status submenu. Offline disables every enabled account and
     * remembers which; any other status enables those again first, then sets
     * every account's show, each keeping its own status text.
     */
    async setStatus(show: TrayStatus): Promise<void> {
        const accounts = accountsState(this.#store);
        const all = this.#store.state.accounts;
        if (show === 'offline') {
            const taken = all.filter((acc) => accounts.enabled(acc));
            const before = this.#takenOffline();
            this.#remember([...new Set([...before, ...taken])]);
            for (const acc of taken) accounts.disable(acc);
            return;
        }
        for (const acc of this.#takenOffline()) if (all.includes(acc) && !accounts.enabled(acc)) accounts.enable(acc);
        this.#remember([]);
        const own = ownPresence(this.#store);
        await Promise.all(
            all.map((acc) =>
                own.set(acc, show, own.of(acc).status).catch((err: unknown) => console.warn(`anotherim: the tray could not set ${acc}'s status`, err)),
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

/** The desktop shell's tray commands and events (src-tauri/src/tray.rs). */
export function tauriTrayShell(): TrayShell {
    type Wire = { available: boolean; close_to_tray: boolean };
    const read = (w: Wire) => ({ available: !!w.available, closeToTray: !!w.close_to_tray });
    const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        const { invoke: call } = await import('@tauri-apps/api/core');
        return call<T>(cmd, args);
    };
    const listen = <T>(event: string, fn: (payload: T) => void) => {
        void import('@tauri-apps/api/event').then(({ listen: on }) => on<T>(event, (e) => fn(e.payload)));
    };
    return {
        status: async () => read(await invoke<Wire>('tray_status')),
        setCloseToTray: async (on) => read(await invoke<Wire>('tray_set', { closeToTray: on })),
        unread: (count) => invoke('tray_unread', { count }),
        labels: (labels) => invoke('tray_labels', { labels }),
        quit: () => invoke('app_quit'),
        onHost: (fn) => listen<{ available: boolean }>('tray://host', (p) => fn(!!p.available)),
        onStatus: (fn) => listen<{ show: string }>('tray://status', (p) => fn(String(p.show ?? ''))),
    };
}
