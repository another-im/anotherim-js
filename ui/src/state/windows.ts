/**
 * The desktop app's page windows (src-tauri/src/page_window.rs), the
 * page's half. The user, 2026-10-12: 'in "More..." account menu add "New
 * window" that opens new window with same db (i.e. for opening 2
 * accounts)', after upstream tacky's account menu, whose every account has
 * "Open in This Window" and "Open in New Window".
 *
 * Every window is the whole app over the one backend, with its own account
 * in front and its own chat open. The main window is the first; the others
 * are `main-N`, opened with `?window=N&acc=…` in their address, and differ
 * from it in what they leave to it (boot.ts): the notices and their sound,
 * the tray, the push, the delivery check, the idle and XEP-0352 reports, a
 * link the system opened the app with. The backend is unlocked already (it
 * was, to open the window), so a window beside the main one never shows a
 * first-start screen.
 *
 * The backend's events reach every window; a reply reaches the window that
 * asked, by its token: window N numbers its requests from N × 2^40
 * (`firstToken`), the main window from 1 as before, and the shell sends a
 * reply to the window whose block its token is in (page_windows.rs).
 *
 * Desktop only: Android runs one activity, and a browser has tabs.
 */

/** A window's tokens start at its number shifted by this many bits (page_windows.rs TOKEN_SHIFT). */
export const TOKEN_SHIFT = 40;

/** This page's window: its number (0 for the main window) and the account it was opened on. */
export interface PageWindow {
    number: number;
    acc: string;
}

/** The window the address names: `?window=N&acc=…`, N from 2; else the main window. */
export function pageWindow(params: URLSearchParams): PageWindow {
    const n = Number(params.get('window') ?? '0');
    if (!Number.isInteger(n) || n < 2 || n > 8191) return { number: 0, acc: '' };
    return { number: n, acc: params.get('acc') ?? '' };
}

/** Whether the page is a window beside the main one. */
export function secondary(w: PageWindow): boolean {
    return w.number > 0;
}

/** The first request token of window `n`. */
export function firstToken(n: number): number {
    return n > 0 ? n * 2 ** TOKEN_SHIFT : 1;
}

/** What the page asks of the shell: a new window on an account, this window's close, and the other windows' focus. */
export interface WindowShell {
    open(acc: string): Promise<void>;
    /** Close this window, as its title bar's close does (page_window.rs `on_close_requested`). */
    close(): Promise<void>;
    /** Another page window gained or lost the focus (told to the main window). */
    onFocus(fn: (label: string, focused: boolean) => void): void;
}

let shell: WindowShell | null = null;
let self: PageWindow = { number: 0, acc: '' };
const focusedOthers = new Set<string>();

/** The shell's windows, where there are any (the desktop app; a test's fake), and which one this page is. */
export function usePageWindows(s: WindowShell | null, win: PageWindow = { number: 0, acc: '' }): void {
    shell = s;
    self = win;
    focusedOthers.clear();
    s?.onFocus((label, focused) => {
        if (focused) focusedOthers.add(label);
        else focusedOthers.delete(label);
    });
}

/** Whether a new window can be opened here. */
export function canOpenWindows(): boolean {
    return shell !== null;
}

/** Open another window with `acc` in front. */
export function openWindow(acc: string): void {
    void shell?.open(acc).catch((err: unknown) => console.warn('anotherim: the new window did not open', err));
}

/**
 * Ctrl+Q in a window beside the main one (the user, 2026-10-25: "if we
 * have two windows and press ctrl+q -- both closes"): that window closes
 * alone, through the shell's own close, and the others stay. Answers
 * whether it did; in the main window (or with no shell) it does nothing
 * and the caller quits the app as before.
 */
export function closeThisWindow(): boolean {
    if (!shell || !secondary(self)) return false;
    void shell.close().catch((err: unknown) => console.warn('anotherim: the window did not close', err));
    return true;
}

/** Whether another of the app's windows has the focus now: the main window's notices stay down then. */
export function otherWindowFocused(): boolean {
    return focusedOthers.size > 0;
}

/**
 * A stand-in for the mock (`?windows`): the windows asked for are listed in
 * `opened`, none is made. A real second window cannot be had outside the
 * desktop app.
 */
export function mockPageWindows(): WindowShell & { opened: string[]; closed: number } {
    const opened: string[] = [];
    const mock = {
        opened,
        closed: 0,
        open: async (acc: string) => {
            opened.push(acc);
        },
        close: async () => {
            mock.closed++;
        },
        onFocus: () => undefined,
    };
    return mock;
}

/** The desktop shell's windows: `window_open`, the window's own close, and `page-window://focus`. */
export const tauriWindows: WindowShell = {
    async open(acc) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('window_open', { acc });
    },
    async close() {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().close();
    },
    onFocus(fn) {
        void import('@tauri-apps/api/event').then(({ listen }) =>
            listen<{ label: string; focused: boolean }>('page-window://focus', (e) => fn(e.payload.label, e.payload.focused)),
        );
    },
};
