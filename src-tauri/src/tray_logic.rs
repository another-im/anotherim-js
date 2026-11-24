//! The system tray's decisions and its icon's pixels, apart from Tauri
//! (`tray.rs` is the front): which badge an unread count wears, the badged
//! icon drawn over the app's, what closing the main window does (hide to
//! the tray or quit), the Show / Hide item's word, and which menu item
//! was picked.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview.
//!
//! The badge is drawn here at run time rather than shipped as a picture:
//! a small filled circle over the icon the app already carries, so no image
//! crate is needed to make it.

/// The side of the tray's picture, in pixels. A panel draws it at 16 to 24
/// logical pixels; 64 leaves room for a 2× or 3× screen.
pub const ICON_SIZE: u32 = 64;

/// The tray picture's side on Windows: the small-icon metric
/// (`GetSystemMetrics(SM_CXSMICON)`, 16 at 100 %, 20 at 125 %, 24 at
/// 150 %, ...), so the shell shows it pixel for pixel rather than scaling
/// [`ICON_SIZE`] down into a blur; [`ICON_SIZE`] when the metric is not
/// known, and never more.
pub fn windows_icon_size(metric: i32) -> u32 {
    if metric <= 0 { ICON_SIZE } else { (metric as u32).clamp(16, ICON_SIZE) }
}

/// The word in `WM_SETTINGCHANGE`'s lParam as Windows switches between
/// light and dark (by hand or on a schedule) or changes the accent colour.
pub const THEME_CHANGED: &str = "ImmersiveColorSet";

/// Whether the taskbar is light: `SystemUsesLightTheme` under
/// `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`
/// is 1. Missing (Windows 10 before 1903, whose taskbar is always dark) or
/// anything else: dark.
pub fn light_taskbar(system_uses_light_theme: Option<u32>) -> bool {
    system_uses_light_theme == Some(1)
}

/// What the icon shows of the unread count: a dot or nothing. No digits
/// (the user: "do not try to draw notification count in a tray
/// (appindicator) - just draw small red circle in the badge place"); the
/// count is the window title's and the launcher's (`badge.rs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Badge {
    /// Nothing unread: the app's icon alone.
    None,
    /// Something unread: a small red dot at the bottom right.
    Dot,
}

/// The badge for a total unread count. The icon is swapped only when this
/// changes, so a count moving from 1 to 15 costs nothing.
pub fn badge_for(unread: u32) -> Badge {
    if unread == 0 { Badge::None } else { Badge::Dot }
}

/// How the badge is painted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paint {
    /// The tinted glyph (Linux, Windows): a red dot.
    Colour,
    /// macOS's template image, which the menu bar draws from its alpha
    /// alone in its own colour: an opaque dot.
    Template,
}

/// The dot's red, GNOME's `#e01b24`.
const RED: [u8; 3] = [0xe0, 0x1b, 0x24];

/// The glyph's colour on a panel: black on a light one, white on a dark
/// one -- Windows' taskbar as it says, a Linux panel as the desktop
/// portal's colour scheme says (`linux_light_panel`).
pub fn glyph_colour(light_panel: bool) -> [u8; 3] {
    if light_panel { [0, 0, 0] } else { [255, 255, 255] }
}

/// The desktop portal's `org.freedesktop.appearance` `color-scheme` for
/// "prefer light".
pub const PREFER_LIGHT: u32 = 2;

/// Whether a Linux panel is light, from the desktop portal's colour scheme
/// (`color_scheme`) and `XDG_CURRENT_DESKTOP` (linux-12, 2026-11-02):
/// light where the scheme prefers light (KDE Plasma's Breeze, a light
/// XFCE, Cinnamon or MATE theme as their portals report it), except on
/// GNOME, whose top bar is dark in either scheme. No scheme, or "no
/// preference": dark, as before.
pub fn linux_light_panel(color_scheme: Option<u32>, current_desktop: &str) -> bool {
    let gnome = current_desktop.split(':').any(|d| d.trim().eq_ignore_ascii_case("GNOME"));
    color_scheme == Some(PREFER_LIGHT) && !gnome
}

/// `px` (RGBA) in one colour, its alpha kept: the monochrome glyph
/// (`icons/tray-template.png`, black) as a symbolic icon for the panel,
/// with no tile or circle behind it.
pub fn tint(px: &mut [u8], rgb: [u8; 3]) {
    for p in px.chunks_exact_mut(4) {
        p[..3].copy_from_slice(&rgb);
    }
}

