import type { FrameStatus, WindowShell } from '../state/window-frame.js';
import { readFrameStatus } from '../state/window-frame.js';

/*
 * The chrome's half of its own window (state/window-frame.ts), on the
 * desktop: the same title bar as the main window's, through one command of
 * the shell's that takes the chrome's token (`apphost_window`,
 * src-tauri/src/apphost.rs), an `app-*` window having no core window
 * permission. Refused where the chrome lies over the side pane: no title
 * bar is drawn there. Close goes through the chrome (`close`), so a web app
 * that asked to be asked first is.
 */

interface Told {
    frame: Parameters<typeof readFrameStatus>[0];
    maximized: boolean;
    fullscreen: boolean;
}

export function appWindowShell(act: (what: string) => Promise<unknown>, close: () => void, win: Window = window): WindowShell {
    const told = async () => (await act('status')) as Told;
    const go = async (what: string) => void (await act(what));
    const status = async (): Promise<FrameStatus> => readFrameStatus((await told()).frame);
    return {
        status,
        desktop: async () => {
            const d = (await act('desktop')) as { button_layout?: unknown; double_click?: unknown } | null;
            return { buttonLayout: String(d?.button_layout ?? ''), doubleClick: String(d?.double_click ?? '') };
        },
        // The setting is the main window's to change.
        setSystemTitleBar: status,
        minimize: () => go('minimize'),
        toggleMaximize: () => go('maximize'),
        close: async () => close(),
        isMaximized: async () => (await told()).maximized,
        isFullscreen: async () => (await told()).fullscreen,
        startDragging: () => go('drag'),
        startTouchDragging: () => go('touch-drag'),
        startResizeDragging: (direction) => go(`resize:${direction}`),
        onResized: (fn) => win.addEventListener('resize', () => fn()),
    };
}
