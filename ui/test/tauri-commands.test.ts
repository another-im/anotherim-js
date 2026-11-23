import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * A Tauri command the page may call has to be in three places: app.rs's
 * `generate_handler!`, build.rs's COMMANDS (the app's ACL manifest) and the
 * main window's capability. One left out of either list is refused at run
 * time and only there -- the system lock's two were, and the desktop app
 * then took "refused" for "this computer has no lock" (2026-10-13 review).
 */
const tauri = (path: string) => readFileSync(fileURLToPath(new URL(`../../src-tauri/${path}`, import.meta.url)), 'utf8');

function handlers(): string[] {
    const m = /generate_handler!\[([^\]]*)\]/.exec(tauri('src/app.rs'));
    return m![1]!
        .split(',')
        .map((x) => x.trim().split('::').at(-1)!)
        .filter(Boolean);
}

function commands(): string[] {
    const m = /const COMMANDS: &\[&str\] = &\[([^\]]*)\]/.exec(tauri('build.rs'));
    return [...m![1]!.matchAll(/"([a-z0-9_]+)"/g)].map((x) => x[1]!);
}

function capability(name: string): { windows: string[]; permissions: Array<string | { identifier: string }> } {
    return JSON.parse(tauri(`capabilities/${name}.json`)) as { windows: string[]; permissions: Array<string | { identifier: string }> };
}

function allowed(name = 'default'): string[] {
    const caps = capability(name);
    return caps.permissions
        .map((p) => (typeof p === 'string' ? p : p.identifier))
        .filter((p) => p.startsWith('allow-'))
        .map((p) => p.slice('allow-'.length).replaceAll('-', '_'));
}

describe("the shell's commands", () => {
    it('are all in build.rs COMMANDS, the ACL manifest', () => {
        const listed = new Set(commands());
        expect(handlers().length).toBeGreaterThan(40);
        expect(handlers().filter((c) => !listed.has(c))).toEqual([]);
    });

    it('include the device key in the main window\'s capability, and no app lock any more', () => {
        expect(allowed()).toEqual(expect.arrayContaining(['device_key_probe']));
        expect([...handlers(), ...commands(), ...allowed()].filter((c) => c.startsWith('system_lock'))).toEqual([]);
    });

    it('include the presence key of the split vault (2026-10-20) in all three places', () => {
        const presence = ['presence_key_probe', 'presence_key_create', 'presence_key_read', 'presence_key_delete'];
        expect(handlers()).toEqual(expect.arrayContaining(presence));
        expect(commands()).toEqual(expect.arrayContaining(presence));
        expect(allowed()).toEqual(expect.arrayContaining(presence));
    });

    it('allowed by the capability exist in the handler', () => {
        const have = new Set(handlers());
        expect(allowed().filter((c) => !have.has(c))).toEqual([]);
        expect(allowed('call').filter((c) => !have.has(c))).toEqual([]);
    });

    it("give a call window its own, smaller capability: the backend and its own commands, nothing of the main window's (delta audit Low 8)", () => {
        expect(capability('default').windows).not.toContain('call-*');
        expect(capability('call').windows).toEqual(['call-*']);
        expect(allowed('call').sort()).toEqual(
            [
                'tacky_send',
                'tacky_ready',
                'call_window_attach',
                'call_window_done',
                'call_window_mini',
                'call_window_pin',
                'call_window_fullscreen',
                'call_window_snap',
                // Its own title bar on Linux, as the XML console window's (window_frame.rs).
                'window_frame',
                'window_frame_desktop',
                // Whether the display lets it place the window: no pin or snap on native Wayland (linux-10).
                'display_caps',
                // A finger moves its title bar or its tile, by the shell's touch move (forge #82).
                'window_touch_move',
            ].sort(),
        );
        const core = capability('call').permissions.map((p) => (typeof p === 'string' ? p : p.identifier)).filter((p) => p.startsWith('core:'));
        expect(core.sort()).toEqual(
            [
                'core:event:default',
                'core:window:allow-set-title',
                'core:window:allow-start-dragging',
                'core:window:default',
                // The title bar's buttons, edges and state, for its own window only.
                'core:window:allow-minimize',
                'core:window:allow-toggle-maximize',
                'core:window:allow-close',
                'core:window:allow-is-maximized',
                'core:window:allow-is-fullscreen',
                'core:window:allow-start-resize-dragging',
            ].sort(),
        );
        // The page windows open, raise and close the calls' windows, say when a ring stopped (macos-9), name a call's window to the
        // screen picker (#155) and ask whether it is shown (#154); the call windows' own commands are theirs alone.
        expect(allowed()).toEqual(expect.arrayContaining(['call_window_open', 'call_window_raise', 'call_window_close', 'call_window_rang', 'call_window_parent', 'call_window_shown']));
        expect(allowed().filter((c) => c.startsWith('call_window_')).sort()).toEqual([
            'call_window_close',
            'call_window_open',
            'call_window_parent',
            'call_window_raise',
            'call_window_rang',
            'call_window_shown',
        ]);
    });
});
