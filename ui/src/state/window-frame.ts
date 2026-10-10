import { Observable } from './observable.js';

/**
 * The desktop window's own title bar on Linux (src-tauri/src/window_frame.rs),
 * the page's half.
 *
 * Where the shell has taken the window manager's frame off (client-side
 * decorations: Linux, unless "Use the system title bar" is on), the page's
 * header bars are the title bar: their empty space moves the window
 * (`views/window-drag.ts`), a double-click on it does what the desktop says,
 * and the window buttons are drawn at their ends (`views/window-controls.ts`)
 * in the desktop's order and on its side. Close is the window's own close,
 * which the shell hears as the window manager's close, so close to tray and
 * keep running in the background apply to it as they do to that one.
 *
 * Nowhere else: in a browser tab, on Android, on Windows and macOS there is
 * no shell to ask, or it answers `available: false`, and nothing here draws.
 */

export type WindowButton = 'minimize' | 'maximize' | 'close';

/** The buttons at the start (left, in a left-to-right page) and at the end. */
export interface ButtonLayout {
    start: WindowButton[];
    end: WindowButton[];
}

export type ResizeDirection = 'East' | 'North' | 'NorthEast' | 'NorthWest' | 'South' | 'SouthEast' | 'SouthWest' | 'West';

/** GNOME's `action-double-click-titlebar`, as far as the page acts on it. */
export type DoubleClickAction = 'toggle-maximize' | 'minimize' | 'none';

/** When the desktop says nothing: three buttons at the right. */
export const DEFAULT_BUTTON_LAYOUT = ':minimize,maximize,close';

const BUTTONS: readonly WindowButton[] = ['minimize', 'maximize', 'close'];

/**
 * GNOME's `button-layout` (`org.gnome.desktop.wm.preferences`), as GTK reads
 * it: the names left of the colon at the start, right of it at the end; with
 * no colon every name is at the start. Names the page draws no button for
 * (`appmenu`, `icon`, `menu`, `spacer`) are passed over, and a button named
 * twice is drawn once, where it is named first.
 */
export function parseButtonLayout(raw: string): ButtonLayout {
    const [left = '', right = ''] = String(raw ?? '').split(':', 2);
    const seen = new Set<WindowButton>();
    const side = (part: string): WindowButton[] => {
        const out: WindowButton[] = [];
        for (const word of part.split(',')) {
            const name = word.trim() as WindowButton;
            if (!BUTTONS.includes(name) || seen.has(name)) continue;
            seen.add(name);
            out.push(name);
        }
        return out;
    };
    const start = side(left);
    return { start, end: side(right) };
}

/** What a double-click on the title bar does; GNOME's other words as maximise or nothing. */
export function doubleClickAction(raw: string): DoubleClickAction {
    switch (raw) {
        case 'minimize':
            return 'minimize';
        case 'none':
        case 'lower':
        case 'menu':
            return 'none';
        default:
            return 'toggle-maximize';
    }
}

export interface FrameStatus {
    /** The setting exists here (Linux). */
    available: boolean;
    /** The page draws the title bar now. */
    csd: boolean;
    systemTitleBar: boolean;
}

/** What the page asks of the shell and the window; the Tauri commands, or a test's fake. */
export interface WindowShell {
    status(): Promise<FrameStatus>;
    /** The desktop's `button-layout` and `action-double-click-titlebar`, read through the portal. */
    desktop(): Promise<{ buttonLayout: string; doubleClick: string }>;
    setSystemTitleBar(on: boolean): Promise<FrameStatus>;
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    /** The window manager's close, as far as the shell can tell: close to tray and background apply. */
    close(): Promise<void>;
    isMaximized(): Promise<boolean>;
    startDragging(): Promise<void>;
    startResizeDragging(direction: ResizeDirection): Promise<void>;
    /** The window was resized, maximised or brought back. */
    onResized(fn: () => void): void;
}

export class WindowFrame extends Observable {
    #shell: WindowShell;
    #status: FrameStatus = { available: false, csd: false, systemTitleBar: false };
    #layout: ButtonLayout = parseButtonLayout(DEFAULT_BUTTON_LAYOUT);
    #doubleClick: DoubleClickAction = 'toggle-maximize';
    #maximized = false;
    #bare = new Set<string>();
    #root: HTMLElement | null;

