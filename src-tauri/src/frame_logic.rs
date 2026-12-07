//! The main window's frame, apart from Tauri (`window_frame.rs` is the
//! front): whether the app draws its own title bar (client-side
//! decorations, Linux) or lays its header bars under macOS's overlay title
//! bar, and what the desktop's title-bar settings read as when the XDG
//! Settings portal (Linux) or the global defaults (macOS) have no answer;
//! and, on Linux, when the page draws the window's rounded corners and
//! shadow, which part of the window then takes the pointer, the frame
//! extents declared to the compositor, and whether the system's title bar
//! can come while the app runs; on Windows, the page's colours for the
//! system's title bar.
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

/// The room the page leaves round the window for its shadow while it draws
/// the frame (`--csd-inset` in `ui/src/state/window-frame.ts`, which keeps
/// the same number): window pixels, whatever the interface scale.
pub const SHADOW_INSET: i32 = 28;

/// How far the resize edges reach out of the window into the shadow, in
/// window pixels (`--csd-grip`): libadwaita's are outside the window too.
pub const RESIZE_GRIP: i32 = 10;

/// Whether the main window is made with an alpha channel (window and
/// webview transparent), which the frame's rounded corners and shadow need:
/// on Linux only, and only where the page draws the title bar (`csd`) --
/// under the system's title bar nothing is ever drawn transparent and an
/// ARGB surface would buy nothing. macOS's would need Tauri's private-API
/// flag and Windows keeps its own frame. `opaque`: `ANOTHERIM_OPAQUE=1`
/// (`opaque_asked`) makes it opaque whatever the frame, so the idle cost
/// of the ARGB surface can be measured (the page then draws square edges
/// and no shadow, as without a compositor).
pub fn use_transparent(linux: bool, csd: bool, opaque: bool) -> bool {
    linux && csd && !opaque
}

/// The environment variable that keeps the main window opaque on Linux.
pub const OPAQUE_VAR: &str = "ANOTHERIM_OPAQUE";

/// Whether `ANOTHERIM_OPAQUE`'s value asks for an opaque window: `1`.
pub fn opaque_asked(value: Option<&str>) -> bool {
    value.map(str::trim) == Some("1")
}

/// The command line's flag for a start without the user's custom CSS
/// (ui/src/state/custom-css.ts, docs/customization.md "Safe mode").
pub const NO_CUSTOM_CSS_FLAG: &str = "--no-custom-css";
/// The same asked of the environment, `ANOTHERIM_NO_CUSTOM_CSS=1`.
pub const NO_CUSTOM_CSS_VAR: &str = "ANOTHERIM_NO_CUSTOM_CSS";

/// Whether this start leaves the custom CSS off: the flag among the
/// arguments, or the variable set to `1`. The main window's page is then
/// opened with `?nocss=1`.
pub fn no_custom_css_asked<S: AsRef<str>>(args: &[S], var: Option<&str>) -> bool {
    args.iter().any(|a| a.as_ref() == NO_CUSTOM_CSS_FLAG) || var.map(str::trim) == Some("1")
}

/// Whether the webview of a window made with an alpha channel paints an
/// opaque background: whenever the frame is not drawn (maximised, full
/// screen, tiled, the system's title bar, no compositor), when every pixel
/// is the page's anyway; transparent again while it floats with the frame.
pub fn view_opaque(alpha: bool, framed: bool) -> bool {
    alpha && !framed
}

/// GDK's tiled bits (`GDK_WINDOW_STATE_TILED` and the four per-edge ones
/// GTK 3.22.23 added), as the window-state event carries them.
pub const GDK_TILED_BITS: u32 = (1 << 8) | (1 << 9) | (1 << 11) | (1 << 13) | (1 << 15);

/// Whether a GDK window state says the window is tiled against any edge.
pub fn tiled(gdk_state_bits: u32) -> bool {
    gdk_state_bits & GDK_TILED_BITS != 0
}

