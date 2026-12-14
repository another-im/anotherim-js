import { Observable } from './observable.js';

/**
 * The desktop window as its shell sees it: minimised, and whether it has the
 * keyboard (Tauri's own focus events and `isMinimized`). The page's word
 * alone is not enough there: WebKitGTK keeps `document.visibilityState`
 * "visible" in a minimised window (Wayland tells a client nothing of it),
 * and its `document.hasFocus()` and focus events are not to be relied on
 * either way (chat-screen.ts's `#touched`), so a chat left open in a
 * minimised window would still read as looked at: libtacky would read it
 * and put up no notice for it.
 *
 * `away()` is true while the shell says the window is minimised or does not
 * have the focus; while it has said nothing (a browser, Android, a shell
 * still answering) it is false, and the page's own word stands.
 *
 * The focus gone to the app's own Save or file dialog, or to another of its
 * windows that is no page of its own (a call's, the XML console's), is not
 * away: the user is still with us, and a notice for the chat open behind
 * the dialog was noise (review r12 L5). `withOwn()` says the focus is there,
 * which counts as this window's own. Another page window (the main window,
 * a window beside it, an undocked workspace: `main`, `main-N`) is a window
 * with a chat list and a chat of its own, and its focus is never this one's:
 * a window behind it whose chat counted as looked at read that chat as its
 * messages came, unseen, and the read went to every device of the account,
 * withdrawing the phone's notice (the owner's laptop, 2026-12-14).
 * Minimised, or the focus in another app or another page window, is away
 * whatever else.
 */
export interface WindowAttentionShell {
    isMinimized(): Promise<boolean>;
    isFocused(): Promise<boolean>;
    /** Calls `fn` with the window's focus each time it changes. */
    onFocusChanged(fn: (focused: boolean) => void): void;
    /** The window was resized, minimised or brought back. */
    onResized(fn: () => void): void;
    /**
     * Whether another of the app's windows has the focus now, and from now on
     * `fn` on each change of their focus (asked again on each focus change of
     * this one, so a window made since is heard too).
     */
    othersFocused?(fn: () => void): Promise<boolean>;
}

export class WindowAttention extends Observable {
    #minimized = false;
    /** The shell's word on the focus, null before it said any. */
    #focused: boolean | null = null;
    #shell: WindowAttentionShell | null = null;
    /** Another of the app's windows has the focus, as the shell last said. */
    #othersFocused = false;
    /** The app's own dialogs up now (`ownDialog`). */
    #dialogs = 0;
    /** A file chooser opened from the page, up until this window has the focus again. */
    #chooser = false;

    /**
     * Listen to the shell's window (once; a second call is ignored), and to
     * `doc`'s presses on a file field, whose chooser takes the focus.
     */
    install(shell: WindowAttentionShell, doc: Pick<Document, 'addEventListener'> | undefined = globalThis.document): void {
        if (this.#shell) return;
        this.#shell = shell;
        shell.onFocusChanged((focused) => {
            if (focused) this.#chooser = false;
            this.#set(this.#minimized, focused);
            void this.#readMinimized();
            void this.#readOthers();
        });
        doc?.addEventListener(
            'click',
            (e) => {
                const el = e.composedPath()[0];
                if (!(el instanceof HTMLInputElement) || el.type !== 'file' || el.disabled) return;
                this.#chooser = true;
                // Closed: a file picked, or cancelled (WebKit and Chromium say so on the field).
                const done = () => {
                    el.removeEventListener('change', done);
                    el.removeEventListener('cancel', done);
                    if (!this.#chooser) return;
                    this.#chooser = false;
                    this.changed();
                };
                el.addEventListener('change', done);
                el.addEventListener('cancel', done);
            },
            true,
        );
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

    async #readOthers(): Promise<void> {
        const shell = this.#shell;
        if (!shell?.othersFocused) return;
        const now = await shell.othersFocused(() => void this.#readOthers()).catch(() => false);
        if (now === this.#othersFocused) return;
        this.#othersFocused = now;
        this.changed();
    }

    /**
     * `work` opens one of the app's own dialogs (the shell's Save dialog):
     * while it lasts, the focus it takes is not away.
     */
    async ownDialog<T>(work: Promise<T>): Promise<T> {
        this.#dialogs++;
        this.changed();
        try {
            return await work;
        } finally {
            this.#dialogs--;
            this.changed();
        }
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

    /** Whether the shell says nobody is looking at the window: minimised, or the focus in another app. */
    away(): boolean {
        return this.#minimized || (this.#focused === false && !this.#elsewhereOwn());
    }

    /** Whether the app's own dialog is up or another of its windows has the focus, this one not minimised: as good as this window's focus. */
    withOwn(): boolean {
        return !this.#minimized && this.#elsewhereOwn();
    }

    #elsewhereOwn(): boolean {
        return this.#dialogs > 0 || this.#chooser || this.#othersFocused;
    }
}

/**
 * Whether a window's label is a page window's (src-tauri/src/page_windows.rs
 * `number_of`): the main window, `main`, or one beside it, `main-N` from 2.
 */
export function isPageLabel(label: string): boolean {
    if (label === 'main') return true;
    const m = /^main-([1-9][0-9]*)$/.exec(label);
    return !!m && Number(m[1]) >= 2;
}

/** The one window's attention, shared by the chat screen and the notices. */
export const windowAttention = new WindowAttention();

/** The desktop shell's window (Tauri's window API, core:window:default and core:event:default). */
export function tauriAttentionShell(): WindowAttentionShell {
    /** The other windows whose focus is listened to already. */
    const heard = new Set<string>();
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
        othersFocused: async (fn) => {
            const { getAllWindows, getCurrentWindow } = await import('@tauri-apps/api/window');
            const me = getCurrentWindow().label;
            // A page window's focus is its own chat's, never this one's (isPageLabel).
            const others = (await getAllWindows()).filter((w) => w.label !== me && !isPageLabel(w.label));
            for (const w of others) {
                if (heard.has(w.label)) continue;
                heard.add(w.label);
                void w.onFocusChanged(() => fn()).catch(() => heard.delete(w.label));
            }
            const focused = await Promise.all(others.map((w) => w.isFocused().catch(() => false)));
            return focused.some(Boolean);
        },
    };
}
