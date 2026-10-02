//! The system tray's decisions and its icon's pixels, apart from Tauri
//! (`tray.rs` is the front): which badge an unread count wears, the badged
//! icon drawn over the app's, what closing the main window does when the
//! tray is there or not, the Show / Hide item's word, and which menu item
//! was picked.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview.
//!
//! The badge is drawn here at run time rather than shipped as a set of
//! pictures: it is a filled circle and at most two glyphs of a 3×5 digit
//! font over the icon the app already carries, eleven variants that would
//! otherwise be eleven files per platform, and no image crate is needed to
//! make them.

/// The side of the tray's picture, in pixels. A panel draws it at 16 to 24
/// logical pixels; 64 leaves room for a 2× or 3× screen.
pub const ICON_SIZE: u32 = 64;

/// What the icon shows of the unread count.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Badge {
    /// Nothing unread: the app's icon alone.
    None,
    /// One to nine.
    Count(u8),
    /// Ten or more: "9+".
    Many,
}

/// The badge for a total unread count. The icon is swapped only when this
/// changes, so a count moving from 12 to 15 costs nothing.
pub fn badge_for(unread: u32) -> Badge {
    match unread {
        0 => Badge::None,
        1..=9 => Badge::Count(unread as u8),
        _ => Badge::Many,
    }
}

impl Badge {
    /// The glyphs written in the badge's circle.
    pub fn text(self) -> String {
        match self {
            Badge::None => String::new(),
            Badge::Count(n) => n.to_string(),
            Badge::Many => "9+".to_owned(),
        }
    }
}

/// How the badge is painted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paint {
    /// A coloured icon (Linux, Windows): the design's accent circle
    /// (`tools/icons/design/another-im-badge-accent.svg`) with white glyphs.
    Colour,
    /// macOS's template image, which the menu bar draws from its alpha
    /// alone in its own colour: an opaque circle with the glyphs cut out.
    Template,
}

/// The accent of the badge, `#3584e4`.
const ACCENT: [u8; 3] = [0x35, 0x84, 0xe4];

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

/// The 3×5 glyphs, a row per byte, the low three bits left to right.
fn glyph(c: char) -> Option<[u8; 5]> {
    Some(match c {
        '0' => [0b111, 0b101, 0b101, 0b101, 0b111],
        '1' => [0b010, 0b110, 0b010, 0b010, 0b111],
        '2' => [0b111, 0b001, 0b111, 0b100, 0b111],
        '3' => [0b111, 0b001, 0b111, 0b001, 0b111],
        '4' => [0b101, 0b101, 0b111, 0b001, 0b001],
        '5' => [0b111, 0b100, 0b111, 0b001, 0b111],
        '6' => [0b111, 0b100, 0b111, 0b101, 0b111],
        '7' => [0b111, 0b001, 0b010, 0b010, 0b010],
        '8' => [0b111, 0b101, 0b111, 0b101, 0b111],
        '9' => [0b111, 0b101, 0b111, 0b001, 0b111],
        '+' => [0b000, 0b010, 0b111, 0b010, 0b000],
        _ => return None,
    })
}

/// Where the badge sits on a `size` icon: its centre and radius, at the
/// top right as the design's unread variants put it.
pub fn badge_circle(size: u32) -> (f32, f32, f32) {
    let s = size as f32;
    let r = s * 7.0 / 32.0;
    (s - r - 1.0, r + 1.0, r)
}

/// The glyphs' scale: the largest whole one at which the text's box fits in
/// the circle with a pixel or two to spare.
pub fn text_scale(text: &str, radius: f32) -> u32 {
    let n = text.chars().count() as f32;
    if n == 0.0 {
        return 0;
    }
    let mut best = 1;
    for scale in 1..=6u32 {
        let s = scale as f32;
        let w = (n * 3.0 + (n - 1.0)) * s;
        let h = 5.0 * s;
        if ((w / 2.0).powi(2) + (h / 2.0).powi(2)).sqrt() <= radius - 2.0 {
            best = scale;
        }
    }
    best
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

/// The icon with its badge: `base` is `size`×`size` RGBA. A ring around the
/// circle is cut out of the icon so the badge stands clear of it, as in the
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
        Paint::Colour => [ACCENT[0], ACCENT[1], ACCENT[2], 255],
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
    let text = badge.text();
    let scale = text_scale(&text, r) as usize;
    let n = text.chars().count();
    let tw = (n * 3 + n.saturating_sub(1)) * scale;
    let th = 5 * scale;
    let left = (cx - tw as f32 / 2.0).round() as isize;
    let top = (cy - th as f32 / 2.0).round() as isize;
    for (i, c) in text.chars().enumerate() {
        let Some(rows) = glyph(c) else { continue };
        let gx = left + (i * 4 * scale) as isize;
        for (row, bits) in rows.iter().enumerate() {
            for col in 0..3 {
                if bits & (0b100 >> col) == 0 {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        let x = gx + (col * scale + dx) as isize;
                        let y = top + (row * scale + dy) as isize;
                        if x < 0 || y < 0 || x as usize >= s || y as usize >= s {
                            continue;
                        }
                        let p = &mut px[(y as usize * s + x as usize) * 4..(y as usize * s + x as usize) * 4 + 4];
                        match paint {
                            Paint::Colour => p.copy_from_slice(&[255, 255, 255, 255]),
                            Paint::Template => p.copy_from_slice(&[0, 0, 0, 0]),
                        }
                    }
                }
            }
        }
    }
    px
}

/// What closing the main window does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseAction {
    /// Hidden, the app running on behind the tray icon.
    HideToTray,
    /// Whatever it did without the tray: quit, or hide when "Keep running in
    /// the background" says so (`background.rs`).
    Default,
}

