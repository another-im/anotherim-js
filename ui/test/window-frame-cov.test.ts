// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { WindowFrame, tauriConsoleWindowShell, tauriWindowShell } from '../src/state/window-frame.js';
import { tauriCallGuest } from '../src/state/call-window.js';
import { until } from './state-cov-helpers.js';

/*
 * The desktop shell's window commands and Tauri's window API as the frame
 * drives them: the wire's snake case read, each button's call made on the
 * current window, the shell's events heard; and a frame whose shell goes
 * quiet after it answered once.
 */

/** The shell as Tauri's IPC mock answers it: commands by name, the window's calls kept. */
const tauri = {
    invoked: [] as Array<[string, unknown]>,
    answers: {} as Record<string, unknown>,
    refuse: new Set<string>(),
    calls: [] as string[],
    win: { maximized: false, fullscreen: false, broken: false },
};

function ipc(cmd: string, args?: Record<string, unknown>): unknown {
    if (cmd.startsWith('plugin:window|')) {
        const what = cmd.slice('plugin:window|'.length);
        if (what === 'is_maximized') {
            if (tauri.win.broken) throw new Error('window gone');
            return tauri.win.maximized;
        }
        if (what === 'is_fullscreen') return tauri.win.fullscreen;
        tauri.calls.push(args && 'value' in args ? `${what}:${String(args.value)}` : what);
        return null;
    }
    tauri.invoked.push([cmd, args]);
    if (tauri.refuse.has(cmd)) throw new Error(`command ${cmd} not found`);
    return tauri.answers[cmd] ?? null;
}

const LINUX = { available: true, platform: 'linux', csd: true, system_title_bar: false, tiled: false, next_start: false };

beforeEach(() => {
    mockWindows('main');
    mockIPC((cmd, args) => ipc(cmd, args as Record<string, unknown> | undefined), { shouldMockEvents: true });
});

afterEach(() => {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    tauri.invoked.length = 0;
    tauri.calls.length = 0;
    tauri.refuse.clear();
    for (const k of Object.keys(tauri.answers)) delete tauri.answers[k];
    Object.assign(tauri.win, { maximized: false, fullscreen: false, broken: false });
    document.documentElement.removeAttribute('data-csd');
});

/** Let the frame's listeners (registered through the IPC mock) settle. */
const settle = () => new Promise((r) => setTimeout(r, 5));

