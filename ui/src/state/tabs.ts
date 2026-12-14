import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { tags } from './tags.js';
import { asWorkspace, workspaces, type Workspace } from './workspaces.js';
import { accountLabel } from './account-color.js';
import { normJid } from './tag-filter.js';
import { canOpenWindows, closeThisWindow, isMainWindow, onWindowGone, openView, thisAccount, thisView } from './windows.js';

/*
 * Tabs, workspaces and accounts side by side (the owner, 2026-12-14):
 * three switches of Settings, Display, each this device's.
 *
 * - Show a tab bar (TABS, on by default): the main window's tabs are the
 *   docked workspaces (state/tags.ts) and, with accounts side by side, one
 *   tab per account. Off, every workspace but the main one is a window of
 *   its own (state/undocked.ts), and an account can be opened in one.
 *   Android and a browser have one window: there the bar is always the way.
 * - Workspaces: the records' own switch (Tags.enabled).
 * - Accounts side by side (SIDE_BY_SIDE, off by default): a tab per
 *   account, or with the bar off an account in a window of its own.
 *
 * The bar is drawn only with two tabs or more (views/workspace-rail.ts).
 * An account's tab is no record: a Workspace made here that takes the
 * account's chats alone (`acc:<jid>`), its pins the account's own. Which
 * tabs are closed, their order, the account tab in front and the accounts
 * open in windows of their own are kept in TAB_STATE, never synced.
 */

/** `0` turns the tab bar off (each would-be tab a window of its own); on otherwise. */
export const TABS = 'ui_tabs';
/** `1`: every account side by side, a tab or a window of its own each. */
export const SIDE_BY_SIDE = 'accounts_side_by_side';
/** This device's tabs: `{order, closed, front, windows}` (JSON). */
export const TAB_STATE = 'tabs_state';

const PREFIX = 'acc:';

interface TabState {
    /** The tabs' ids in the order the user put them; any other after them. */
    order: string[];
    /** Tabs closed (middle-click, Close tab); back when picked again. */
    closed: string[];
    /** The account tab in front, '' when a workspace's is. */
    front: string;
    /** The accounts open in windows of their own (the bar off). */
    windows: string[];
}

export function accountTabId(acc: string): string {
    return PREFIX + normJid(acc);
}

/** Whether `w` is an account's tab (no record behind it). */
export function isAccountTab(w: { id: string } | null | undefined): boolean {
    return !!w && w.id.startsWith(PREFIX);
}

function parse(raw: string): TabState {
    const s: TabState = { order: [], closed: [], front: '', windows: [] };
    try {
        const v = JSON.parse(raw || '{}') as Partial<TabState>;
        const strs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
        s.order = strs(v.order);
        s.closed = strs(v.closed);
        s.windows = strs(v.windows);
        s.front = typeof v.front === 'string' ? v.front : '';
    } catch {
        /* a broken value: the defaults */
    }
    return s;
}

