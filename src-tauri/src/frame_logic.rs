//! The main window's frame, apart from Tauri (`window_frame.rs` is the
//! front): whether the app draws its own title bar (client-side
//! decorations), and what the desktop's title-bar settings read as when the
//! XDG Settings portal has no answer.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview. The
//! button layout itself is parsed by the page (`ui/src/state/window-frame.ts`),
//! which draws the buttons; the shell hands it the desktop's string as read.

/// GNOME's `button-layout` when nothing says otherwise: the three buttons at
/// the right, as most desktops other than GNOME draw them.
pub const DEFAULT_BUTTON_LAYOUT: &str = ":minimize,maximize,close";

/// A double-click on the title bar when the desktop does not say.
pub const DEFAULT_DOUBLE_CLICK: &str = "toggle-maximize";

/// Whether the app draws its own title bar: on Linux only (Windows and macOS
/// keep their native frames), unless "Use the system title bar" is on.
pub fn use_csd(linux: bool, system_title_bar: bool) -> bool {
    linux && !system_title_bar
}

/// The desktop's `button-layout` (`org.gnome.desktop.wm.preferences`), or
/// the default when it could not be read or is blank. A layout with no
/// colon still means something ("close" is the buttons at the left), so it
/// is passed on as it is.
pub fn button_layout(read: Option<&str>) -> String {
    match read.map(str::trim) {
        Some(s) if !s.is_empty() => s.to_owned(),
        _ => DEFAULT_BUTTON_LAYOUT.to_owned(),
    }
}

/// The desktop's `action-double-click-titlebar`, or maximising when it could
/// not be read; one of GNOME's words, or the default for anything else.
pub fn double_click(read: Option<&str>) -> String {
    const KNOWN: &[&str] = &["toggle-maximize", "toggle-maximize-horizontally", "toggle-maximize-vertically", "minimize", "none", "lower", "menu", "toggle-shade"];
    match read.map(str::trim) {
        Some(s) if KNOWN.contains(&s) => s.to_owned(),
        _ => DEFAULT_DOUBLE_CLICK.to_owned(),
    }
}

/// `{"system_title_bar":true}`: the one setting, as kept in `window.json`.
pub fn settings_text(system_title_bar: bool) -> String {
    format!("{{\"system_title_bar\":{system_title_bar}}}\n")
}

/// The setting read back from `window.json`'s text; off for anything else.
pub fn parse_settings(text: &str) -> bool {
    let compact: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    compact.contains("\"system_title_bar\":true")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csd_on_linux_unless_the_system_bar_is_asked_for() {
        assert!(use_csd(true, false));
        assert!(!use_csd(true, true));
        assert!(!use_csd(false, false));
        assert!(!use_csd(false, true));
    }

    #[test]
    fn layout_falls_back_when_unread_or_blank() {
        assert_eq!(button_layout(None), DEFAULT_BUTTON_LAYOUT);
        assert_eq!(button_layout(Some("")), DEFAULT_BUTTON_LAYOUT);
        assert_eq!(button_layout(Some("   ")), DEFAULT_BUTTON_LAYOUT);
        assert_eq!(button_layout(Some("appmenu:close")), "appmenu:close");
        assert_eq!(button_layout(Some(" close,minimize: ")), "close,minimize:");
        assert_eq!(button_layout(Some("close")), "close");
    }

    #[test]
    fn double_click_keeps_known_words_only() {
        assert_eq!(double_click(None), "toggle-maximize");
        assert_eq!(double_click(Some("minimize")), "minimize");
        assert_eq!(double_click(Some("none")), "none");
        assert_eq!(double_click(Some("lower")), "lower");
        assert_eq!(double_click(Some("something-new")), "toggle-maximize");
    }

    #[test]
    fn settings_round_trip() {
        assert!(parse_settings(&settings_text(true)));
        assert!(!parse_settings(&settings_text(false)));
        assert!(parse_settings("{ \"system_title_bar\" : true }"));
        assert!(!parse_settings(""));
        assert!(!parse_settings("not json"));
    }
}