/// "Close to tray" applies only while a tray shows the icon: with the
/// setting on and no tray host (GNOME without the AppIndicator extension,
/// a panel that went away) a hidden window could not be got back.
pub fn close_action(close_to_tray: bool, tray_shown: bool) -> CloseAction {
    if close_to_tray && tray_shown { CloseAction::HideToTray } else { CloseAction::Default }
}

/// Whether the tray can be offered at all: the icon was made, and something
/// shows it.
pub fn tray_shown(built: bool, host: bool) -> bool {
    built && host
}

/// The tray host went away while the window was hidden: it is shown again,
/// since nothing else would bring it back.
pub fn show_on_host_change(was: bool, now: bool, window_visible: bool) -> bool {
    was && !now && !window_visible
}

/// What the Show / Hide item (and a left click on the icon) does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Toggle {
    Show,
    Hide,
}

/// A window on screen is hidden; a hidden or minimised one is brought up.
pub fn toggle_action(visible: bool, minimized: bool) -> Toggle {
    if visible && !minimized { Toggle::Hide } else { Toggle::Show }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_badge_follows_the_count_and_stops_at_nine_plus() {
        assert_eq!(badge_for(0), Badge::None);
        assert_eq!(badge_for(1), Badge::Count(1));
        assert_eq!(badge_for(9), Badge::Count(9));
        assert_eq!(badge_for(10), Badge::Many);
        assert_eq!(badge_for(4000), Badge::Many);
        assert_eq!(badge_for(12), badge_for(15), "no swap between two counts over nine");
        assert_eq!(Badge::Count(7).text(), "7");
        assert_eq!(Badge::Many.text(), "9+");
        assert_eq!(Badge::None.text(), "");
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
    fn a_badge_is_an_accent_circle_at_the_top_right_with_white_glyphs_and_a_cut_ring() {
        let base = solid(ICON_SIZE, [10, 20, 30, 255]);
        let out = compose(&base, ICON_SIZE, Badge::Count(1), Paint::Colour);
        let (cx, cy, r) = badge_circle(ICON_SIZE);
        // The bottom left is the icon.
        assert_eq!(at(&out, ICON_SIZE, 2, 60), [10, 20, 30, 255]);
        // Inside the circle, off the glyph: the accent.
        assert_eq!(at(&out, ICON_SIZE, (cx - r + 3.0) as u32, cy as u32), [0x35, 0x84, 0xe4, 255]);
        // The glyph's middle column ("1" is 010 on its bottom row's middle): white.
        let scale = text_scale("1", r);
        let top = (cy - (5 * scale) as f32 / 2.0).round() as u32;
        assert_eq!(at(&out, ICON_SIZE, cx.round() as u32, top + 2 * scale), [255, 255, 255, 255]);
        // Just outside the circle on the left: cut out of the icon.
        let ring_x = (cx - r - 1.0) as u32;
        assert!(at(&out, ICON_SIZE, ring_x, cy as u32)[3] < 128, "{:?}", at(&out, ICON_SIZE, ring_x, cy as u32));
    }

    #[test]
    fn a_template_badge_is_opaque_with_the_glyphs_cut_out() {
        let base = solid(ICON_SIZE, [0, 0, 0, 255]);
        let out = compose(&base, ICON_SIZE, Badge::Count(8), Paint::Template);
        let (cx, cy, r) = badge_circle(ICON_SIZE);
        let scale = text_scale("8", r);
        let top = (cy - (5 * scale) as f32 / 2.0).round() as u32;
        let left = (cx - (3 * scale) as f32 / 2.0).round() as u32;
        // "8"'s top row is solid: punched through.
        assert_eq!(at(&out, ICON_SIZE, left, top)[3], 0);
        // Its middle-row hole (101): the black disc.
        assert_eq!(at(&out, ICON_SIZE, left + scale, top + scale), [0, 0, 0, 255]);
    }

    #[test]
    fn the_text_scales_to_fit_its_circle() {
        let (_, _, r) = badge_circle(ICON_SIZE);
        let one = text_scale("5", r);
        let two = text_scale("9+", r);
        assert!(one > two, "one glyph {one} wider than two {two}");
        for (text, scale) in [("5", one), ("9+", two)] {
            let n = text.len() as f32;
            let w = (n * 4.0 - 1.0) * scale as f32;
            let h = 5.0 * scale as f32;
            assert!(((w / 2.0).powi(2) + (h / 2.0).powi(2)).sqrt() <= r, "{text} at {scale}");
        }
        let nine_plus = compose(&solid(ICON_SIZE, [0, 0, 0, 0]), ICON_SIZE, Badge::Many, Paint::Colour);
        assert_ne!(nine_plus, compose(&solid(ICON_SIZE, [0, 0, 0, 0]), ICON_SIZE, Badge::Count(9), Paint::Colour));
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
    fn closing_hides_to_the_tray_only_while_a_tray_shows_it() {
        assert_eq!(close_action(true, true), CloseAction::HideToTray);
        assert_eq!(close_action(true, false), CloseAction::Default, "no tray host: the window is never stranded");
        assert_eq!(close_action(false, true), CloseAction::Default);
        assert_eq!(close_action(false, false), CloseAction::Default);
        assert!(tray_shown(true, true));
        assert!(!tray_shown(true, false), "GNOME without a watcher");
        assert!(!tray_shown(false, true), "the indicator library missing");
    }

    #[test]
    fn the_window_comes_back_when_the_tray_host_goes() {
        assert!(show_on_host_change(true, false, false));
        assert!(!show_on_host_change(true, false, true), "already on screen");
        assert!(!show_on_host_change(false, false, false), "there never was one");
        assert!(!show_on_host_change(false, true, false), "a host arriving hides nothing and shows nothing");
        assert!(!show_on_host_change(true, true, false));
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