/// Downscale a square or oblong RGBA picture to `size`×`size` by averaging
/// the source pixels each target pixel covers, colour weighted by alpha so a
/// transparent edge does not darken. A source smaller than the target is
/// sampled nearest-neighbour instead.
pub fn downscale(src: &[u8], width: u32, height: u32, size: u32) -> Vec<u8> {
    let (w, h, s) = (width as usize, height as usize, size as usize);
    let mut out = vec![0u8; s * s * 4];
    if w == 0 || h == 0 || src.len() < w * h * 4 {
        return out;
    }
    for ty in 0..s {
        let y0 = ty * h / s;
        let y1 = ((ty + 1) * h / s).max(y0 + 1).min(h);
        for tx in 0..s {
            let x0 = tx * w / s;
            let x1 = ((tx + 1) * w / s).max(x0 + 1).min(w);
            let (mut r, mut g, mut b, mut a, mut n) = (0u64, 0u64, 0u64, 0u64, 0u64);
            for y in y0..y1 {
                for x in x0..x1 {
                    let p = &src[(y * w + x) * 4..(y * w + x) * 4 + 4];
                    let pa = u64::from(p[3]);
                    r += u64::from(p[0]) * pa;
                    g += u64::from(p[1]) * pa;
                    b += u64::from(p[2]) * pa;
                    a += pa;
                    n += 1;
                }
            }
            let o = &mut out[(ty * s + tx) * 4..(ty * s + tx) * 4 + 4];
            if a > 0 {
                o[0] = (r / a) as u8;
                o[1] = (g / a) as u8;
                o[2] = (b / a) as u8;
            }
            o[3] = (a / n) as u8;
        }
    }
    out
}


/// Where the dot sits on a `size` icon: its centre and radius, at the
/// bottom right, where Mattermost's and Slack's tray icons put theirs (the
/// user, 2026-10-05: "red badge in tray, you need to place it right bottom
/// corner like mattermost").
pub fn badge_circle(size: u32) -> (f32, f32, f32) {
    let s = size as f32;
    let r = s * 5.0 / 32.0;
    (s - r - 1.0, s - r - 1.0, r)
}

/// How much of the pixel at (`x`, `y`) lies within `r` of (`cx`, `cy`),
/// 0 to 16, by sampling it on a 4×4 grid.
fn coverage(x: usize, y: usize, cx: f32, cy: f32, r: f32) -> u32 {
    let mut n = 0;
    for sy in 0..4 {
        for sx in 0..4 {
            let px = x as f32 + (sx as f32 + 0.5) / 4.0 - cx;
            let py = y as f32 + (sy as f32 + 0.5) / 4.0 - cy;
            if px * px + py * py <= r * r {
                n += 1;
            }
        }
    }
    n
}

/// The icon with its dot: `base` is `size`×`size` RGBA. A ring around the
/// dot is cut out of the icon so the dot stands clear of it, as in the
/// design's `another-im-symbolic-unread.svg`. `Badge::None` is the icon
/// unchanged.
pub fn compose(base: &[u8], size: u32, badge: Badge, paint: Paint) -> Vec<u8> {
    let mut px = base.to_vec();
    let s = size as usize;
    if badge == Badge::None || px.len() < s * s * 4 {
        return px;
    }
    let (cx, cy, r) = badge_circle(size);
    let gap = (size as f32 / 32.0).max(1.0);
    let fill: [u8; 4] = match paint {
        Paint::Colour => [RED[0], RED[1], RED[2], 255],
        Paint::Template => [0, 0, 0, 255],
    };
    for y in 0..s {
        for x in 0..s {
            let ring = coverage(x, y, cx, cy, r + gap);
            if ring == 0 {
                continue;
            }
            let disc = coverage(x, y, cx, cy, r);
            let p = &mut px[(y * s + x) * 4..(y * s + x) * 4 + 4];
            // The icon under the ring goes; the disc is laid in its place.
            let kept = u32::from(p[3]) * (16 - ring) / 16;
            let a = kept + 255 * disc / 16;
            if a == 0 {
                p.copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            for c in 0..3 {
                let under = u32::from(p[c]) * kept;
                let over = u32::from(fill[c]) * 255 * disc / 16;
                p[c] = ((under + over) / a).min(255) as u8;
            }
            p[3] = a.min(255) as u8;
        }
    }
    px
}

/// What closing the main window (its X, Alt+F4, Cmd+W) does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseAction {
    /// Hidden, the app running on, connected, behind the tray icon.
    HideToTray,
    /// The app quits, the backend with it.
    Quit,
}

/// The desktop's own list of apps running in the background, where there is
/// no tray to show (linux-8, 2026-11-02): the Flatpak asks the XDG Background
/// portal, and GNOME lists the app it allowed under "Background Apps" in
/// its quick settings, from where it is reopened or quit. That counts as
/// shown (the supervisor's ruling R2 on the 2026-10-12 rule "nothing left
/// running unseen"). Outside the Flatpak it stays `None`: GNOME's list is of
/// sandboxed apps.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Background {
    /// No such list here (no portal, not the Flatpak), or the person refused.
    #[default]
    None,
    /// The portal is there, not yet asked: "Stay connected" may be turned
    /// on, and asks it.
    Possible,
    /// Allowed: the app is listed among the background apps.
    Granted,
}

impl Background {
    /// The page's word for it (tray.ts `background`).
    pub fn word(self) -> &'static str {
        match self {
            Background::None => "",
            Background::Possible => "possible",
            Background::Granted => "granted",
        }
    }
}

