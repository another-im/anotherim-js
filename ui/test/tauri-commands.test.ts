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

function allowed(): string[] {
    const caps = JSON.parse(tauri('capabilities/default.json')) as { permissions: Array<string | { identifier: string }> };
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
    });
});
