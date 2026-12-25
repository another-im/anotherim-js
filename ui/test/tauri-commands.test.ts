import { readdirSync, readFileSync } from 'node:fs';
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

type Capability = { windows?: string[]; webviews?: string[]; remote?: unknown; permissions: Array<string | { identifier: string }> };

function capability(name: string): Capability {
    return JSON.parse(tauri(`capabilities/${name}.json`)) as Capability;
}

/** Every capability file, by name. */
function capabilities(): Map<string, Capability> {
    const dir = fileURLToPath(new URL('../../src-tauri/capabilities/', import.meta.url));
    return new Map(
        readdirSync(dir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => [f.replace(/\.json$/, ''), capability(f.replace(/\.json$/, ''))]),
    );
}

/** Tauri's label glob: `*` any run of characters. */
function glob(pattern: string, label: string): boolean {
    const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    return re.test(label);
}

function allowed(name = 'default'): string[] {
    const caps = capability(name);
    return caps.permissions
        .map((p) => (typeof p === 'string' ? p : p.identifier))
        .filter((p) => p.startsWith('allow-'))
        .map((p) => p.slice('allow-'.length).replaceAll('-', '_'));
}

describe("the shell's capabilities", () => {
    it('name webviews, never windows: a window label would reach the child webviews made in that window (an attached app)', () => {
        const caps = capabilities();
        expect([...caps.keys()].sort()).toEqual(expect.arrayContaining(['apphost', 'call', 'default', 'xml-console']));
        for (const [name, cap] of caps) {
            expect(cap.windows, name).toBeUndefined();
            expect(cap.webviews?.length, name).toBeGreaterThan(0);
            expect(cap.remote, name).toBeUndefined();
        }
    });

    it('reach an app window (app-*) through apphost.json alone, which grants the three commands that take its token and nothing else', () => {
        const caps = capabilities();
        expect(caps.get('apphost')!.webviews).toEqual(['app-*']);
        expect(allowed('apphost').sort()).toEqual(['apphost_attach', 'apphost_post', 'apphost_window']);
        expect(caps.get('apphost')!.permissions.map((p) => (typeof p === 'string' ? p : p.identifier)).filter((p) => !p.startsWith('allow-'))).toEqual([]);
        for (const [name, cap] of caps) {
            if (name === 'apphost') continue;
            for (const g of cap.webviews ?? []) {
                for (const label of ['app-1', 'app-42']) expect(glob(g, label), `${name}: ${g}`).toBe(false);
            }
            expect(allowed(name).filter((c) => ['apphost_attach', 'apphost_post', 'apphost_window'].includes(c)), name).toEqual([]);
        }
        // The page windows open, feed, place, move, close and forget them.
        expect(allowed()).toEqual(
            expect.arrayContaining(['apphost_files', 'apphost_open', 'apphost_send', 'apphost_close', 'apphost_place', 'apphost_detach', 'apphost_reattach', 'apphost_forget', 'apphost_forget_all']),
        );
        expect(glob('main-*', 'main-2') && !glob('main-*', 'app-2') && glob('*', 'app-2')).toBe(true);
    });

    it('keep the XML console smaller than the main window: no backend, no events', () => {
        expect(capability('xml-console').webviews).toEqual(['xml-console-*']);
        expect(allowed('xml-console')).not.toContain('tacky_send');
        expect(capability('xml-console').permissions.some((p) => (typeof p === 'string' ? p : p.identifier).startsWith('core:event'))).toBe(false);
    });
});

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

    // One granted nowhere is refused to every window, and the page takes that for an answer: `pushes_told` was, and "told once" did nothing (2026-12-25).
    it('are each granted by some capability, and none is granted that has no handler', () => {
        const granted = new Set([...capabilities().keys()].flatMap((name) => allowed(name)));
        const have = handlers();
        expect(have.filter((c) => !granted.has(c))).toEqual([]);
        expect([...granted].filter((c) => !have.includes(c))).toEqual([]);
        expect(commands().filter((c) => !have.includes(c))).toEqual([]);
    });

    it("give a call window its own, smaller capability: the backend and its own commands, nothing of the main window's (delta audit Low 8)", () => {
        expect(capability('default').webviews).toEqual(['main', 'main-*']);
        expect(capability('default').webviews).not.toContain('call-*');
        expect(capability('call').webviews).toEqual(['call-*']);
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