/// The tray's state as the close and the preferences read it: whether the
/// system can show the icon at all (`supported`: the icon was made, and on
/// Linux a StatusNotifierWatcher is there to show it), the two settings,
/// "Show icon in the tray" and "Stay connected when closed", and where there
/// is no icon, the desktop's background apps (`background`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TrayState {
    pub supported: bool,
    pub show_icon: bool,
    pub stay_connected: bool,
    pub background: Background,
}

impl TrayState {
    /// The icon is on the panel now.
    pub fn icon_shown(self) -> bool {
        self.supported && self.show_icon
    }

    /// A hidden window can be found again: the icon is shown, or the
    /// desktop lists the app among its background apps.
    pub fn can_bring_back(self) -> bool {
        self.icon_shown() || self.background == Background::Granted
    }

    /// "Stay connected when closed" can be turned on: only while the icon is
    /// there to bring the window back (the user, 2026-10-12), or the desktop
    /// lists background apps (or may, once asked).
    pub fn stay_available(self) -> bool {
        self.icon_shown() || self.background != Background::None
    }

    /// The setting as it acts: on only while something brings the window back.
    pub fn stays_connected(self) -> bool {
        self.can_bring_back() && self.stay_connected
    }

    /// Where the window closed with the setting on is found again: "tray",
    /// "background" (the desktop's background apps), or "" (nowhere: the
    /// setting is unavailable).
    pub fn kept_in(self) -> &'static str {
        if self.icon_shown() {
            "tray"
        } else if self.background != Background::None {
            "background"
        } else {
            ""
        }
    }

    /// Whether the Background portal is to be asked now: not yet asked, and
    /// wanted -- for the Flatpak's autostart (`autostart`), which only the
    /// portal can write, or to stay connected with no icon shown.
    pub fn asks_background(self, autostart: bool) -> bool {
        self.background == Background::Possible && (autostart || (self.stay_connected && !self.icon_shown()))
    }

    /// Closing hides (to the tray, or among the desktop's background apps)
    /// only with something to bring it back and "Stay connected when closed"
    /// on; anything else quits, so the app is never left running hidden
    /// with nothing to bring it back (the user, 2026-10-12: a hidden process
    /// with no tray at all).
    pub fn close_action(self) -> CloseAction {
        if self.stays_connected() { CloseAction::HideToTray } else { CloseAction::Quit }
    }

    /// A window hidden at start (`--background`, the session's autostart)
    /// may stay hidden only on the same terms; otherwise it is shown.
    pub fn may_start_hidden(self) -> bool {
        self.stays_connected()
    }
}

/// Whether the tray can be offered at all: the icon was made, and something
/// shows it.
pub fn tray_supported(built: bool, host: bool) -> bool {
    built && host
}

/// The settings' defaults: the icon on wherever the system shows one; and
/// staying connected on by default on Windows and Linux while that icon is
/// shown ([`stay_connected`]), off on macOS.
pub const DEFAULT_SHOW_ICON: bool = true;

/// "Stay connected when closed" on by default here: Windows and Linux, the
/// desktops with no push of their own for the app (no WNS; UnifiedPush only
/// where a distributor is installed), so the tray is what keeps the
/// messages coming (the user, 2026-11-16: the tray agent, as Linux's
/// notify-send, rather than WNS). `os` is `std::env::consts::OS`.
pub fn stays_by_default(os: &str) -> bool {
    matches!(os, "windows" | "linux")
}

/// "Stay connected when closed" as it reads now: what the person chose, once
/// they have; until then the platform's default ([`stays_by_default`]), and
/// only while the tray icon is shown -- with no tray host, the Flatpak's
/// Background portal is asked only when the person turns it on, as before.
pub fn stay_connected(stored: Option<bool>, by_default: bool, icon_shown: bool) -> bool {
    stored.unwrap_or(by_default && icon_shown)
}

/// The stored "Stay connected when closed" on a start after an update: the
/// person's choice once made; else on when either of the two settings it
/// replaced was ("Close to tray", the tray's, and "Keep running in the
/// background", `background.json`'s), so a user who kept the app running
/// still does; else unset, the default's.
pub fn migrated_stay_connected(stored: Option<bool>, close_to_tray: Option<bool>, hide_on_close: bool) -> Option<bool> {
    stored.or((close_to_tray == Some(true) || hide_on_close).then_some(true))
}

/// Whether the autostart's default may be applied now (background.rs
/// `with_tray`): only while the tray icon is on the panel, so the app never
/// starts at login to stay in the background with no icon to show for it
/// (the user, 2026-11-16) -- not on a Linux desktop without a tray host,
/// not with "Show icon in the tray" off, not on the strength of the
/// desktop's background apps alone.
pub fn autostart_default_now(state: TrayState) -> bool {
    state.icon_shown()
}

/// Whether a hidden main window has to be shown: never left hidden with no
/// icon to bring it back (the tray host went, the icon was turned off, it
/// could not be made), nor kept hidden from a `--background` start
/// (`start_pending`, until the tray's state is first known) unless closing
/// would hide it too. A start for a push (`--unifiedpush`) is left alone:
/// it makes its window on a notice's click, shown (app.rs `rise`).
pub fn show_hidden_window(window_visible: bool, state: TrayState, start_pending: bool, push_start: bool) -> bool {
    !window_visible && !push_start && (!state.can_bring_back() || (start_pending && !state.may_start_hidden()))
}

