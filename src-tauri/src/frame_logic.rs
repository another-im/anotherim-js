//! The main window's frame, apart from Tauri (`window_frame.rs` is the
//! front): whether the app draws its own title bar (client-side
//! decorations, Linux) or lays its header bars under macOS's overlay title
//! bar, and what the desktop's title-bar settings read as when the XDG
//! Settings portal (Linux) or the global defaults (macOS) have no answer.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview. The
//! button layout itself is parsed by the page (`ui/src/state/window-frame.ts`),
//! which draws the buttons; the shell hands it the desktop's string as read.

/// GNOME's `button-layout` when nothing says otherwise: the three buttons at
/// the right, as most desktops other than GNOME draw them.
pub const DEFAULT_BUTTON_LAYOUT: &str = ":minimize,maximize,close";

/// A double-click on the title bar when the desktop does not say.
pub const DEFAULT_DOUBLE_CLICK: &str = "toggle-maximize";

/// Whether the app draws its own title bar: on Linux only (Windows keeps its
/// native frame, macOS gets the overlay below), unless "Use the system title
/// bar" is on.
pub fn use_csd(linux: bool, system_title_bar: bool) -> bool {
    linux && !system_title_bar
}

/// Whether the main window gets macOS's overlay title bar (the traffic
/// lights over the page's header bars, no title): on macOS only, unless
/// "Use the system title bar" is on.
pub fn use_overlay(macos: bool, system_title_bar: bool) -> bool {
    macos && !system_title_bar
}

/// The room the page's leftmost header bar leaves the overlay's traffic
/// lights (`window_frame.rs` measures them; `--traffic-lights` in
/// `ui/src/state/window-frame.ts`): up to the zoom button's right edge and
/// as much air again as macOS leaves before the close button, so the
/// buttons sit apart from the avatar as they do from the window's edge.
pub fn traffic_lights_inset(zoom_right: f64) -> f64 {
    (zoom_right + TRAFFIC_LIGHTS_AIR).ceil()
}

/// The air after the zoom button (`traffic_lights_inset`).
pub const TRAFFIC_LIGHTS_AIR: f64 = 14.0;

/// macOS's "double-click a window's title bar to" (System Settings,
/// Desktop & Dock) as one of the words the page knows: the global
/// `AppleActionOnDoubleClick` (`Maximize` is zoom, `Fill` the newer fill,
/// both zoom here; `Minimize`; `None`), else the older
/// `AppleMiniaturizeOnDoubleClick` (`1` minimises), else zoom, macOS's
/// default.
pub fn mac_double_click(action: Option<&str>, miniaturize: Option<&str>) -> String {
    let word = match action.map(str::trim) {
        Some("Maximize" | "Fill" | "Zoom") => "toggle-maximize",
        Some("Minimize") => "minimize",
        Some("None") => "none",
        _ => match miniaturize.map(str::trim) {
            Some("1" | "true" | "YES") => "minimize",
            _ => DEFAULT_DOUBLE_CLICK,
        },
    };
    word.to_owned()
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
    fn traffic_lights_inset_is_the_buttons_and_some_air() {
        assert_eq!(traffic_lights_inset(74.0), 88.0);
        // Whole pixels, rounded up, so the avatar never overlaps.
        assert_eq!(traffic_lights_inset(80.3), 95.0);
    }

    #[test]
    fn overlay_on_macos_unless_the_system_bar_is_asked_for() {
        assert!(use_overlay(true, false));
        assert!(!use_overlay(true, true));
        assert!(!use_overlay(false, false));
        assert!(!use_overlay(false, true));
    }

    #[test]
    fn mac_double_click_reads_the_global_defaults() {
        // Nothing set: zoom, macOS's default.
        assert_eq!(mac_double_click(None, None), "toggle-maximize");
        assert_eq!(mac_double_click(Some("Maximize\n"), None), "toggle-maximize");
        assert_eq!(mac_double_click(Some("Fill"), None), "toggle-maximize");
        assert_eq!(mac_double_click(Some("Minimize"), None), "minimize");
        assert_eq!(mac_double_click(Some(" None "), None), "none");
        // The newer key wins over the older one.
        assert_eq!(mac_double_click(Some("Maximize"), Some("1")), "toggle-maximize");
        assert_eq!(mac_double_click(None, Some("1\n")), "minimize");
        assert_eq!(mac_double_click(None, Some("0")), "toggle-maximize");
        // An answer it does not know: the older key, then zoom.
        assert_eq!(mac_double_click(Some("Something"), Some("1")), "minimize");
        assert_eq!(mac_double_click(Some(""), None), "toggle-maximize");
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
