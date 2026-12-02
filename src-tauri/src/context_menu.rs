//! When the desktop shell lets the webview show its own context menu.
//!
//! WebKitGTK's menu for a page (Back, Forward, Stop, Reload, and Inspect
//! Element in a dev build) is no menu of this app's. The page cancels every right-click outside a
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

/// The event a page window hears for the field menu's Insert Emoji: the
/// app's own emoji picker for the field (ui/src/views/insert-emoji.ts).
/// WebKitGTK's own chooser is not shown: it opens at the form's corner
/// when words are selected, and with GTK's emoji data missing (an
/// AppImage's) it lists nothing and finds nothing.
pub const INSERT_EMOJI_EVENT: &str = "insert-emoji";

/// WebKitGTK's own words for the entry and their gettext domain, so the
/// entry put in its place reads as the menu's others do, in the system's
/// language where WebKitGTK's translations are installed.
pub const WEBKIT_DOMAIN: &str = "WebKitGTK-4.1";
pub const INSERT_EMOJI_LABEL: &str = "Insert _Emoji";

/// What becomes of WebKitGTK's Insert Emoji in a window's field menu:
/// the app's own entry in its place in a page window, which has the
/// picker; nothing in one without it (the XML console).
pub fn own_emoji_entry(has_picker: bool) -> bool {
    has_picker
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
    fn insert_emoji_is_the_apps_own_only_where_the_picker_is() {
        assert!(own_emoji_entry(true));
        assert!(!own_emoji_entry(false));
        assert_eq!(INSERT_EMOJI_EVENT, "insert-emoji");
    }

    #[test]
    fn shift_keeps_it_in_a_debug_build() {
        assert!(native_menu_shown(false, true, true));
    }
}