/// Whether the page draws the window's rounded corners and shadow now: it
/// draws the title bar, the window can show what is behind it, and the
/// window floats -- not maximised, full screen or tiled, where a GTK window
/// has square edges and no shadow either. The page decides the same
/// (`drawsFrame` in `ui/src/state/window-frame.ts`).
pub fn draws_frame(csd: bool, transparent: bool, maximized: bool, fullscreen: bool, tiled: bool) -> bool {
    csd && transparent && !maximized && !fullscreen && !tiled
}

/// Whether a touch's resize edges sit inside the drawn frame's shadow
/// (`resize_edge`'s `frame`) on a window that floats (a touch starts no
/// resize of a maximised or full-screen one): the main window's, as
/// `draws_frame` has it. Any other window of the app's (a call's, an XML
/// console's) is made without an alpha channel and has no shadow round it,
/// its edges at its own border.
pub fn touch_frame(main: bool, csd: bool, transparent: bool, tiled: bool) -> bool {
    main && draws_frame(csd, transparent, false, false, tiled)
}

/// The part of a `width`×`height` window that takes the pointer, as
/// `(x, y, width, height)`: while the frame is drawn, the window and its
/// resize edges, so a click on the rest of the shadow reaches what is
/// behind, as with a GTK window; otherwise all of it.
pub fn input_rect(width: i32, height: i32, frame: bool) -> (i32, i32, i32, i32) {
    let width = width.max(0);
    let height = height.max(0);
    if !frame {
        return (0, 0, width, height);
    }
    let edge = (SHADOW_INSET - RESIZE_GRIP).max(0).min(width / 2).min(height / 2);
    (edge, edge, width - 2 * edge, height - 2 * edge)
}

/// The frame extents the window declares to the compositor, as
/// `(left, right, top, bottom)` window pixels (GDK's shadow width: the
/// `_GTK_FRAME_EXTENTS` property on X11, `xdg_surface.set_window_geometry`
/// on Wayland): while the page draws the frame, the margin it leaves round
/// the window for its shadow, `SHADOW_INSET` on every side, the same number
/// as the page's `--csd-inset`; otherwise none. With them the compositor
/// knows the window is the body inside the margin, not the whole
/// transparent surface: GNOME's blur and tint (Blur my Shell), snapping and
/// tiling, the window's screenshot, the Alt+Tab preview and the focus
/// outline take the window's own rectangle, as they do for a GTK window.
/// They follow every change of the frame (maximised, full screen, tiled,
/// the compositor, the setting), as GtkWindow's do: GDK keeps the window's
/// geometry when they change, so the margin it adds to a configured size
/// is taken off again as soon as a maximised or tiled window declares none.
pub fn frame_extents(frame: bool) -> (i32, i32, i32, i32) {
    if frame {
        (SHADOW_INSET, SHADOW_INSET, SHADOW_INSET, SHADOW_INSET)
    } else {
        (0, 0, 0, 0)
    }
}

/// Whether the shell declares the frame extents itself: unless GTK made the
/// window client-decorated (realised with the system's title bar where the
/// compositor draws none), when GtkWindow sets them on every allocation --
/// to none for an undecorated window -- and two setters would resize the
/// window back and forth for ever. Such a window keeps the old way, the
/// margin undeclared, until the next start.
pub fn declares_extents(gtk_client_decorated: bool) -> bool {
    !gtk_client_decorated
}

/// Whether "Use the system title bar" can come on while the app runs: on
/// X11, where the window manager draws it; where GTK draws its own (the
/// window was made with it); or where the Wayland compositor draws title
/// bars. Not on GNOME's Wayland with the window made without GTK's.
pub fn system_frame_live(wayland: bool, gtk_client_decorated: bool, prefers_ssd: bool) -> bool {
    !wayland || gtk_client_decorated || prefers_ssd
}