/// What the Show / Hide item (and a left double-click on the icon) does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Toggle {
    Show,
    Hide,
}

/// A window on screen is hidden; a hidden or minimised one is brought up.
pub fn toggle_action(visible: bool, minimized: bool) -> Toggle {
    if visible && !minimized { Toggle::Hide } else { Toggle::Show }
}

/// A click on the tray icon, as the platform reports it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconClick {
    /// The left button let go after a single press.
    Left,
    /// The left button pressed twice in the system's double-click time.
    LeftDouble,
    /// Any other button, single or double.
    Other,
    /// A StatusNotifierItem's `Activate` (Linux, the app's own item,
    /// tray_sni.rs): the host's left click, already told apart from the
    /// right one, which opens the item's menu.
    Activate,
}

/// Whether a click on the icon shows or hides the window. On Windows a
/// left double-click only (lane TR, 2026-11-24, a tester's request): a
/// single left click does nothing, so the double one that follows it is
/// not spoilt by a toggle on its first half; the menu is the right
/// click's. On Linux the StatusNotifierItem's `Activate`, a single left
/// click there (lane TL; SNI has no double-click). macOS opens the menu on
/// a click itself, and Linux's AppIndicator fallback reports no clicks at
/// all (tray.rs).
pub fn click_toggles(click: IconClick) -> bool {
    matches!(click, IconClick::LeftDouble | IconClick::Activate)
}

/// The StatusNotifierItem's `Id`: the one libayatana-appindicator gave
/// the icon under tauri's tray-icon (`"tray-icon tray app " + "main"`), so
/// a panel's choices kept by it (KDE's "always shown") carry over to the
/// app's own item.
pub const SNI_ID: &str = "tray-icon tray app main";

/// The bus names the app's StatusNotifierItem tries, in order: its own
/// well-known `org.kde.StatusNotifierItem-<pid>-<n>` as the specification
/// has it (`true`), then the connection's unique name (`false`), which
/// every watcher takes as well and which needs no `--own-name` in a
/// sandbox. In the Flatpak straight to the unique name: owning the
/// well-known one there would need a wildcard bus-name permission.
pub fn sni_name_attempts(in_flatpak: bool) -> &'static [bool] {
    if in_flatpak { &[false] } else { &[true, false] }
}

/// A word as a dbusmenu item's label (the StatusNotifierItem's menu):
/// `_` marks a mnemonic there, so a literal one is doubled; `&` is plain.
pub fn dbusmenu_text(word: &str) -> String {
    word.replace('_', "__")
}

/// RGBA pixels as a StatusNotifierItem's `IconPixmap` wants them: ARGB32
/// in network byte order, each pixel `[a, r, g, b]`.
pub fn argb32(rgba: &[u8]) -> Vec<u8> {
    rgba.chunks_exact(4).flat_map(|p| [p[3], p[0], p[1], p[2]]).collect()
}

/// The menu's words, in the page's language once it has said them
/// (`tray_labels`); English until then.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Labels {
    pub show: String,
    pub hide: String,
    pub status: String,
    pub online: String,
    pub away: String,
    pub dnd: String,
    pub offline: String,
    pub quit: String,
}

impl Default for Labels {
    fn default() -> Self {
        Self {
            show: "Show window".into(),
            hide: "Hide window".into(),
            status: "Status".into(),
            online: "Online".into(),
            away: "Away".into(),
            dnd: "Do not disturb".into(),
            offline: "Offline".into(),
            quit: "Quit".into(),
        }
    }
}

/// A word the page sent, or the one in force when it sent none, an empty
/// one or one too long for a menu.
pub fn label_or(given: Option<&str>, current: &str) -> String {
    match given.map(str::trim) {
        Some(t) if !t.is_empty() && t.chars().count() <= 80 && !t.chars().any(char::is_control) => t.to_owned(),
        _ => current.to_owned(),
    }
}

/// A word as a menu item's text: `&` marks a mnemonic there, so a literal
/// one is doubled.
pub fn menu_text(word: &str) -> String {
    word.replace('&', "&&")
}

/// The Show / Hide item's word for the window's state.
pub fn toggle_label(labels: &Labels, visible: bool, minimized: bool) -> &str {
    match toggle_action(visible, minimized) {
        Toggle::Hide => &labels.hide,
        Toggle::Show => &labels.show,
    }
}

/// The menu items' ids.
pub const ID_TOGGLE: &str = "tray-toggle";
pub const ID_QUIT: &str = "tray-quit";
pub const ID_STATUS_PREFIX: &str = "tray-status-";

/// The four statuses the submenu offers, as the page reads them: three
/// shows of `presence set` and `offline`, every account disconnected.
pub const STATUSES: [&str; 4] = ["available", "away", "dnd", "offline"];

/// What a picked menu item asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MenuAction {
    Toggle,
    Status(&'static str),
    Quit,
}

pub fn status_id(show: &str) -> String {
    format!("{ID_STATUS_PREFIX}{show}")
}

