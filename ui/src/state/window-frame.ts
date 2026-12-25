import { Observable } from './observable.js';
import { onScaleChange } from './scale.js';
import { followsSystem, onThemeChange } from './theme.js';

/**
 * The desktop window's title bar (src-tauri/src/window_frame.rs), the page's
 * half: the app's own on Linux, macOS's overlay title bar on macOS.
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
 * On macOS the window has the overlay title bar instead (unless "Use the
 * system title bar" was on when the app started): the native traffic lights
 * float over the page's top left, so nothing here draws buttons, but the
 * header bars are the title bar all the same -- their empty space drags, a
 * double-click zooms or minimises as System Settings says -- and the
 * leftmost one leaves the traffic lights `TRAFFIC_LIGHTS_INSET` at its start
 * (`--traffic-lights`), dropped in full screen, where macOS hides them.
 *
 * While the page draws the title bar on Linux and the window floats (not
 * maximised, full screen or tiled), it draws the window as libadwaita does,
 * as Nautilus looks: rounded corners, a soft shadow
 * and a hairline edge (`data-csd-frame`, styles/app.css), in a margin of
 * `CSD_SHADOW_INSET` window pixels that the shell's transparent window
 * leaves clear and in which the resize edges reach out `CSD_RESIZE_GRIP`
 * (`views/window-controls.ts`). The shell says whether the window can show
 * what is behind it (`transparent`: an alpha channel and a compositor) and
 * whether it is tiled, which only GTK knows (`drawsFrame`).
 *
 * The shell declares that margin to the compositor as the window's frame
 * extents (`frame_logic::frame_extents`), so the compositor's window is the
 * body inside it -- Blur my Shell's blur, snapping, the window's screenshot
 * -- and the margin here must stay the one it declares: `CSD_SHADOW_INSET`
 * while `drawsFrame`, none otherwise.
 *
 * On Windows the window keeps the system's title bar and border, and the
 * shell paints them in the page's colours when told them (`caption`,
 * `captionColours`): the header bars' surface, the words, the hairline,
 * and whether the theme is dark, again at every theme change, so neither
 * Windows' light title bar nor its accent-coloured border stands round a
 * window in Night.
 *
 * Nowhere else: in a browser tab, on Android there is no shell to ask, or
 * it answers `available: false`, and nothing here draws.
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

/**
 * The room the leftmost header bar leaves the overlay's traffic lights on
 * macOS when the shell has not measured them (`trafficLightsInset`, from
 * `frame_logic::traffic_lights_inset`): the close button 20px in, the three
 * 20px apart, and a little air after the last.
 */
export const TRAFFIC_LIGHTS_INSET = '78px';

/**
 * The margin round a floating window for its shadow, and how far into it
 * the resize edges reach, in window pixels: the shell's `SHADOW_INSET` and
 * `RESIZE_GRIP` (src-tauri/src/frame_logic.rs), which keeps the pointer off
 * the rest of the margin.
 */
export const CSD_SHADOW_INSET = 28;
export const CSD_RESIZE_GRIP = 10;
/** The height of the strip floated over a screen with no header bar (`--bare-bar`), in CSS pixels. */
export const BARE_BAR_HEIGHT = 46;

/**
 * Whether the page draws the window's rounded corners and shadow: it draws
 * the title bar, the window can show what is behind it, and the window
 * floats. The shell decides the same for the pointer's region
 * (`frame_logic::draws_frame`).
 */
export function drawsFrame(s: { csd: boolean; transparent: boolean; maximized: boolean; fullscreen: boolean; tiled: boolean }): boolean {
    return s.csd && s.transparent && !s.maximized && !s.fullscreen && !s.tiled;
}

