import type { Store } from './store.js';
import { tags } from './tags.js';
import { tabs } from './tabs.js';
import { canOpenWindows, closeThisWindow, isMainWindow, onWindowGone, openView, thisView } from './windows.js';

/**
 * Docked and undocked windows (after Haiku's Stack & Tile): a window record
 * (state/tags.ts) is a tile of the main window's dock or a window of the
 * desktop of its own, the same record either way, its name, look, filter
 * and pins with it.
 *
 * The main window owns the windows of their own: it opens one for every
 * record out of the dock (at the start too, so they come back as they were
 * left), and a window closed by its title bar goes back to the dock. A
 * window of its own closes itself once its record is docked again (its
 * menu's Dock window), deleted, or the switch is turned off; its title is
 * its record's name.
 *
 * The desktop app's alone: Android has one window, whose dock is the whole
 * story, and a browser has neither (Tags.windowsOffered).
 */
export function useUndocked(store: Store): void {
    const records = tags(store);
    if (!isMainWindow()) {
        const id = thisView();
        if (!id) return;
        let closing = false;
        const watch = () => {
            if (!records.loaded || closing) return;
            const r = records.record(id);
            if (!r || r.docked || !records.enabled) {
                closing = closeThisWindow();
                return;
            }
            const title = `${r.name} — another.im`;
            if (typeof document !== 'undefined' && document.title !== title) document.title = title;
        };
        records.subscribe(watch);
        watch();
        return;
    }
    if (!canOpenWindows()) return;
    /** Record id → its window's label ('' while it opens). */
    const open = new Map<string, string>();
    /**
     * The windows left out of the dock last time wait for the main window
     * to be seen: a start in the background (the tray, the login) brings
     * none up by itself.
     */
    let left: Set<string> | null = null;
    const shown = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const reconcile = () => {
        if (!records.loaded || !records.enabled) return;
        left ??= new Set(records.list.filter((r) => !r.docked).map((r) => r.id));
        for (const r of records.list) {
            if (r.docked || open.has(r.id)) continue;
            if (left.has(r.id) && !shown()) continue;
            left.delete(r.id);
            open.set(r.id, '');
            void openView(r.acc ?? '', r.id).then((label) => {
                if (label) open.set(r.id, label);
                // No window came: the record goes back to the dock rather than wait unseen.
                else {
                    open.delete(r.id);
                    records.setDocked(r.id, true, false);
                }
            });
        }
        for (const id of [...open.keys()]) {
            const r = records.record(id);
            if (!r || r.docked) open.delete(id);
        }
    };
    onWindowGone((label) => {
        const id = [...open].find(([, l]) => l === label)?.[0];
        if (!id) return;
        open.delete(id);
        // Its title bar's close: back into the dock, where it was before.
        if (records.record(id)?.docked === false) records.setDocked(id, true, false);
    });
    records.subscribe(reconcile);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', reconcile);
    reconcile();
}

/** Undock record `id`: a window of its own (the main window opens it). */
export function undock(store: Store, id: string): void {
    tags(store).setDocked(id, false);
}

/** Dock this window's record back into the main window, in front there; this window closes. */
export function dockThisWindow(store: Store): void {
    const id = thisView();
    if (id) tags(store).setDocked(id, true, true);
}

/**
 * New workspace (the list's view menu, the tab bar's "+", Ctrl+N, macOS's
 * Dock menu): the editor for a new record, which opens as a tab with the
 * tab bar on and as a window of its own with it off (views/workspace-editor-sheet.ts).
 * Using a second workspace is using workspaces: the switch turns on with it.
 */
export async function newWindow(store: Store): Promise<void> {
    const records = tags(store);
    if (!records.loaded) await records.refresh();
    if (!records.enabled) await setWorkspaces(store, true);
    store.ui.open('workspace-editor', {});
}

/** The Workspaces switch (Settings): on with the tab bar off, every workspace but the main one comes up as a window of its own. */
export async function setWorkspaces(store: Store, on: boolean): Promise<void> {
    await tags(store).setEnabled(on);
    if (on && !tabs(store).tabsOn) tags(store).dockAll(false, store.state.activeAccount);
}