pub fn menu_action(id: &str) -> Option<MenuAction> {
    match id {
        ID_TOGGLE => Some(MenuAction::Toggle),
        ID_QUIT => Some(MenuAction::Quit),
        _ => {
            let show = id.strip_prefix(ID_STATUS_PREFIX)?;
            STATUSES.iter().find(|s| **s == show).map(|s| MenuAction::Status(s))
        }
    }
}

/// The words of macOS's menu bar and Dock menu (app_menu.rs, macos-15),
/// by the key the page names them under (`ui/src/state/tray.ts`,
/// `menuWords`), with the English each falls back to until the page has
/// said them.
pub const MENU_WORDS: [(&str, &str); 21] = [
    ("about", "About another.im"),
    ("settings", "Settings…"),
    ("services", "Services"),
    ("hide", "Hide another.im"),
    ("hide_others", "Hide Others"),
    ("show_all", "Show All"),
    ("quit", "Quit another.im"),
    ("edit", "Edit"),
    ("undo", "Undo"),
    ("redo", "Redo"),
    ("cut", "Cut"),
    ("copy", "Copy"),
    ("paste", "Paste"),
    ("select_all", "Select All"),
    ("view", "View"),
    ("full_screen", "Enter Full Screen"),
    ("window", "Window"),
    ("minimize", "Minimize"),
    ("zoom", "Zoom"),
    ("new_window", "New Window"),
    ("close_window", "Close Window"),
];

/// The menu word `key` as the page gave it in `given`, else its English
/// (`MENU_WORDS`), as a menu item's text. A key the table does not know is
/// itself.
pub fn menu_word(given: &std::collections::BTreeMap<String, String>, key: &str) -> String {
    let fallback = MENU_WORDS.iter().find(|(k, _)| *k == key).map_or(key, |(_, w)| *w);
    menu_text(&label_or(given.get(key).map(String::as_str), fallback))
}

/// The menu bar's and the Dock menu's own items, which the page carries out.
pub const ID_APP_SETTINGS: &str = "app-settings";
pub const ID_APP_NEW_WINDOW: &str = "app-new-window";

/// What a picked item of the app's own menus asks of the page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppMenuPick {
    /// Settings… (Cmd+,): the page's Settings.
    Settings,
    /// New Window: another page window on the account in front.
    NewWindow,
}

impl AppMenuPick {
    /// As the page reads it (`app-menu://pick`'s `what`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::NewWindow => "new-window",
        }
    }
}