/**
 * The page's colours for the system's title bar and border round its window
 * (Windows, `window_caption`), each as the theme declares it (`#rrggbb`):
 * the header bars' surface for the caption, the words on it, the hairline
 * for the border, the page's background for what the window shows before
 * the page paints, and whether that caption is dark (Windows draws the
 * caption buttons' glyphs light on a dark title bar). macOS takes the
 * background and the dark flag for the app's appearance, unless the theme
 * follows the system (`system`): forcing an appearance there would hide
 * the system's own changes from `prefers-color-scheme`.
 */
export interface CaptionColours {
    caption: string;
    text: string;
    border: string;
    background: string;
    dark: boolean;
    system: boolean;
}

/** The theme in force on `root`, as `CaptionColours`; null when it declares no caption colour. */
export function captionColours(root: HTMLElement): CaptionColours | null {
    if (typeof getComputedStyle !== 'function') return null;
    const cs = getComputedStyle(root);
    const read = (token: string) => cs.getPropertyValue(token).trim();
    const caption = read('--surface');
    if (!caption) return null;
    const lum = hexLuminance(caption);
    return {
        caption,
        text: read('--text-primary'),
        border: read('--hairline'),
        background: read('--background'),
        dark: lum === null ? root.dataset.theme !== 'day' : lum < 0.5,
        system: followsSystem(),
    };
}

/** The relative luminance (0 black .. 1 white) of a `#rgb` or `#rrggbb` colour; null for anything else. */
export function hexLuminance(css: string): number | null {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css.trim());
    if (!m) return null;
    const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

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

export type FramePlatform = 'linux' | 'macos' | '';

export interface FrameStatus {
    /** The setting exists here (Linux, macOS). */
    available: boolean;
    /** Which shell answers: the setting's wording. Optional for a shell that predates macOS's. */
    platform?: FramePlatform;
    /** The page draws the title bar now (Linux). */
    csd: boolean;
    /** The window has macOS's overlay title bar (as it was made at start). */
    overlay?: boolean;
    /** The room the overlay's traffic lights take, in px, as the shell measured it; absent when not known. */
    trafficLightsInset?: number;
    /** The setting as kept; on macOS it is the next start's. */
    systemTitleBar: boolean;
    /** The window can show what is behind it (Linux: an alpha channel and a compositor). */
    transparent?: boolean;
    /** GTK says the window is tiled: square and edge to edge, as maximised. */
    tiled?: boolean;
    /** Turning the system's title bar on takes effect from the next start (Linux: GNOME on Wayland). */
    nextStart?: boolean;
    /** The shell paints the system's title bar and border in the page's colours (`setCaption`; Windows). */
    caption?: boolean;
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
    /** In full screen (macOS's own, the green button's): the traffic lights are hidden there. */
    isFullscreen(): Promise<boolean>;
    startDragging(): Promise<void>;
    /** Move the window by the finger that is down (`startDragging` moves by the mouse). */
    startTouchDragging(): Promise<void>;
    startResizeDragging(direction: ResizeDirection): Promise<void>;
    /** The window was resized, maximised, brought back, or went in or out of full screen. */
    onResized(fn: () => void): void;
    /** Something only the shell sees changed `status()` (tiled, the compositor); absent where nothing does. */
    onFrameState?(fn: () => void): void;
    /** The system's title bar and border in these colours (where `caption`); absent where the shell cannot. */
    setCaption?(c: CaptionColours): Promise<void>;
}