    constructor(shell: WindowShell, root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement) {
        super();
        this.#shell = shell;
        this.#root = root;
        shell.onResized(() => void this.#readMaximized());
    }

    /** The page draws the title bar now. */
    get csd(): boolean {
        return this.#status.csd;
    }

    /** "Use the system title bar" can be offered (Linux). */
    get available(): boolean {
        return this.#status.available;
    }

    get systemTitleBar(): boolean {
        return this.#status.systemTitleBar;
    }

    get layout(): ButtonLayout {
        return this.#layout;
    }

    get maximized(): boolean {
        return this.#maximized;
    }

    /**
     * No header bar is on screen (the welcome screen, the storage gate, the
     * PIN gate): the buttons float over the window's corner instead
     * (`views/window-controls.ts`). Each screen says so under its own key.
     */
    get bare(): boolean {
        return this.#bare.size > 0;
    }

    setBare(key: string, on: boolean): void {
        if (on === this.#bare.has(key)) return;
        if (on) this.#bare.add(key);
        else this.#bare.delete(key);
        this.changed();
    }

    async refresh(): Promise<void> {
        try {
            this.#apply(await this.#shell.status());
        } catch {
            this.#apply({ available: false, csd: false, systemTitleBar: false });
            return;
        }
        if (!this.#status.available) return;
        await this.#readMaximized();
        try {
            const d = await this.#shell.desktop();
            this.#layout = parseButtonLayout(d.buttonLayout || DEFAULT_BUTTON_LAYOUT);
            this.#doubleClick = doubleClickAction(d.doubleClick);
        } catch {
            // No portal: the default layout stays.
        }
        this.changed();
    }

    async setSystemTitleBar(on: boolean): Promise<void> {
        this.#apply(await this.#shell.setSystemTitleBar(on));
    }

    minimize(): Promise<void> {
        return this.#shell.minimize();
    }

    toggleMaximize(): Promise<void> {
        return this.#shell.toggleMaximize();
    }

    close(): Promise<void> {
        return this.#shell.close();
    }

    startDragging(): Promise<void> {
        return this.#shell.startDragging();
    }

    startResizeDragging(direction: ResizeDirection): Promise<void> {
        return this.#shell.startResizeDragging(direction);
    }

    /** A double-click on the title bar's empty space, as the desktop has it. */
    doubleClick(): Promise<void> {
        switch (this.#doubleClick) {
            case 'minimize':
                return this.minimize();
            case 'none':
                return Promise.resolve();
            default:
                return this.toggleMaximize();
        }
    }

    #apply(s: FrameStatus): void {
        this.#status = { available: !!s.available, csd: !!s.available && !!s.csd, systemTitleBar: !!s.systemTitleBar };
        // For the header bars' CSS inside their shadow roots, which a
        // custom property reaches: the account and contact buttons shrink
        // to their content (--csd-flex), leaving the rest of the bar to drag
        // by, and an empty chat pane gets a bar of its own for the buttons
        // (--csd-bar).
        if (this.#root) {
            this.#root.toggleAttribute('data-csd', this.#status.csd);
            for (const [prop, value] of [
                ['--csd-flex', '0 1 auto'],
                ['--csd-bar', 'flex'],
            ]) {
                if (this.#status.csd) this.#root.style.setProperty(prop, value);
                else this.#root.style.removeProperty(prop);
            }
        }
        this.changed();
    }

    async #readMaximized(): Promise<void> {
        let now: boolean;
        try {
            now = await this.#shell.isMaximized();
        } catch {
            return;
        }
        if (now === this.#maximized) return;
        this.#maximized = now;
        this.changed();
    }
}

let shellMaker: (() => WindowShell | null) | null = null;
let made: WindowFrame | null | undefined;

/** Where the window's shell comes from: `boot.ts` sets the Tauri one on the desktop; a test sets its fake. */
export function useWindowShell(make: (() => WindowShell | null) | null): void {
    shellMaker = make;
    made = undefined;
}

/** The window's frame, or null where the page has no window of its own (a browser, Android). */
export function windowFrame(): WindowFrame | null {
    if (made !== undefined) return made;
    const sh = shellMaker?.() ?? null;
    made = sh ? new WindowFrame(sh) : null;
    if (made) void made.refresh();
    return made;
}

/** The desktop shell's commands (src-tauri/src/window_frame.rs) and Tauri's window API. */
export function tauriWindowShell(): WindowShell {
    type Wire = { available: boolean; csd: boolean; system_title_bar: boolean };
    const read = (w: Wire): FrameStatus => ({ available: !!w.available, csd: !!w.csd, systemTitleBar: !!w.system_title_bar });
    const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        const { invoke: call } = await import('@tauri-apps/api/core');
        return call<T>(cmd, args);
    };
    const win = async () => (await import('@tauri-apps/api/window')).getCurrentWindow();
    return {
        status: async () => read(await invoke<Wire>('window_frame')),
        desktop: async () => {
            const d = await invoke<{ button_layout: string; double_click: string }>('window_frame_desktop');
            return { buttonLayout: String(d.button_layout ?? ''), doubleClick: String(d.double_click ?? '') };
        },
        setSystemTitleBar: async (on) => read(await invoke<Wire>('window_frame_set', { systemTitleBar: on })),
        minimize: async () => (await win()).minimize(),
        toggleMaximize: async () => (await win()).toggleMaximize(),
        close: async () => (await win()).close(),
        isMaximized: async () => (await win()).isMaximized(),
        startDragging: async () => (await win()).startDragging(),
        startResizeDragging: async (direction) => (await win()).startResizeDragging(direction as never),
        onResized: (fn) => void win().then((w) => w.onResized(() => fn())),
    };
}