pub fn app_menu_pick(id: &str) -> Option<AppMenuPick> {
    match id {
        ID_APP_SETTINGS => Some(AppMenuPick::Settings),
        ID_APP_NEW_WINDOW => Some(AppMenuPick::NewWindow),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_linux_panel_is_light_where_the_scheme_prefers_light_but_on_gnome() {
        assert!(linux_light_panel(Some(PREFER_LIGHT), "KDE"));
        assert!(linux_light_panel(Some(PREFER_LIGHT), "XFCE"));
        assert!(!linux_light_panel(Some(1), "KDE"), "prefer dark");
        assert!(!linux_light_panel(Some(0), "KDE"), "no preference");
        assert!(!linux_light_panel(None, "KDE"), "no portal");
        assert!(!linux_light_panel(Some(PREFER_LIGHT), "GNOME"));
        assert!(!linux_light_panel(Some(PREFER_LIGHT), "ubuntu:GNOME"));
        assert!(linux_light_panel(Some(PREFER_LIGHT), ""));
    }

    #[test]
    fn the_menu_bar_words_fall_back_to_english() {
        use std::collections::BTreeMap;
        let mut given = BTreeMap::new();
        assert_eq!(menu_word(&given, "settings"), "Settings…");
        assert_eq!(menu_word(&given, "quit"), "Quit another.im");
        given.insert("settings".to_owned(), "Настройки…".to_owned());
        given.insert("edit".to_owned(), "  ".to_owned());
        given.insert("cut".to_owned(), "Cut\nme".to_owned());
        given.insert("copy".to_owned(), "Copy & Paste".to_owned());
        assert_eq!(menu_word(&given, "settings"), "Настройки…");
        assert_eq!(menu_word(&given, "edit"), "Edit", "an empty word is no word");
        assert_eq!(menu_word(&given, "cut"), "Cut", "nor one with a control character");
        assert_eq!(menu_word(&given, "copy"), "Copy && Paste");
        assert_eq!(menu_word(&given, "nothing"), "nothing");
        let keys: std::collections::BTreeSet<_> = MENU_WORDS.iter().map(|(k, _)| *k).collect();
        assert_eq!(keys.len(), MENU_WORDS.len(), "each key once");
    }

    #[test]
    fn the_app_menu_picks_are_the_pages() {
        assert_eq!(app_menu_pick(ID_APP_SETTINGS), Some(AppMenuPick::Settings));
        assert_eq!(app_menu_pick(ID_APP_NEW_WINDOW), Some(AppMenuPick::NewWindow));
        assert_eq!(app_menu_pick(ID_QUIT), None);
        assert_eq!(AppMenuPick::Settings.as_str(), "settings");
        assert_eq!(AppMenuPick::NewWindow.as_str(), "new-window");
    }

    #[test]
    fn the_windows_tray_picture_is_the_small_icon_size_so_it_is_never_scaled() {
        assert_eq!(windows_icon_size(16), 16);
        assert_eq!(windows_icon_size(20), 20);
        assert_eq!(windows_icon_size(24), 24);
        assert_eq!(windows_icon_size(32), 32);
        assert_eq!(windows_icon_size(0), ICON_SIZE, "unknown");
        assert_eq!(windows_icon_size(-1), ICON_SIZE);
        assert_eq!(windows_icon_size(8), 16);
        assert_eq!(windows_icon_size(400), ICON_SIZE);
        // Drawn at that size, the glyph keeps its badge where it belongs.
        let base = vec![0u8; 20 * 20 * 4];
        assert_eq!(compose(&base, 20, Badge::Dot, Paint::Colour).len(), 20 * 20 * 4);
    }

    #[test]
    fn the_taskbar_is_light_only_when_windows_says_so() {
        assert!(light_taskbar(Some(1)));
        assert!(!light_taskbar(Some(0)));
        assert!(!light_taskbar(None), "Windows 10 before 1903: always dark");
        assert!(!light_taskbar(Some(7)));
        assert_eq!(glyph_colour(light_taskbar(Some(1))), [0, 0, 0]);
        assert_eq!(glyph_colour(light_taskbar(Some(0))), [255, 255, 255]);
        assert_eq!(THEME_CHANGED, "ImmersiveColorSet");
    }

    #[test]
    fn the_glyph_is_tinted_with_its_shape_kept() {
        let mut px = vec![0, 0, 0, 255, 0, 0, 0, 0, 10, 20, 30, 128];
        tint(&mut px, glyph_colour(false));
        assert_eq!(px, vec![255, 255, 255, 255, 255, 255, 255, 0, 255, 255, 255, 128]);
        tint(&mut px, glyph_colour(true));
        assert_eq!(px, vec![0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 128]);
    }

    #[test]
    fn the_badge_is_a_dot_while_anything_is_unread() {
        assert_eq!(badge_for(0), Badge::None);
        assert_eq!(badge_for(1), Badge::Dot);
        assert_eq!(badge_for(4000), Badge::Dot);
    }

    fn solid(size: u32, rgba: [u8; 4]) -> Vec<u8> {
        rgba.iter().copied().cycle().take((size * size * 4) as usize).collect()
    }

    fn at(px: &[u8], size: u32, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * size + x) * 4) as usize;
        [px[i], px[i + 1], px[i + 2], px[i + 3]]
    }

    #[test]
    fn no_badge_leaves_the_icon_as_it_was() {
        let base = solid(ICON_SIZE, [10, 20, 30, 255]);
        assert_eq!(compose(&base, ICON_SIZE, Badge::None, Paint::Colour), base);
    }

    #[test]
    fn a_badge_is_a_red_dot_at_the_bottom_right_with_a_cut_ring() {
        let base = solid(ICON_SIZE, [10, 20, 30, 255]);
        let out = compose(&base, ICON_SIZE, Badge::Dot, Paint::Colour);
        let (cx, cy, r) = badge_circle(ICON_SIZE);
        assert!(cx > ICON_SIZE as f32 / 2.0 && cy > ICON_SIZE as f32 / 2.0);
        // The other corners are the icon.
        assert_eq!(at(&out, ICON_SIZE, 2, 60), [10, 20, 30, 255]);
        assert_eq!(at(&out, ICON_SIZE, 60, 2), [10, 20, 30, 255]);
        // The dot's middle: red.
        assert_eq!(at(&out, ICON_SIZE, cx as u32, cy as u32), [0xe0, 0x1b, 0x24, 255]);
        // Just outside the dot on the left: cut out of the icon.
        let ring_x = (cx - r - 1.0) as u32;
        assert!(at(&out, ICON_SIZE, ring_x, cy as u32)[3] < 128, "{:?}", at(&out, ICON_SIZE, ring_x, cy as u32));
        // Small: the icon's middle is untouched.
        assert_eq!(at(&out, ICON_SIZE, 32, 32), [10, 20, 30, 255]);
    }

    #[test]
    fn a_template_dot_is_opaque() {
        let base = solid(ICON_SIZE, [0, 0, 0, 0]);
        let out = compose(&base, ICON_SIZE, Badge::Dot, Paint::Template);
        let (cx, cy, _) = badge_circle(ICON_SIZE);
        assert_eq!(at(&out, ICON_SIZE, cx as u32, cy as u32), [0, 0, 0, 255]);
    }

    #[test]
    fn downscaling_averages_and_keeps_transparency_from_darkening_an_edge() {
        // 4×4: the left half opaque red, the right half transparent black.
        let mut src = Vec::new();
        for _y in 0..4 {
            for x in 0..4 {
                src.extend_from_slice(if x < 2 { &[200, 0, 0, 255] } else { &[0, 0, 0, 0] });
            }
        }
        let out = downscale(&src, 4, 4, 1);
        assert_eq!(out, vec![200, 0, 0, 127]);
        let two = downscale(&src, 4, 4, 2);
        assert_eq!(&two[0..4], &[200, 0, 0, 255]);
        assert_eq!(&two[4..8], &[0, 0, 0, 0]);
        // Up: nearest.
        assert_eq!(downscale(&[1, 2, 3, 4], 1, 1, 2), [1, 2, 3, 4].repeat(4));
        // A short buffer is not read past.
        assert_eq!(downscale(&[1, 2, 3], 1, 1, 1), vec![0, 0, 0, 0]);
    }

    #[test]
    fn closing_hides_only_with_the_icon_shown_and_staying_connected_on_else_quits() {
        // supported x show icon x stay connected -> what a close does.
        let table = [
            (false, false, false, CloseAction::Quit),
            (false, false, true, CloseAction::Quit),
            (false, true, false, CloseAction::Quit),
            (false, true, true, CloseAction::Quit),
            (true, false, false, CloseAction::Quit),
            (true, false, true, CloseAction::Quit),
            (true, true, false, CloseAction::Quit),
            (true, true, true, CloseAction::HideToTray),
        ];
        for (supported, show_icon, stay_connected, want) in table {
            let s = TrayState { supported, show_icon, stay_connected, ..TrayState::default() };
            assert_eq!(s.close_action(), want, "{s:?}");
            assert_eq!(s.may_start_hidden(), want == CloseAction::HideToTray, "{s:?}");
            assert_eq!(s.stay_available(), supported && show_icon, "{s:?}");
            assert_eq!(s.icon_shown(), supported && show_icon, "{s:?}");
        }
        assert!(tray_supported(true, true));
        assert!(!tray_supported(true, false), "GNOME without a watcher");
        assert!(!tray_supported(false, true), "the indicator library missing");
    }

    #[test]
    fn the_icon_is_on_and_staying_connected_on_by_default_on_windows_and_linux_and_the_old_settings_carry_over() {
        assert!(DEFAULT_SHOW_ICON);
        assert!(stays_by_default("windows") && stays_by_default("linux"));
        assert!(!stays_by_default("macos") && !stays_by_default("android"));
        // Unset: the default, while the icon is shown.
        assert!(stay_connected(None, true, true));
        assert!(!stay_connected(None, true, false), "no icon: the Background portal only when asked for");
        assert!(!stay_connected(None, false, true), "macOS");
        // A choice is kept, either way.
        assert!(!stay_connected(Some(false), true, true));
        assert!(stay_connected(Some(true), false, false));
        assert_eq!(migrated_stay_connected(None, None, false), None);
        assert_eq!(migrated_stay_connected(None, Some(false), false), None);
        assert_eq!(migrated_stay_connected(None, Some(true), false), Some(true), "Close to tray was on");
        assert_eq!(migrated_stay_connected(None, None, true), Some(true), "Keep running in the background was on");
        assert_eq!(migrated_stay_connected(None, Some(false), true), Some(true));
        assert_eq!(migrated_stay_connected(Some(false), Some(true), true), Some(false), "once stored, the new setting is what counts");
        assert_eq!(migrated_stay_connected(Some(true), None, false), Some(true));
    }

    #[test]
    fn the_autostart_default_waits_for_a_tray_icon_on_the_panel() {
        let shown = TrayState { supported: true, show_icon: true, ..TrayState::default() };
        assert!(autostart_default_now(shown));
        assert!(!autostart_default_now(TrayState { supported: false, ..shown }), "no tray host (GNOME without the extension)");
        assert!(!autostart_default_now(TrayState { show_icon: false, ..shown }), "the icon turned off");
        assert!(!autostart_default_now(TrayState { supported: false, background: Background::Granted, ..shown }), "the background apps alone");
    }

    #[test]
    fn a_hidden_window_comes_back_whenever_nothing_else_could_bring_it_back() {
        let on = TrayState { supported: true, show_icon: true, stay_connected: true, background: Background::None };
        let no_host = TrayState { supported: false, ..on };
        let no_icon = TrayState { show_icon: false, ..on };
        let not_staying = TrayState { stay_connected: false, ..on };
        assert!(show_hidden_window(false, no_host, false, false), "the tray host went");
        assert!(show_hidden_window(false, no_icon, false, false), "the icon turned off");
        assert!(!show_hidden_window(true, no_host, false, false), "already on screen");
        assert!(!show_hidden_window(false, on, false, false), "hidden to the tray");
        assert!(!show_hidden_window(false, not_staying, false, false), "hidden from the tray's own menu");
        assert!(!show_hidden_window(false, on, true, false), "autostarted, staying connected");
        assert!(show_hidden_window(false, not_staying, true, false), "autostarted without staying connected");
        assert!(show_hidden_window(false, no_host, true, false), "autostarted with no tray at all");
        assert!(!show_hidden_window(false, no_host, true, true), "a push start keeps its own rule");
        // Staying connected by choice, the icon turned off since: a close
        // quits and a start at login shows the window, never left unseen.
        let chosen_no_icon = TrayState { show_icon: false, ..on };
        assert_eq!(chosen_no_icon.close_action(), CloseAction::Quit);
        assert!(show_hidden_window(false, chosen_no_icon, true, false));
    }

    #[test]
    fn with_no_tray_the_desktops_background_apps_keep_the_app_once_allowed() {
        let gnome = TrayState { supported: false, show_icon: true, stay_connected: true, background: Background::Possible };
        // Not yet asked: offered, but closing still quits until allowed.
        assert!(gnome.stay_available() && !gnome.stays_connected());
        assert_eq!((gnome.close_action(), gnome.kept_in()), (CloseAction::Quit, "background"));
        assert!(gnome.asks_background(false), "staying connected asks");
        assert!(TrayState { stay_connected: false, ..gnome }.asks_background(true), "the Flatpak's autostart asks");
        assert!(!TrayState { stay_connected: false, ..gnome }.asks_background(false), "nothing wanted, nothing asked");
        let allowed = TrayState { background: Background::Granted, ..gnome };
        assert!(!allowed.asks_background(true), "asked once");
        assert_eq!((allowed.close_action(), allowed.kept_in()), (CloseAction::HideToTray, "background"));
        assert!(allowed.may_start_hidden());
        assert!(!show_hidden_window(false, allowed, true, false), "autostarted, listed in the background");
        assert!(show_hidden_window(false, gnome, false, false), "not allowed yet: shown");
        let refused = TrayState { background: Background::None, ..gnome };
        assert!(!refused.stay_available() && !refused.asks_background(true));
        assert_eq!((refused.close_action(), refused.kept_in()), (CloseAction::Quit, ""));
        // A shown icon is where it is kept; with one shown, staying connected asks nothing.
        let tray = TrayState { supported: true, ..gnome };
        assert_eq!(tray.kept_in(), "tray");
        assert!(!tray.asks_background(false) && tray.asks_background(true));
        assert_eq!([Background::None.word(), Background::Possible.word(), Background::Granted.word()], ["", "possible", "granted"]);
        assert_eq!(Background::default(), Background::None);
    }

    #[test]
    fn only_a_left_double_click_toggles_the_window() {
        assert!(click_toggles(IconClick::LeftDouble));
        assert!(!click_toggles(IconClick::Left), "a single left click waits for the second");
        assert!(!click_toggles(IconClick::Other), "the right click is the menu's");
        assert!(click_toggles(IconClick::Activate), "Linux's item: the host's left click");
    }

    #[test]
    fn the_status_notifier_item_names_and_labels() {
        assert_eq!(sni_name_attempts(false), &[true, false], "the well-known name, then the unique one");
        assert_eq!(sni_name_attempts(true), &[false], "the Flatpak owns no extra name");
        assert_eq!(dbusmenu_text("Lopeta & sulje"), "Lopeta & sulje");
        assert_eq!(dbusmenu_text("snake_case"), "snake__case");
        assert_eq!(SNI_ID, "tray-icon tray app main");
    }

    #[test]
    fn the_item_icon_is_network_order_argb() {
        assert_eq!(argb32(&[1, 2, 3, 4, 10, 20, 30, 40]), vec![4, 1, 2, 3, 40, 10, 20, 30]);
        assert_eq!(argb32(&[1, 2, 3]), Vec::<u8>::new(), "a short tail is dropped");
    }

    #[test]
    fn the_toggle_item_says_what_it_will_do() {
        let l = Labels::default();
        assert_eq!(toggle_action(true, false), Toggle::Hide);
        assert_eq!(toggle_action(false, false), Toggle::Show);
        assert_eq!(toggle_action(true, true), Toggle::Show, "a minimised window is brought up");
        assert_eq!(toggle_label(&l, true, false), "Hide window");
        assert_eq!(toggle_label(&l, false, false), "Show window");
        assert_eq!(toggle_label(&l, true, true), "Show window");
        let et = Labels { hide: "Peida aken".into(), ..Labels::default() };
        assert_eq!(toggle_label(&et, true, false), "Peida aken");
    }

    #[test]
    fn a_label_from_the_page_replaces_the_word_only_when_it_is_one() {
        assert_eq!(label_or(Some(" Lõpeta "), "Quit"), "Lõpeta");
        assert_eq!(label_or(None, "Quit"), "Quit");
        assert_eq!(label_or(Some("  "), "Quit"), "Quit");
        assert_eq!(label_or(Some("a\nb"), "Quit"), "Quit");
        assert_eq!(label_or(Some(&"x".repeat(81)), "Quit"), "Quit");
        assert_eq!(menu_text("Show & tell"), "Show && tell");
    }

    #[test]
    fn menu_ids_map_to_their_actions_and_nothing_else() {
        assert_eq!(menu_action(ID_TOGGLE), Some(MenuAction::Toggle));
        assert_eq!(menu_action(ID_QUIT), Some(MenuAction::Quit));
        for s in STATUSES {
            assert_eq!(menu_action(&status_id(s)), Some(MenuAction::Status(s)));
        }
        assert_eq!(menu_action("tray-status-chat"), None);
        assert_eq!(menu_action("tray-status-"), None);
        assert_eq!(menu_action("something"), None);
    }
}
