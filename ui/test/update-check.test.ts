import { describe, expect, it } from 'vitest';
import { updateLine, updateStatus } from '../src/state/update-check.js';

/*
 * The desktop's update check as the page reads it (state/update-check.ts,
 * macos-18, windows-9): the shell's last answer, and the line About draws
 * for it.
 */

describe('the update check', () => {
    it('draws a line only for a newer version with a page to open', () => {
        const url = 'https://dev.another.im/another-im/anotherim-js/releases/tag/v0.7.21';
        expect(updateLine({ current: '0.7.20', latest: 'v0.7.21', newer: true, url, how: 'download' })).toEqual({ version: '0.7.21', url, how: 'download' });
        expect(updateLine({ current: '0.7.20', latest: 'v0.7.21', newer: true, url, how: 'packages' })).toEqual({ version: '0.7.21', url, how: 'packages' });
        // A shell from before windows-9 says no `how`: the release page.
        expect(updateLine({ current: '0.7.20', latest: 'v0.7.21', newer: true, url })).toEqual({ version: '0.7.21', url, how: 'download' });
        expect(updateLine({ current: '0.7.21', latest: 'v0.7.21', newer: false, url })).toBeNull();
        expect(updateLine({ current: '0.7.20', latest: '', newer: true, url })).toBeNull();
        expect(updateLine({ current: '0.7.20', latest: 'v0.7.21', newer: true, url: 'javascript:alert(1)' })).toBeNull();
        expect(updateLine(null)).toBeNull();
    });

    it("asks the desktop shell, and nothing in a browser or on Android", async () => {
        const status = { current: '0.7.20', latest: 'v0.7.21', newer: true, url: 'https://dev.another.im/x' };
        const asked: string[] = [];
        const invoke = async <T>(cmd: string) => {
            asked.push(cmd);
            return status as T;
        };
        await expect(updateStatus({ tauri: true, android: false }, invoke)).resolves.toEqual(status);
        await expect(updateStatus({ tauri: false, android: false }, invoke)).resolves.toBeNull();
        await expect(updateStatus({ tauri: true, android: true }, invoke)).resolves.toBeNull();
        expect(asked).toEqual(['update_status']);
        // A shell without the command (an older one) answers nothing.
        await expect(updateStatus({ tauri: true, android: false }, async () => Promise.reject(new Error('unknown command')))).resolves.toBeNull();
    });
});