describe('the desktop shell’s window, through the frame', () => {
    it('reads the shell’s word and the desktop’s buttons, and draws the frame', async () => {
        tauri.answers.window_frame = { ...LINUX, traffic_lights_inset: 0, transparent: true, caption: false };
        tauri.answers.window_frame_desktop = { button_layout: 'close:minimize', double_click: 'minimize' };
        const frame = new WindowFrame(tauriWindowShell());
        await frame.refresh();
        expect([frame.available, frame.platform, frame.csd, frame.systemTitleBar]).toEqual([true, 'linux', true, false]);
        expect(document.documentElement.hasAttribute('data-csd')).toBe(true);
        // The desktop's own order: close on the left, minimize after.
        expect(frame.layout).toEqual({ start: ['close'], end: ['minimize'] });
        // Its double-click minimizes, on the current window.
        await frame.doubleClick();
        expect(tauri.calls).toEqual(['minimize']);
    });

    it('takes an unknown platform and a desktop that says nothing as none and the defaults', async () => {
        tauri.answers.window_frame = { available: true, platform: 'windows', csd: false, system_title_bar: true, traffic_lights_inset: 12 };
        tauri.answers.window_frame_desktop = {};
        const frame = new WindowFrame(tauriWindowShell());
        await frame.refresh();
        expect([frame.platform, frame.csd, frame.systemTitleBar]).toEqual(['', false, true]);
        await frame.doubleClick();
        expect(tauri.calls).toEqual(['toggle_maximize']);
    });

    it('sends each button to the window, the setting and a finger’s move to the shell', async () => {
        tauri.answers.window_frame = LINUX;
        const shell = tauriWindowShell();
        const frame = new WindowFrame(shell);
        await frame.minimize();
        await frame.toggleMaximize();
        await frame.close();
        await frame.startDragging();
        await frame.startResizeDragging('NorthEast');
        expect(tauri.calls).toEqual(['minimize', 'toggle_maximize', 'start_dragging', 'start_resize_dragging:NorthEast']);
        // The shell's own close, for the window whatever is open over the page.
        expect(tauri.invoked).toEqual([['window_close', { word: 'window' }]]);
        tauri.invoked.length = 0;
        await frame.startTouchDragging();
        expect(tauri.invoked.at(-1)).toEqual(['window_touch_move', {}]);

        tauri.answers.window_frame_set = { ...LINUX, csd: false, system_title_bar: true, next_start: true };
        await frame.setSystemTitleBar(true);
        expect(tauri.invoked.at(-1)).toEqual(['window_frame_set', { systemTitleBar: true }]);
        expect([frame.systemTitleBar, frame.nextStart]).toEqual([true, true]);

        await shell.setCaption!({ background: '#101010', text: '#f0f0f0', border: '#202020' } as never);
        expect(tauri.invoked.at(-1)).toEqual(['window_caption', { background: '#101010', text: '#f0f0f0', border: '#202020' }]);
    });

    it('follows a maximize and the shell’s word that the tiling changed', async () => {
        tauri.answers.window_frame = LINUX;
        const frame = new WindowFrame(tauriWindowShell());
        await frame.refresh();
        await settle();
        tauri.win.maximized = true;
        await emit('tauri://resize', { width: 800, height: 600 });
        await until(() => frame.maximized, 'maximized');

        tauri.answers.window_frame = { ...LINUX, tiled: true };
        await emit('window-frame-state', null);
        await until(() => tauri.invoked.filter(([c]) => c === 'window_frame').length === 2, 'the word read again');
        // The shell goes quiet: its last word stands.
        tauri.refuse.add('window_frame');
        await emit('window-frame-state', null);
        await until(() => tauri.invoked.filter(([c]) => c === 'window_frame').length === 3, 'asked a third time');
        expect(frame.available).toBe(true);
        // A window that cannot say whether it is maximized keeps what it said.
        tauri.win.broken = true;
        tauri.win.maximized = false;
        await emit('tauri://resize', { width: 640, height: 480 });
        await settle();
        expect(frame.maximized).toBe(true);
    });
});

describe('the XML console’s window', () => {
    it('hears its own resize, has no frame-state event, and a finger moves it as the main window (forge #82)', async () => {
        tauri.answers.window_frame = LINUX;
        const target = new EventTarget() as unknown as Window;
        const shell = tauriConsoleWindowShell(target);
        expect(shell.onFrameState).toBeUndefined();
        // The shell moves the window the page is in by the touch that is down.
        await shell.startTouchDragging();
        expect(tauri.invoked).toEqual([['window_touch_move', {}]]);
        tauri.invoked.length = 0;
        const frame = new WindowFrame(shell);
        await frame.refresh();
        tauri.win.fullscreen = true;
        target.dispatchEvent(new Event('resize'));
        await until(() => frame.fullscreen, 'fullscreen');
        // The same commands as the main window's otherwise.
        await frame.close();
        expect(tauri.calls).toEqual(['close']);
    });
});

describe("a call's tile dragged (forge #82)", () => {
    it('moves by the mouse through Tauri, by a finger through the shell’s touch move', async () => {
        const guest = tauriCallGuest();
        await guest.drag(false);
        expect(tauri.calls).toEqual(['start_dragging']);
        expect(tauri.invoked).toEqual([]);
        await guest.drag(true);
        expect(tauri.invoked).toEqual([['window_touch_move', {}]]);
        expect(tauri.calls).toEqual(['start_dragging']);
    });
});