export class WindowFrame extends Observable {
    #shell: WindowShell;
    #status: Required<FrameStatus> = {
        available: false,
        platform: '',
        csd: false,
        overlay: false,
        trafficLightsInset: 0,
        systemTitleBar: false,
        transparent: false,
        tiled: false,
        nextStart: false,
        caption: false,
    };
    #layout: ButtonLayout = parseButtonLayout(DEFAULT_BUTTON_LAYOUT);
    #doubleClick: DoubleClickAction = 'toggle-maximize';
    #maximized = false;
    #fullscreen = false;
    #bare = new Set<string>();
    #root: HTMLElement | null;
    /** The colours last handed to the shell (`#paintCaption`), as one string. */
    #painted = '';
    #followsTheme = false;

    constructor(shell: WindowShell, root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement) {
        super();
        this.#shell = shell;
        this.#root = root;
        shell.onResized(() => void this.#readWindow());
        shell.onFrameState?.(() => void this.#readStatus());
        // The margin is window pixels: its CSS length follows the zoom.
        onScaleChange(() => this.#mark());
    }

    /** The page draws the title bar now. */
    get csd(): boolean {
        return this.#status.csd;
    }

    /** The window has macOS's overlay title bar: the traffic lights over the page, no buttons of ours. */
    get overlay(): boolean {
        return this.#status.overlay;
    }

    /** The header bars are the title bar (drag, double-click): the page's own (Linux) or under the overlay (macOS). */
    get titleBar(): boolean {
        return this.#status.csd || this.#status.overlay;
    }

    /** "Use the system title bar" can be offered (Linux, macOS). */
    get available(): boolean {
        return this.#status.available;
    }

    get platform(): FramePlatform {
        return this.#status.platform;
    }

    get systemTitleBar(): boolean {
        return this.#status.systemTitleBar;
    }

    /** The system's title bar comes from the next start, not at once (macOS always; Linux where nothing could draw it now). */
    get nextStart(): boolean {
        return this.#status.platform === 'macos' || this.#status.nextStart;
    }

    get layout(): ButtonLayout {
        return this.#layout;
    }

    get maximized(): boolean {
        return this.#maximized;
    }

    get fullscreen(): boolean {
        return this.#fullscreen;
    }

    /** The page draws the window's rounded corners and shadow now (`drawsFrame`). */
    get framed(): boolean {
        return drawsFrame({
            csd: this.#status.csd,
            transparent: this.#status.transparent,
            maximized: this.#maximized,
            fullscreen: this.#fullscreen,
            tiled: this.#status.tiled,
        });
    }

    /**
     * No header bar is on screen (the welcome screen, the storage gate, the
     * lock screen): the buttons float over the window's corner instead
     * (`views/window-controls.ts`). Each screen says so under its own key.
     */
    get bare(): boolean {
        return this.#bare.size > 0;
    }

    setBare(key: string, on: boolean): void {
        if (on === this.#bare.has(key)) return;
        if (on) this.#bare.add(key);
        else this.#bare.delete(key);
        this.#mark();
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
        await this.#readWindow();
        try {
            const d = await this.#shell.desktop();
            this.#layout = parseButtonLayout(d.buttonLayout || DEFAULT_BUTTON_LAYOUT);
            this.#doubleClick = doubleClickAction(d.doubleClick);
        } catch {
            // No portal: the default layout stays.
        }
        this.changed();
    }

    /** The shell's word again, when it says something changed (`onFrameState`). */
    async #readStatus(): Promise<void> {
        try {
            this.#apply(await this.#shell.status());
        } catch {
            // The shell went quiet: the last word stands.
        }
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

    startTouchDragging(): Promise<void> {
        return this.#shell.startTouchDragging();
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
        const available = !!s.available;
        const platform: FramePlatform = s.platform === 'linux' || s.platform === 'macos' ? s.platform : '';
        this.#status = {
            available,
            platform,
            csd: available && !!s.csd,
            overlay: available && !!s.overlay && !s.csd,
            trafficLightsInset: s.trafficLightsInset && s.trafficLightsInset > 0 ? s.trafficLightsInset : 0,
            systemTitleBar: !!s.systemTitleBar,
            transparent: available && !!s.transparent,
            tiled: !!s.tiled,
            nextStart: available && !!s.nextStart,
            caption: !!s.caption,
        };
        this.#mark();
        this.#paintCaption();
        this.changed();
    }

    /**
     * The system's title bar and border in the theme's colours, where the
     * shell paints them (`caption`): now, and at every theme change from
     * then on; the same colours are not sent twice.
     */
    #paintCaption(): void {
        const root = this.#root;
        if (!this.#status.caption || !this.#shell.setCaption || !root) return;
        if (!this.#followsTheme) {
            this.#followsTheme = true;
            onThemeChange(() => this.#paintCaption());
        }
        const c = captionColours(root);
        if (!c) return;
        const key = JSON.stringify(c);
        if (key === this.#painted) return;
        this.#painted = key;
        this.#shell.setCaption(c).catch(() => {
            // An older shell without the command: the frame stays the system's.
            this.#painted = '';
        });
    }

    /**
     * For the header bars' CSS inside their shadow roots, which a custom
     * property reaches: an empty chat pane gets a bar of its own for the
     * buttons and to drag by (--csd-bar, Linux and macOS's overlay);
     * the leftmost bar leaves the traffic lights their room
     * (--traffic-lights, macOS, not in full screen); a screen with no
     * header bar keeps its controls from under the strip floated over its
     * top (--bare-bar, `views/window-controls.ts`); and while the window
     * is drawn as libadwaita's, the margin for its shadow and the resize
     * edges' reach into it, and one over the zoom for the frame's lengths
     * (--csd-inset, --csd-grip, --csd-k: window pixels at every interface
     * scale, the zoom being on this same element).
     */
    #mark(): void {
        const root = this.#root;
        if (!root) return;
        const { csd, overlay, trafficLightsInset } = this.#status;
        const framed = this.framed;
        const zoom = zoomOf(root);
        root.toggleAttribute('data-csd', csd);
        root.toggleAttribute('data-overlay', overlay);
        root.toggleAttribute('data-csd-frame', framed);
        const props: Array<[string, string, boolean]> = [
            ['--csd-bar', 'flex', csd || overlay],
            ['--traffic-lights', trafficLightsInset ? `${trafficLightsInset}px` : TRAFFIC_LIGHTS_INSET, overlay && !this.#fullscreen],
            ['--bare-bar', `${BARE_BAR_HEIGHT}px`, (csd || overlay) && this.#bare.size > 0],
            ['--csd-inset', `${CSD_SHADOW_INSET / zoom}px`, framed],
            ['--csd-grip', `${CSD_RESIZE_GRIP / zoom}px`, framed],
            ['--csd-k', String(1 / zoom), framed],
        ];
        for (const [prop, value, on] of props) {
            if (on) root.style.setProperty(prop, value);
            else root.style.removeProperty(prop);
        }
    }

    async #readWindow(): Promise<void> {
        let maximized: boolean;
        let fullscreen: boolean;
        try {
            [maximized, fullscreen] = await Promise.all([this.#shell.isMaximized(), this.#shell.isFullscreen()]);
        } catch {
            return;
        }
        if (maximized === this.#maximized && fullscreen === this.#fullscreen) return;
        this.#maximized = maximized;
        this.#fullscreen = fullscreen;
        this.#mark();
        this.changed();
    }
}

/** The interface scale's zoom on the root (state/scale.ts), 1 when none. */
function zoomOf(root: HTMLElement): number {
    const style = root.style as CSSStyleDeclaration & { zoom?: string };
    const z = parseFloat(style.zoom || style.getPropertyValue('zoom'));
    return z > 0 ? z : 1;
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

/**
 * A Linux window in memory, for the mock-backed page (`?frame`, boot.ts;
 * the README's desktop picture, tools/screenshots.py): the page draws the
 * title bar and the floating window's frame as the desktop app does on
 * GNOME, and the buttons do nothing.
 */
export function mockWindowShell(): WindowShell {
    const status = async (): Promise<FrameStatus> => ({ available: true, platform: 'linux', csd: true, systemTitleBar: false, transparent: true });
    const none = async () => undefined;
    return {
        status,
        desktop: async () => ({ buttonLayout: DEFAULT_BUTTON_LAYOUT, doubleClick: 'toggle-maximize' }),
        setSystemTitleBar: status,
        minimize: none,
        toggleMaximize: none,
        close: none,
        isMaximized: async () => false,
        isFullscreen: async () => false,
        startDragging: none,
        startTouchDragging: none,
        startResizeDragging: none,
        onResized: () => undefined,
    };
}

/** `window_frame`'s answer as it crosses the bridge. */
interface Wire {
    available: boolean;
    platform?: string;
    csd: boolean;
    overlay?: boolean;
    traffic_lights_inset?: number;
    system_title_bar: boolean;
    transparent?: boolean;
    tiled?: boolean;
    next_start?: boolean;
    caption?: boolean;
}

export function readFrameStatus(w: Wire): FrameStatus {
    return {
        available: !!w.available,
        platform: w.platform === 'linux' || w.platform === 'macos' ? w.platform : '',
        csd: !!w.csd,
        overlay: !!w.overlay,
        ...(typeof w.traffic_lights_inset === 'number' ? { trafficLightsInset: w.traffic_lights_inset } : {}),
        systemTitleBar: !!w.system_title_bar,
        transparent: !!w.transparent,
        tiled: !!w.tiled,
        nextStart: !!w.next_start,
        caption: !!w.caption,
    };
}

/** The desktop shell's commands (src-tauri/src/window_frame.rs) and Tauri's window API. */
export function tauriWindowShell(): WindowShell {
    const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
        const { invoke: call } = await import('@tauri-apps/api/core');
        return call<T>(cmd, args);
    };
    const win = async () => (await import('@tauri-apps/api/window')).getCurrentWindow();
    return {
        status: async () => readFrameStatus(await invoke<Wire>('window_frame')),
        desktop: async () => {
            const d = await invoke<{ button_layout: string; double_click: string }>('window_frame_desktop');
            return { buttonLayout: String(d.button_layout ?? ''), doubleClick: String(d.double_click ?? '') };
        },
        setSystemTitleBar: async (on) => readFrameStatus(await invoke<Wire>('window_frame_set', { systemTitleBar: on })),
        minimize: async () => (await win()).minimize(),
        toggleMaximize: async () => (await win()).toggleMaximize(),
        // The window itself, whatever is open over the page (state/window-close.ts).
        close: () => invoke<void>('window_close', { word: 'window' }),
        isMaximized: async () => (await win()).isMaximized(),
        isFullscreen: async () => (await win()).isFullscreen(),
        startDragging: async () => (await win()).startDragging(),
        // tao's own move takes the pointer, not the finger (window_frame.rs touch_move).
        startTouchDragging: async () => invoke<void>('window_touch_move'),
        startResizeDragging: async (direction) => (await win()).startResizeDragging(direction as never),
        onResized: (fn) => void win().then((w) => w.onResized(() => fn())),
        // The shell's word that the tiled state or the compositor changed (window_frame.rs FRAME_STATE_EVENT).
        onFrameState: (fn) => void import('@tauri-apps/api/event').then(({ listen }) => listen('window-frame-state', () => fn())),
        // Windows' title bar and border in the page's colours, macOS's appearance (window_frame.rs window_caption).
        setCaption: async (c) => invoke<void>('window_caption', { ...c }),
    };
}

/**
 * The XML console window's (console-window.ts), and a call's window's
 * (call-window.ts): the same commands, for its own window
 * (`getCurrentWindow()`), with neither of Tauri's events, which the
 * console's capability does not grant (src-tauri/capabilities/xml-console.json):
 * a maximise or a restore is the page's own `resize`, and nothing but the
 * main window's tiling would change the shell's word. A finger moves it as
 * it does the main window: the shell keeps each window's touches
 * (window_frame.rs `touch_window`).
 */
export function tauriConsoleWindowShell(win: Window = window): WindowShell {
    const shell: WindowShell = {
        ...tauriWindowShell(),
        close: async () => (await import('@tauri-apps/api/window')).getCurrentWindow().close(),
        onResized: (fn) => win.addEventListener('resize', () => fn()),
    };
    delete shell.onFrameState;
    return shell;
}
