import './views/sheets/xml-console.js';
import type { AimXmlConsole } from './views/sheets/xml-console.js';
import type { ConsoleSource } from './state/xml-console.js';
import { BridgeSource, TauriConsoleSource, channelName, consoleTitle, keepSize } from './state/xml-console-window.js';
import { THEME_KEY, reloadTheme } from './state/theme.js';
import { ACCENT_AUTO_KEY, ACCENT_CUSTOM_KEY, ACCENT_KEY, reloadAccent } from './state/accent.js';
import { tauriConsoleWindowShell, useWindowShell } from './state/window-frame.js';
import { installWindowFrame } from './views/window-controls.js';
import { installEmptySpace } from './views/empty-space.js';
import { androidShell } from './state/android-shell.js';

/**
 * The XML console's own window (`?view=xml-console&acc=...`, opened by
 * `state/xml-console-window.ts`): this page draws the console and nothing
 * else -- no backend, no store, no service worker. `main.ts` has put the
 * theme and accent, the scale and the language in force, as for the whole app, and
 * hands over to this module instead of `boot.ts`.
 *
 * Its traffic comes from the shell in the desktop app (a channel the shell
 * attaches the account's console to) and from the window that opened it in
 * a browser (a BroadcastChannel, `ch=`). The console is turned on when the
 * element is put up and off when the page goes.
 *
 * In the desktop app the window is framed as the main window is
 * (src-tauri/src/window_frame.rs): on Linux it has no window manager's
 * frame, and the console's own bar, in the app's theme, is its title bar,
 * with the window's title, the window buttons and the resize edges
 * (`state/window-frame.ts`, `views/window-controls.ts`); on macOS that bar
 * lies under the overlay's traffic lights.
 */

/** The account and the browser's channel id, when this page is a console window. */
export function consoleWindowParams(search: string): { acc: string; ch: string } | null {
    const q = new URLSearchParams(search);
    if (q.get('view') !== 'xml-console') return null;
    return { acc: q.get('acc') ?? '', ch: q.get('ch') ?? '' };
}

/** The source this window gets its traffic from. */
export function consoleSource(params: { ch: string }, tauri: boolean): ConsoleSource {
    if (tauri) return new TauriConsoleSource();
    return new BridgeSource(new BroadcastChannel(channelName(params.ch)));
}

/**
 * Put the console up as the page: titled, its console on, and off again
 * when the page goes (the element taken down turns it off). Its size is
 * kept for the next window. The theme and the accent follow a change in the main
 * window, which shares this storage.
 */
export function mountConsoleWindow(acc: string, source: ConsoleSource, win: Window = window): AimXmlConsole {
    const doc = win.document;
    doc.title = consoleTitle(acc);
    const el = doc.createElement('aim-xml-console');
    el.windowed = true;
    el.acc = acc;
    el.heading = doc.title;
    el.source = source;
    doc.body.textContent = '';
    doc.body.append(el);
    // The resize edges and the drag listeners, where the page draws the
    // title bar (a no-op without a window shell: a browser popup).
    installWindowFrame(doc);
    win.addEventListener('pagehide', () => el.remove());
    let timer: ReturnType<typeof setTimeout> | undefined;
    win.addEventListener('resize', () => {
        clearTimeout(timer);
        timer = setTimeout(() => keepSize(win.innerWidth, win.innerHeight), 400);
    });
    win.addEventListener('storage', (e: StorageEvent) => {
        if (e.key === THEME_KEY) reloadTheme();
        if (e.key === ACCENT_KEY || e.key === ACCENT_AUTO_KEY || e.key === ACCENT_CUSTOM_KEY) reloadAccent();
    });
    return el;
}

export function startConsoleWindow(): void {
    const params = consoleWindowParams(location.search);
    if (!params) return;
    const tauri = '__TAURI_INTERNALS__' in globalThis;
    if (tauri) useWindowShell(() => tauriConsoleWindowShell());
    // No webview menu outside a text field here either (views/empty-space.ts).
    installEmptySpace(document, { shell: tauri, desktop: tauri && !androidShell(), dev: import.meta.env.DEV });
    mountConsoleWindow(params.acc, consoleSource(params, tauri));
}