/// Whether the page keeps its title bar until the next start: the system's
/// is asked for, cannot come now, and the page draws one now.
pub fn holds_title_bar(system_title_bar: bool, live: bool, page_draws_now: bool) -> bool {
    system_title_bar && !live && page_draws_now
}

/// The name macOS keeps the main window's place and size under
/// (`NSWindow.setFrameAutosaveName`: Mac apps reopen where they were).
/// One per profile, so two instances side by side keep a place each.
pub fn main_frame_name(profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("anotherim.main.profile.{name}"),
        None => "anotherim.main".to_owned(),
    }
}

/// Whether the shell paints the native title bar and border in the page's
/// colours (`window_frame.rs`'s `window_caption`): on Windows, where every
/// window keeps the system's frame and Windows 11 takes a caption, caption
/// text and border colour per window (DWM), and on macOS, where the app's
/// appearance (light or dark: the traffic lights, the system title bar,
/// the save panel, the menus) and the windows' background follow the
/// page's theme. On Linux the page draws the title bar, or the
/// system's keeps its theme.
pub fn paints_caption(windows: bool, macos: bool) -> bool {
    windows || macos
}

/// The appearance macOS is told for the page's theme: none while the page
/// follows the system (forcing one would hide the system's own changes
/// from the page, whose `prefers-color-scheme` reads that appearance), else
/// dark or light as the page is (Some(true): dark).
pub fn mac_appearance(dark: bool, follows_system: bool) -> Option<bool> {
    if follows_system { None } else { Some(dark) }
}

/// A colour the page names as `#rrggbb` (or `#rgb`) as Windows' COLORREF,
/// `0x00bbggrr`; none for anything else.
pub fn colorref(css: &str) -> Option<u32> {
    let hex = css.trim().strip_prefix('#')?;
    if !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let (r, g, b) = match hex.len() {
        6 => (
            u32::from_str_radix(&hex[0..2], 16).ok()?,
            u32::from_str_radix(&hex[2..4], 16).ok()?,
            u32::from_str_radix(&hex[4..6], 16).ok()?,
        ),
        3 => {
            let one = |i: usize| u32::from_str_radix(&hex[i..i + 1], 16).map(|v| v * 17);
            (one(0).ok()?, one(1).ok()?, one(2).ok()?)
        }
        _ => return None,
    };
    Some((b << 16) | (g << 8) | r)
}

/// The red, green and blue of a COLORREF (`colorref`).
pub fn rgb_of(colorref: u32) -> (u8, u8, u8) {
    ((colorref & 0xff) as u8, ((colorref >> 8) & 0xff) as u8, ((colorref >> 16) & 0xff) as u8)
}

/// A window edge or corner to resize from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Edge {
    North,
    South,
    East,
    West,
    NorthEast,
    NorthWest,
    SouthEast,
    SouthWest,
}

/// How far the page's resize edges reach into the window, past the shadow.
pub const RESIZE_EDGE_IN: i32 = 6;

/// The edge a touch at `(x, y)` in a `width`×`height` window lands on, if
/// any: where the page's own resize edges are (`aim-window-frame` in
/// `ui/src/views/window-controls.ts`), which it does not let a finger use.
/// While the frame is drawn, `RESIZE_GRIP` out of the window into the
/// shadow and `RESIZE_EDGE_IN` in, the corners `RESIZE_GRIP * 2.6 + 10`
/// square from the same place; otherwise `RESIZE_EDGE_IN` from the window's
/// own edges, the corners 10. Window pixels, as GDK has them.
pub fn resize_edge(width: i32, height: i32, x: f64, y: f64, frame: bool) -> Option<Edge> {
    let grip = if frame { RESIZE_GRIP } else { 0 };
    let at = if frame { (SHADOW_INSET - RESIZE_GRIP).max(0) } else { 0 } as f64;
    let band = (grip + RESIZE_EDGE_IN) as f64;
    let corner = grip as f64 * 2.6 + 10.0;
    let (left, top) = (x - at, y - at);
    let (right, bottom) = (width as f64 - at - x, height as f64 - at - y);
    if left < 0.0 || top < 0.0 || right <= 0.0 || bottom <= 0.0 {
        return None;
    }
    let corner_at = |a: f64, b: f64| a < corner && b < corner;
    Some(if corner_at(top, left) {
        Edge::NorthWest
    } else if corner_at(top, right) {
        Edge::NorthEast
    } else if corner_at(bottom, left) {
        Edge::SouthWest
    } else if corner_at(bottom, right) {
        Edge::SouthEast
    } else if top < band {
        Edge::North
    } else if bottom < band {
        Edge::South
    } else if left < band {
        Edge::West
    } else if right < band {
        Edge::East
    } else {
        return None;
    })
}

