import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Who takes a file dropped on the desktop shell's window. Tauri's own
 * drag-and-drop handler (`dragDropEnabled`, on by default) takes every file
 * dropped before the page sees it, so the config has it off and macOS's,
 * Windows' and Android's webviews hand the page an ordinary HTML5 drop,
 * `dataTransfer.files`, as a browser does (the chat view's and the
 * composer's drop handlers). WebKitGTK no longer gives a page a dropped
 * file's contents (2.50.3, CVE-2025-13947), only its address, which it then
 * loaded in the window (the user, 2026-10-16: "the another.im window
 * disappears"); so on Linux the shell turns the handler on for every page
 * window (files.rs `NATIVE_DROPS`: window_frame.rs for the main one, built
 * from this same entry, page_window.rs for those beside it) and hands the
 * page the files (state/file-drop.ts).
 */
const tauri = (path: string) => readFileSync(resolve(__dirname, '../../src-tauri', path), 'utf8');

describe('src-tauri/tauri.conf.json', () => {
    const config = JSON.parse(tauri('tauri.conf.json')) as {
        app: { windows: Array<{ label: string; dragDropEnabled?: boolean }> };
    };

    it("leaves file drops to the page where the webview gives it the files: the main window has Tauri's drag-and-drop handler off", () => {
        const main = config.app.windows.find((w) => w.label === 'main');
        expect(main?.dragDropEnabled).toBe(false);
    });

    it('takes them in the shell on Linux alone, for the main window and those beside it', () => {
        expect(tauri('src/files.rs')).toMatch(/pub const NATIVE_DROPS: bool = cfg!\(all\(unix, not\(target_os = "macos"\), not\(target_os = "android"\)\)\);/);
        expect(tauri('src/window_frame.rs')).toMatch(/if crate::files::NATIVE_DROPS \{\s*config\.drag_drop_enabled = true;\s*\}/);
        expect(tauri('src/page_window.rs')).toMatch(/if crate::files::NATIVE_DROPS \{ builder \} else \{ builder\.disable_drag_drop_handler\(\) \}/);
        // The page windows' drag-and-drop events reach files.rs.
        expect(tauri('src/app.rs')).toMatch(/WindowEvent::DragDrop\(dragged\) if page_windows::is_page\(window\.label\(\)\) => files::on_drag_drop\(window, dragged\)/);
    });

    it('lets no webview load anything but the app itself, and an app window its chrome and its own app alone', () => {
        const app = tauri('src/app.rs');
        expect(app).toMatch(
            /\.on_navigation\(\|webview, url\| \{[^}]*?let ok = if crate::apphost_logic::is_app_label\(webview\.label\(\)\) \{\s*crate::apphost::may_load\(webview\.label\(\), url\.as_str\(\)\)\s*\} else \{\s*crate::navigation::may_load\(url\.as_str\(\)\)\s*\};/,
        );
    });
});
