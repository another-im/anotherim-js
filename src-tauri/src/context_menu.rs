//! When the desktop shell lets the webview show its own context menu.
//!
//! WebKitGTK's menu for a page (Back, Forward, Stop, Reload, and Inspect
//! Element in a dev build) is no menu of this app's (the user, 2026-10-27:
//! "pressing right mouse button in the chat sometimes still opens browser
//! context menu with reload"). The page cancels every right-click outside a
//! text field itself (ui/src/views/empty-space.ts), on every desktop
//! engine; on Linux `app.rs` also answers WebKitGTK's `context-menu`
//! signal with this, so a right-click the page missed shows nothing either.
//! A text field keeps the engine's Cut, Copy, Paste and spelling; a debug
//! build keeps the whole menu with Shift held, for Inspect Element.
//!
//! Plain `std`, tested under `make test-shell` without a webview.

/// Whether the webview's own menu is shown: over an editable spot, or with
/// Shift held in a debug build.
pub fn native_menu_shown(editable: bool, shift: bool, debug_build: bool) -> bool {
    editable || (shift && debug_build)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_field_keeps_the_engines_menu() {
        assert!(native_menu_shown(true, false, false));
        assert!(native_menu_shown(true, true, false));
    }

    #[test]
    fn anywhere_else_there_is_none() {
        assert!(!native_menu_shown(false, false, false));
        assert!(!native_menu_shown(false, false, true));
        assert!(!native_menu_shown(false, true, false));
    }

    #[test]
    fn shift_keeps_it_in_a_debug_build() {
        assert!(native_menu_shown(false, true, true));
    }
}
