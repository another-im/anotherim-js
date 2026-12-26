import { androidCallbacks, callShell, type AndroidCallShell } from './android-shell.js';
import { gridKey, groupCallGrid } from './group-call-grid.js';
import { nativeCalls } from './native-calls.js';
import { gridCallTitle } from './ongoing-calls.js';
import type { Store } from './store.js';

/**
 * A group call or a voice channel in the Android app (docs/android-calls.md,
 * "Group calls"). The shell learns that we are in one, and that it is over,
 * from the backend's `groupcall <State>`, and holds the service that keeps
 * its microphone out of sight; the page adds what only it knows or does:
 *
 * - the call's name, for its notice;
 * - our camera off while the app is out of sight, as in a one-to-one call,
 *   and the system's permission asked for before a camera goes on;
 * - the call's screen, when its notice is tapped;
 * - the calls we are in already, read as the page starts: they outlive it
 *   (a page made again after a crash, the lock or a swipe from Recents),
 *   and `<State>` comes only with a change.
 */
export function installGroupCallShell(store: Store, shell: AndroidCallShell | null = callShell()): void {
    if (!shell) return;
    const grid = groupCallGrid(store);
    const named = new Map<string, string>();
    const names = (): void => {
        const keys = grid.keys();
        for (const key of named.keys()) if (!keys.includes(key)) named.delete(key);
        for (const key of keys) {
            const c = grid.call(key)!;
            const name = gridCallTitle(store, c);
            if (named.get(key) === name) continue;
            named.set(key, name);
            shell.groupCallNamed?.(c.acc, c.jid, name);
        }
    };
    grid.subscribe(names);
    // The chat list may come after the call.
    let chats = store.state.chats;
    store.subscribe((s) => {
        if (s.chats === chats) return;
        chats = s.chats;
        names();
    });
    grid.useCameraPermission(() => nativeCalls(store).requestPermissions(true));
    document.addEventListener('visibilitychange', () => grid.setAway(document.visibilityState === 'hidden'));
    androidCallbacks().__anotherGroupCallOpen = (acc, jid) => grid.open(gridKey(acc, jid));
    let read = false;
    const readOnce = (): void => {
        if (read || !store.state.accountsKnown || store.state.storageBlocked) return;
        read = true;
        for (const acc of store.state.accounts) void grid.read(acc);
    };
    store.subscribe(readOnce);
    readOnce();
}
