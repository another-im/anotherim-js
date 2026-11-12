import { Observable } from './observable.js';

/**
 * The desktop window as its shell sees it: minimised, and whether it has the
 * keyboard (Tauri's own focus events and `isMinimized`). The page's word
 * alone is not enough there: WebKitGTK keeps `document.visibilityState`
 * "visible" in a minimised window (Wayland tells a client nothing of it),
 * and its `document.hasFocus()` and focus events are not to be relied on
 * either way (chat-screen.ts's `#touched`), so a chat left open in a
 * minimised window still read as looked at: libtacky read it and put up no
 * notice for it (interop #34 B8-2, on all three servers).
 *
 * `away()` is true while the shell says the window is minimised or does not
 * have the focus; while it has said nothing (a browser, Android, a shell
 * still answering) it is false, and the page's own word stands.
 */
export interface WindowAttentionShell {
    isMinimized(): Promise<boolean>;
    isFocused(): Promise<boolean>;
    /** Calls `fn` with the window's focus each time it changes. */
    onFocusChanged(fn: (focused: boolean) => void): void;
    /** The window was resized, minimised or brought back. */
    onResized(fn: () => void): void;
}

export class WindowAttention extends Observable {
    #minimized = false;
    /** The shell's word on the focus, null before it said any. */
    #focused: boolean | null = null;
    #shell: WindowAttentionShell | null = null;

    /** Listen to the shell's window (once; a second call is ignored). */
    install(shell: WindowAttentionShell): void {
        if (this.#shell) return;
        this.#shell = shell;
        shell.onFocusChanged((focused) => {
            this.#set(this.#minimized, focused);
            void this.#readMinimized();
        });
        shell.onResized(() => void this.#readMinimized());
        void (async () => {
            const [minimized, focused] = await Promise.all([
                shell.isMinimized().catch(() => false),
                shell.isFocused().catch(() => null),
            ]);
            // A focus event heard meanwhile is newer than this answer.
            this.#set(minimized, this.#focused ?? focused);
        })();
    }

    async #readMinimized(): Promise<void> {
        const shell = this.#shell;
        if (!shell) return;
        const minimized = await shell.isMinimized().catch(() => this.#minimized);
        this.#set(minimized, this.#focused);
    }

    #set(minimized: boolean, focused: boolean | null): void {
        if (minimized === this.#minimized && focused === this.#focused) return;
        this.#minimized = minimized;
        this.#focused = focused;
        this.changed();
    }

    /** Whether the shell says nobody is looking at the window: minimised, or without the focus. */
    away(): boolean {
        return this.#minimized || this.#focused === false;
    }
}

/** The one window's attention, shared by the chat screen and the notices. */
export const windowAttention = new WindowAttention();

/** The desktop shell's window (Tauri's window API, core:window:default and core:event:default). */
export function tauriAttentionShell(): WindowAttentionShell {
    const win = async () => (await import('@tauri-apps/api/window')).getCurrentWindow();
    return {
        isMinimized: async () => (await win()).isMinimized(),
        isFocused: async () => (await win()).isFocused(),
        // A shell with no window to listen to (a test's stand-in) says nothing: away() stays false.
        onFocusChanged: (fn) =>
            void win()
                .then((w) => w.onFocusChanged(({ payload }) => fn(!!payload)))
                .catch(() => undefined),
        onResized: (fn) =>
            void win()
                .then((w) => w.onResized(() => fn()))
                .catch(() => undefined),
    };
}
