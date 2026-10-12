import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The desktop shell's window config, read as Tauri reads it. Tauri's own
 * drag-and-drop handler (`dragDropEnabled`, on by default) takes every file
 * dropped on the window before the page sees it, so the chat view's and the
 * composer's drop handlers never got a file and dropping one did nothing on
 * Linux, Windows and macOS alike; with it off the webview hands the page an
 * ordinary HTML5 drop, `dataTransfer.files`, as a browser does.
 * window_frame.rs builds the main window from this same entry.
 */
describe('src-tauri/tauri.conf.json', () => {
    const config = JSON.parse(readFileSync(resolve(__dirname, '../../src-tauri/tauri.conf.json'), 'utf8')) as {
        app: { windows: Array<{ label: string; dragDropEnabled?: boolean }> };
    };

    it("leaves file drops to the page: the main window has Tauri's drag-and-drop handler off", () => {
        const main = config.app.windows.find((w) => w.label === 'main');
        expect(main?.dragDropEnabled).toBe(false);
    });
});