export class Tabs extends Observable {
    #store: Store;
    #state: TabState;
    #accTabs: { accounts: readonly string[]; names: string; list: Workspace[] } | null = null;
    #active: string;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#state = parse(store.settings.get(TAB_STATE));
        this.#active = store.state.activeAccount;
        store.settings.subscribe((key, value) => {
            if (key === TAB_STATE) this.#state = parse(value);
            if (key === TABS || key === SIDE_BY_SIDE || key === TAB_STATE) this.changed();
        });
        store.subscribe(() => {
            const acc = store.state.activeAccount;
            if (acc === this.#active) return;
            this.#active = acc;
            // An account picked in the drawer: its tab, back if it was closed, in front if an account's was.
            const id = acc ? accountTabId(acc) : '';
            if (!id || !this.sideBySide) return;
            const closed = this.#state.closed.filter((x) => x !== id);
            const front = this.#state.front ? id : '';
            if (closed.length !== this.#state.closed.length || front !== this.#state.front) this.#save({ ...this.#state, closed, front });
            else this.changed();
        });
    }

    /** Show a tab bar: as set, on by default; always where there is one window (a phone, a browser). */
    get tabsOn(): boolean {
        return !canOpenWindows() || this.#store.settings.get(TABS, '1') !== '0';
    }

    get sideBySide(): boolean {
        return this.#store.settings.get(SIDE_BY_SIDE, '0') === '1';
    }

    setTabsOn(on: boolean): void {
        this.#store.settings.set(TABS, on ? '1' : '0');
        // The workspaces follow: tabs of the main window, or windows of their own.
        if (tags(this.#store).enabled && canOpenWindows()) tags(this.#store).dockAll(on, this.#store.state.activeAccount);
    }

    setSideBySide(on: boolean): void {
        this.#store.settings.set(SIDE_BY_SIDE, on ? '1' : '0');
    }

    /** The accounts' own tabs, while side by side. */
    #accountTabs(): Workspace[] {
        if (!this.sideBySide) return [];
        const accounts = this.#store.state.accounts;
        const names = accounts.map((a) => accountLabel(this.#store, a)).join('\n');
        const m = this.#accTabs;
        if (m && m.accounts === accounts && m.names === names) return m.list;
        const list = accounts.map((a) => accountTab(this.#store, a));
        this.#accTabs = { accounts, names, list };
        return list;
    }

    /** Every tab there could be, open or closed, in this device's order. */
    get all(): Workspace[] {
        const ws = workspaces(this.#store);
        const base = [...(ws.enabled ? ws.tiles : []), ...this.#accountTabs()];
        const at = new Map(this.#state.order.map((id, i) => [id, i]));
        return base.map((w, i) => ({ w, k: at.get(w.id) ?? at.size + i })).sort((a, b) => a.k - b.k).map((x) => x.w);
    }

    /** The open tabs. */
    get list(): Workspace[] {
        const closed = new Set(this.#state.closed);
        const all = this.all;
        const open = all.filter((w) => !closed.has(w.id));
        return open.length ? open : all.slice(0, 1);
    }

    /** The closed tabs (the list's menu, Closed tabs ›). */
    get closed(): Workspace[] {
        const open = new Set(this.list.map((w) => w.id));
        return this.all.filter((w) => !open.has(w.id));
    }

    /** The bar: the main window's, with the switch on and two tabs or more. */
    get shown(): boolean {
        return isMainWindow() && this.tabsOn && this.list.length > 1;
    }

    /**
     * The account tab in front, for state/workspaces.ts `current`: in an
     * account's own window that account's; in the main window the one
     * picked, or with no workspace tab the account in front's.
     */
    accountInFront(): Workspace | null {
        if (!isMainWindow()) {
            const acc = !thisView() ? thisAccount() : '';
            return acc ? accountTab(this.#store, acc) : null;
        }
        if (!this.sideBySide || !this.tabsOn) return null;
        const accs = this.#accountTabs();
        const front = this.#state.front;
        if (front) return accs.find((w) => w.id === front) ?? null;
        if (workspaces(this.#store).enabled) return null;
        const active = this.#store.state.activeAccount;
        return accs.find((w) => w.id === (active ? accountTabId(active) : '')) ?? null;
    }

    /** The tab in front's id. */
    get front(): string {
        return workspaces(this.#store).current?.id ?? '';
    }

    /** Put tab `id` in front (back in the bar if it was closed). */
    select(id: string): void {
        const closed = this.#state.closed.filter((x) => x !== id);
        if (id.startsWith(PREFIX)) {
            const acc = this.#store.state.accounts.find((a) => accountTabId(a) === id);
            if (!acc) return;
            this.#active = acc;
            this.#save({ ...this.#state, closed, front: id });
            this.#store.selectAccount(acc);
            return;
        }
        this.#save({ ...this.#state, closed, front: '' });
        workspaces(this.#store).select(id);
    }

    /** Close tab `id`: out of the bar until picked again; the last one stays. An account's stays signed in. */
    close(id: string): void {
        const list = this.list;
        const at = list.findIndex((w) => w.id === id);
        if (at < 0 || list.length < 2) return;
        if (this.front === id) this.select(list[at + 1 < list.length ? at + 1 : at - 1]!.id);
        this.#save({ ...this.#state, closed: [...this.#state.closed.filter((x) => x !== id), id] });
    }

    /** Move tab `id` to place `to` among the open tabs. */
    move(id: string, to: number): void {
        const ids = this.all.map((w) => w.id);
        const open = this.list.map((w) => w.id).filter((x) => x !== id);
        if (open.length === this.list.length) return;
        const before = open[Math.max(0, Math.min(to, open.length))];
        const rest = ids.filter((x) => x !== id);
        rest.splice(before ? rest.indexOf(before) : rest.length, 0, id);
        this.#save({ ...this.#state, order: rest });
    }

    /** The tab `by` places from the one in front, round the ends (Ctrl+Tab); false without the bar. */
    step(by: number): boolean {
        const list = this.list;
        if (!this.shown) return false;
        const at = list.findIndex((w) => w.id === this.front);
        this.select(list[(at + by + list.length) % list.length]!.id);
        return true;
    }

    /** The `n`th tab, from 0 (Ctrl+1…9); false without the bar or such a tab. */
    nth(n: number): boolean {
        const w = this.list[n];
        if (!this.shown || !w) return false;
        this.select(w.id);
        return true;
    }

    /** An account's window of its own (side by side, the bar off); one per account. */
    openAccountWindow(acc: string): void {
        if (!canOpenWindows()) return;
        const windows = [...this.#state.windows.filter((x) => normJid(x) !== normJid(acc)), acc];
        this.#save({ ...this.#state, windows });
    }

    /** The accounts with a window of their own, as kept. */
    get windows(): readonly string[] {
        return this.#state.windows;
    }

    /** An account's window went (its title bar's close, or the switches changed). */
    windowGone(acc: string): void {
        const windows = this.#state.windows.filter((x) => normJid(x) !== normJid(acc));
        if (windows.length !== this.#state.windows.length) this.#save({ ...this.#state, windows });
    }

    #save(next: TabState): void {
        this.#state = next;
        this.#store.settings.set(TAB_STATE, JSON.stringify(next));
        this.changed();
    }
}

/** An account's tab: its chats alone, drawn with its picture and name. */
export function accountTab(store: Store, acc: string): Workspace {
    const jid = normJid(acc);
    return asWorkspace({ id: PREFIX + jid, name: accountLabel(store, acc), filter: { auto: `account ${jid}`, accounts: [jid] } });
}

export function tabs(store: Store): Tabs {
    return store.feature('tabs', (s) => new Tabs(s));
}

/**
 * The accounts' windows of their own (side by side with the bar off): the
 * main window opens one for every account kept open, at the start too, and
 * forgets one closed by its title bar; such a window closes itself once
 * the switches no longer have it. The desktop app's alone.
 */
export function useAccountWindows(store: Store): void {
    const t = tabs(store);
    const wanted = () => t.sideBySide && !t.tabsOn;
    if (!isMainWindow()) {
        if (!thisAccount()) return;
        let closing = false;
        const watch = () => {
            if (!closing && !wanted()) closing = closeThisWindow();
        };
        t.subscribe(watch);
        // The switches as kept, read before judging.
        whenRead(store, watch);
        return;
    }
    if (!canOpenWindows()) return;
    const open = new Map<string, string>();
    let read = false;
    const reconcile = () => {
        if (!read || !wanted()) return;
        for (const acc of t.windows) {
            const k = normJid(acc);
            if (open.has(k) || !store.state.accounts.some((a) => normJid(a) === k)) continue;
            open.set(k, '');
            void openView(acc, '').then((label) => {
                if (label) open.set(k, label);
                else {
                    open.delete(k);
                    t.windowGone(acc);
                }
            });
        }
    };
    onWindowGone((label) => {
        const k = [...open].find(([, l]) => l === label)?.[0];
        if (!k) return;
        open.delete(k);
        if (wanted()) t.windowGone(k);
    });
    t.subscribe(reconcile);
    store.subscribe(reconcile);
    whenRead(store, () => {
        read = true;
        reconcile();
    });
}

/** `fn` once the store is open and this device's tab settings are read. */
function whenRead(store: Store, fn: () => void): void {
    const off = onStoreOpen((s) => {
        if (s !== store) return;
        queueMicrotask(() => off());
        void s.settings
            .load([TABS, SIDE_BY_SIDE, TAB_STATE])
            .catch(() => undefined)
            .then(fn);
    });
}

// This device's tab settings, read as the store opens (the bar is drawn from them).
onStoreOpen((store) => void store.settings.load([TABS, SIDE_BY_SIDE, TAB_STATE]).catch(() => undefined));