/// Whether a mouse press may start a resize on the page's edges
/// (window_frame.rs `take_press`): a single press (not GDK's double or
/// triple, whose first press did) of the first button.
pub fn press_resizes(single: bool, button: Option<u32>) -> bool {
    single && button == Some(1)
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
    fn custom_css_is_off_for_the_flag_or_the_variable() {
        assert!(no_custom_css_asked(&["--no-custom-css"], None));
        assert!(no_custom_css_asked(&["--profile", "x", "--no-custom-css"], None));
        assert!(no_custom_css_asked::<&str>(&[], Some("1")));
        assert!(no_custom_css_asked::<&str>(&[], Some(" 1 ")));
        assert!(!no_custom_css_asked::<&str>(&[], Some("0")));
        assert!(!no_custom_css_asked::<&str>(&[], None));
        assert!(!no_custom_css_asked(&["--no-custom-css=1", "nocss"], Some("")));
    }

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
    fn transparent_on_linux_only_and_only_under_the_pages_title_bar() {
        assert!(use_transparent(true, true, false));
        assert!(!use_transparent(false, true, false));
        assert!(!use_transparent(true, false, false), "the system's title bar: opaque");
        assert!(!use_transparent(true, true, true), "ANOTHERIM_OPAQUE=1: opaque");
        assert!(opaque_asked(Some("1")));
        assert!(opaque_asked(Some(" 1\n")));
        assert!(!opaque_asked(Some("0")));
        assert!(!opaque_asked(Some("")));
        assert!(!opaque_asked(None));
    }

    #[test]
    fn the_view_is_opaque_wherever_no_frame_is_drawn() {
        assert!(!view_opaque(true, true), "floating with the frame: transparent");
        assert!(view_opaque(true, false), "maximised, tiled, the system's title bar: opaque");
        assert!(!view_opaque(false, false), "no alpha channel: nothing to change");
    }

    #[test]
    fn tiled_reads_any_of_gdks_tiled_bits() {
        assert!(!tiled(0));
        // GDK_WINDOW_STATE_MAXIMIZED, FOCUSED: not tiled.
        assert!(!tiled((1 << 2) | (1 << 7)));
        assert!(tiled(1 << 8));
        // GNOME's half tiling: left-tiled alone (with its resizable bits).
        assert!(tiled((1 << 13) | (1 << 14)));
        assert!(tiled(1 << 9));
        assert!(tiled(1 << 11));
        assert!(tiled(1 << 15));
        // The *_RESIZABLE bits alone are not tiling.
        assert!(!tiled((1 << 10) | (1 << 12) | (1 << 14) | (1 << 16)));
    }

    #[test]
    fn the_frame_is_drawn_only_round_a_floating_transparent_csd_window() {
        assert!(draws_frame(true, true, false, false, false));
        assert!(!draws_frame(false, true, false, false, false), "system title bar");
        assert!(!draws_frame(true, false, false, false, false), "no alpha channel");
        assert!(!draws_frame(true, true, true, false, false), "maximised");
        assert!(!draws_frame(true, true, false, true, false), "full screen");
        assert!(!draws_frame(true, true, false, false, true), "tiled");
    }

    #[test]
    fn a_touch_finds_the_frame_round_the_main_window_alone() {
        assert!(touch_frame(true, true, true, false));
        assert!(!touch_frame(true, true, true, true), "tiled");
        assert!(!touch_frame(true, true, false, false), "no alpha channel");
        assert!(!touch_frame(false, true, true, false), "a call or console window has no shadow");
    }

    #[test]
    fn input_takes_the_window_and_its_resize_edges_while_framed() {
        assert_eq!(input_rect(800, 600, false), (0, 0, 800, 600));
        let e = SHADOW_INSET - RESIZE_GRIP;
        assert_eq!(input_rect(800, 600, true), (e, e, 800 - 2 * e, 600 - 2 * e));
        // Never inside out, however small.
        assert_eq!(input_rect(10, 30, true), (5, 5, 0, 20));
        assert_eq!(input_rect(-1, 5, false), (0, 0, 0, 5));
    }

    #[test]
    fn extents_are_the_margin_while_the_frame_is_drawn() {
        assert_eq!(frame_extents(true), (SHADOW_INSET, SHADOW_INSET, SHADOW_INSET, SHADOW_INSET));
        assert_eq!(frame_extents(false), (0, 0, 0, 0));
        // Each window state as the shell reads it: only a floating window
        // with the page's title bar on a compositor declares a margin.
        let declared = |csd, transparent, maximized, fullscreen, tiled| frame_extents(draws_frame(csd, transparent, maximized, fullscreen, tiled)).0;
        assert_eq!(declared(true, true, false, false, false), 28);
        assert_eq!(declared(true, true, true, false, false), 0, "maximised");
        assert_eq!(declared(true, true, false, true, false), 0, "full screen");
        assert_eq!(declared(true, true, false, false, true), 0, "tiled");
        assert_eq!(declared(true, false, false, false, false), 0, "no compositor");
        assert_eq!(declared(false, true, false, false, false), 0, "system title bar");
        // The pointer region and the resize edges sit inside the declared
        // margin: the window takes nothing outside it but its grips.
        let (x, y, w, h) = input_rect(1156, 776, true);
        let (l, r, t, b) = frame_extents(true);
        assert_eq!((x, y), (l - RESIZE_GRIP, t - RESIZE_GRIP));
        assert_eq!((w, h), (1156 - l - r + 2 * RESIZE_GRIP, 776 - t - b + 2 * RESIZE_GRIP));
    }

    #[test]
    fn extents_are_declared_unless_gtk_draws_the_frame() {
        assert!(declares_extents(false));
        assert!(!declares_extents(true));
    }

    #[test]
    fn the_system_title_bar_comes_live_unless_nothing_can_draw_it() {
        assert!(system_frame_live(false, false, false), "X11: the window manager");
        assert!(system_frame_live(true, true, false), "GTK's own, made with it");
        assert!(system_frame_live(true, false, true), "a compositor that draws title bars");
        assert!(!system_frame_live(true, false, false), "GNOME on Wayland, made without GTK's");
    }

    #[test]
    fn the_page_holds_its_title_bar_until_the_next_start() {
        assert!(holds_title_bar(true, false, true));
        assert!(!holds_title_bar(false, false, true), "turned off: nothing to wait for");
        assert!(!holds_title_bar(true, true, true), "comes now");
        assert!(!holds_title_bar(true, false, false), "the system's is already there");
    }

    #[test]
    fn the_main_window_keeps_its_place_per_profile() {
        assert_eq!(main_frame_name(None), "anotherim.main");
        assert_eq!(main_frame_name(Some("work")), "anotherim.main.profile.work");
    }

    #[test]
    fn caption_painted_on_windows_and_macos() {
        assert!(paints_caption(true, false));
        assert!(paints_caption(false, true));
        assert!(!paints_caption(false, false));
    }

    #[test]
    fn the_mac_appearance_is_forced_only_off_the_system_theme() {
        assert_eq!(mac_appearance(true, true), None);
        assert_eq!(mac_appearance(false, true), None);
        assert_eq!(mac_appearance(true, false), Some(true));
        assert_eq!(mac_appearance(false, false), Some(false));
    }

    #[test]
    fn colorref_is_bgr() {
        assert_eq!(colorref("#1b1b1b"), Some(0x001b1b1b));
        assert_eq!(colorref("#2c6bed"), Some(0x00ed6b2c));
        assert_eq!(colorref(" #FFFFFF "), Some(0x00ffffff));
        assert_eq!(colorref("#fa0"), Some(0x0000aaff));
        assert_eq!(colorref("1b1b1b"), None);
        assert_eq!(colorref("#12345"), None);
        assert_eq!(colorref("#gggggg"), None);
        assert_eq!(colorref("rgb(1, 2, 3)"), None);
        assert_eq!(colorref("#+1+2+3"), None);
        assert_eq!(rgb_of(0x00ed6b2c), (0x2c, 0x6b, 0xed));
    }

    #[test]
    fn settings_round_trip() {
        assert!(parse_settings(&settings_text(true)));
        assert!(!parse_settings(&settings_text(false)));
        assert!(parse_settings("{ \"system_title_bar\" : true }"));
        assert!(!parse_settings(""));
        assert!(!parse_settings("not json"));
    }

    #[test]
    fn resize_edges_where_the_page_draws_them_with_the_frame() {
        // 18px of shadow nobody can touch, then 16px of edge, corners 36px square.
        assert_eq!(resize_edge(400, 300, 10.0, 150.0, true), None);
        assert_eq!(resize_edge(400, 300, 18.0, 150.0, true), Some(Edge::West));
        assert_eq!(resize_edge(400, 300, 33.9, 150.0, true), Some(Edge::West));
        assert_eq!(resize_edge(400, 300, 34.0, 150.0, true), None);
        assert_eq!(resize_edge(400, 300, 375.0, 150.0, true), Some(Edge::East));
        assert_eq!(resize_edge(400, 300, 200.0, 20.0, true), Some(Edge::North));
        assert_eq!(resize_edge(400, 300, 200.0, 280.0, true), Some(Edge::South));
        assert_eq!(resize_edge(400, 300, 50.0, 50.0, true), Some(Edge::NorthWest));
        assert_eq!(resize_edge(400, 300, 360.0, 20.0, true), Some(Edge::NorthEast));
        assert_eq!(resize_edge(400, 300, 20.0, 270.0, true), Some(Edge::SouthWest));
        assert_eq!(resize_edge(400, 300, 380.0, 280.0, true), Some(Edge::SouthEast));
        assert_eq!(resize_edge(400, 300, 200.0, 150.0, true), None);
        assert_eq!(resize_edge(400, 300, 395.0, 150.0, true), None);
    }

    #[test]
    fn a_single_press_of_the_first_button_resizes() {
        assert!(press_resizes(true, Some(1)));
        assert!(!press_resizes(false, Some(1)));
        assert!(!press_resizes(true, Some(2)));
        assert!(!press_resizes(true, Some(3)));
        assert!(!press_resizes(true, None));
    }

    #[test]
    fn resize_edges_at_the_window_without_the_frame() {
        assert_eq!(resize_edge(400, 300, 0.0, 150.0, false), Some(Edge::West));
        assert_eq!(resize_edge(400, 300, 5.9, 150.0, false), Some(Edge::West));
        assert_eq!(resize_edge(400, 300, 6.0, 150.0, false), None);
        assert_eq!(resize_edge(400, 300, 399.0, 150.0, false), Some(Edge::East));
        assert_eq!(resize_edge(400, 300, 9.0, 9.0, false), Some(Edge::NorthWest));
        assert_eq!(resize_edge(400, 300, 12.0, 3.0, false), Some(Edge::North));
        assert_eq!(resize_edge(400, 300, 400.0, 150.0, false), None);
    }
}
