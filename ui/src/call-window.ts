import { Backend } from './protocol/backend.js';
import { TauriTransport } from './protocol/tauri-transport.js';
import { Store } from './state/store.js';
import { reloadOnMainClose } from './state/device-lock.js';
import { firstToken, pageWindow } from './state/windows.js';
import { CallWindowPage, tauriCallGuest, type CallWindowGuestShell } from './state/call-window.js';
import { useAvatars, useNetworkBadges } from './views/avatar.js';
import { networkBadges } from './state/network-badge.js';
import { useTints } from './views/tint.js';
import { installEmptySpace } from './views/empty-space.js';
import { installNoZoom } from './views/no-zoom.js';
import { THEME_KEY, reloadTheme } from './state/theme.js';
import { ACCENT_AUTO_KEY, ACCENT_CUSTOM_KEY, ACCENT_KEY, reloadAccent } from './state/accent.js';
import { tauriConsoleWindowShell, useWindowShell } from './state/window-frame.js';
import { installWindowFrame } from './views/window-controls.js';
import './views/call-window-view.js';

/**
 * The call's own window on the desktop (`?view=call&window=N&acc=…&call=…`,
 * opened by the main window, state/call-window.ts and
 * src-tauri/src/call_window.rs): `main.ts` has put the theme, the accent,
 * the scale and the language in force, as for the whole app, and hands
 * over to this module instead of `boot.ts`.
 *
 * It is a page window over the same backend, as `main-N` is: its own block
 * of request tokens (`window=N`), its own store for what it reads itself --
 * the accounts, the names and pictures, the devices, the statistics -- but
 * none of the main window's duties (no notices, tray, push, network watch,
 * idle or XEP-0352 reports), and its calls mirrored from the main window,
 * whose `Calls` keeps them (`Store.mirrorCalls`). The backend's engine is
 * the native one, so no media is started in this page at all: it draws the
 * frames the shell serves it.
 *
 * On Linux the window has no window manager's frame (src-tauri/src/
 * window_frame.rs `dress_call`, from the main window's "Use the system
 * title bar"), and the call page's own bar is its title bar, in the app's
 * theme rather than GTK's, as the XML console window's is: the window's
 * title, its buttons and the resize edges (`state/window-frame.ts`,
 * `views/window-controls.ts`). Elsewhere the system's title bar stays.
 */
export async function startCallWindow(shell: CallWindowGuestShell = tauriCallGuest()): Promise<void> {
    const params = new URLSearchParams(location.search);
    const win = pageWindow(params);
    const backend = new Backend(new TauriTransport(), { firstToken: firstToken(win.number) });
    const store = new Store(backend);
    // The chats and the roster this store loads go with the main tier.
    reloadOnMainClose(store);
    useAvatars(store.avatars);
    useNetworkBadges(networkBadges(store));
    useTints(store.colors);
    installEmptySpace(document, { shell: true, desktop: true, dev: import.meta.env.DEV });
    installNoZoom(window);
    // The window's own shell, for its title bar where the page draws it;
    // the resize edges and the drag listeners beside the body.
    useWindowShell(() => tauriConsoleWindowShell());
    installWindowFrame(document);
    const page = new CallWindowPage(store, shell);
    const el = document.createElement('aim-call-window');
    el.store = store;
    el.page = page;
    document.body.textContent = '';
    document.body.append(el);
    // The theme and the accent follow a change in the main window, which
    // shares this storage.
    window.addEventListener('storage', (e: StorageEvent) => {
        if (e.key === THEME_KEY) reloadTheme();
        if (e.key === ACCENT_KEY || e.key === ACCENT_AUTO_KEY || e.key === ACCENT_CUSTOM_KEY) reloadAccent();
    });
    await page.start();
    await backend.start();
    await store.begin(win.acc || params.get('acc') || '');
}
