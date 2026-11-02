// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallWindowGuestShell } from '../src/state/call-window.js';
import { useWindowShell, windowFrame, type FrameStatus, type WindowShell } from '../src/state/window-frame.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * The call window's start (call-window.ts): beside its page it puts the
 * window's own shell in (the console window's, for its own window) and the
 * resize edges and drag listeners, so that on Linux, where the shell made
 * the window without GTK's frame, the page's title bar is the window's.
 */

const shells = vi.hoisted(() => ({ made: 0, shell: null as unknown as WindowShell }));

vi.mock('../src/protocol/tauri-transport.js', () => ({ TauriTransport: FakeTransport }));
vi.mock('../src/state/window-frame.js', async (orig) => {
    const real = await orig<typeof import('../src/state/window-frame.js')>();
    return {
        ...real,
        tauriConsoleWindowShell: () => {
            shells.made++;
            return shells.shell;
        },
    };
});

const { startCallWindow } = await import('../src/call-window.js');

function guest(): CallWindowGuestShell {
    return {
        attach: async () => ({ key: 'k1', acc: 'ann@example.test', sid: 'k1', mini: false, pinned: false, fullscreen: false }),
        hello: () => undefined,
        act: () => undefined,
        onSync: async () => undefined,
        onMode: async () => undefined,
        onClose: async () => undefined,
        onMoved: () => undefined,
        done: async () => undefined,
        mini: async () => undefined,
        pin: async () => undefined,
        fullscreen: async () => false,
        snap: async () => undefined,
        drag: async () => undefined,
        setTitle: () => undefined,
    };
}

afterEach(() => {
    useWindowShell(null);
    document.body.replaceChildren();
});

describe("the call window's start", () => {
    it("puts in the window's own shell and its frame layer, so the page can draw the title bar where the window has none", async () => {
        const status: FrameStatus = { available: true, platform: 'linux', csd: true, overlay: false, systemTitleBar: false };
        shells.shell = {
            status: async () => status,
            desktop: async () => ({ buttonLayout: ':minimize,maximize,close', doubleClick: 'toggle-maximize' }),
            setSystemTitleBar: async () => status,
            minimize: async () => undefined,
            toggleMaximize: async () => undefined,
            close: async () => undefined,
            isMaximized: async () => false,
            isFullscreen: async () => false,
            startDragging: async () => undefined,
            startTouchDragging: async () => undefined,
            startResizeDragging: async () => undefined,
            onResized: () => {},
        };
        void startCallWindow(guest()).catch(() => undefined);
        await flush();
        expect(shells.made).toBe(1);
        expect(windowFrame()).not.toBeNull();
        await windowFrame()!.refresh();
        expect(windowFrame()!.csd).toBe(true);
        expect(document.documentElement.querySelector('aim-window-frame')).not.toBeNull();
        expect(document.body.querySelector('aim-call-window')).not.toBeNull();
    });
});
