//! The main window's place on Windows, kept between starts (the shell
//! audit of 2026-11-02, windows-7): every start used to open it at
//! 1100x720 where Windows put it, unmaximised, on the primary screen, and a
//! tray app started at login and brought back several times a day had to be
//! put back each time. Its last place and size in the ordinary state, and
//! whether it was maximised, are kept in `main-window.json` (or
//! `main-window-NAME.json` under `--profile NAME`) in the app's config
//! directory, written as the app quits or hides the window, and given back
//! before the window is first shown (window_frame.rs `build_main`).
//!
//! In physical pixels, as Windows places windows across screens of
//! different scales: the window's outer top-left corner and its inner
//! size, which is what Tauri's `set_position` and `set_size` take. A kept
//! place is used only while its title strip is on a screen there is now --
//! a screen unplugged since leaves the window to Windows, which puts it on
//! the primary one -- and its size never exceeds the largest screen's work
//! area. A minimised window's place
//! (Windows reports it at -32000) and a full-screen one's are never kept,
//! and a maximised one keeps the place it had before, to go back to.
//!
//! macOS keeps the frame itself (its autosave name); Linux's place stays
//! the window manager's. Plain `std`, tested under `make test-shell`.

/// The window's last ordinary place and size, and whether it was maximised.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub maximized: bool,
}

/// A screen's work area (the screen less the taskbar), physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl Area {
    fn contains(&self, x: i64, y: i64) -> bool {
        x >= i64::from(self.x) && y >= i64::from(self.y) && x < i64::from(self.x) + i64::from(self.w) && y < i64::from(self.y) + i64::from(self.h)
    }
}

/// What a start gives the window: its size, its place when the kept one
/// is still on a screen, and whether to maximise it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Restore {
    pub size: (u32, u32),
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
}

/// The smallest size kept: the config's minimum (360x480 logical) at 100 %.
pub const MIN: (u32, u32) = (360, 480);

/// The title strip's reach: this tall from the window's top, this wide
/// round its middle, must be on one screen.
const GRIP: (i64, i64) = (96, 32);

/// The file's name: the app's, or the profile's own.
pub fn file_name(profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("main-window-{name}.json"),
        None => "main-window.json".to_owned(),
    }
}

/// How a start places the window, from what was kept and the screens there are.
pub fn restore(kept: Option<Place>, areas: &[Area]) -> Option<Restore> {
    let k = kept?;
    if k.w == 0 || k.h == 0 {
        return None;
    }
    let (max_w, max_h) = areas.iter().fold((0u32, 0u32), |(w, h), a| (w.max(a.w), h.max(a.h)));
    let fit = |v: u32, lo: u32, hi: u32| if hi >= lo { v.clamp(lo, hi) } else { v.max(lo) };
    let size = (fit(k.w, MIN.0, max_w), fit(k.h, MIN.1, max_h));
    let cx = i64::from(k.x) + i64::from(size.0) / 2;
    let cy = i64::from(k.y) + GRIP.1 / 2;
    let on = areas.iter().any(|a| a.contains(cx - GRIP.0 / 2, cy) && a.contains(cx + GRIP.0 / 2, cy));
    Some(Restore { size, position: on.then_some((k.x, k.y)), maximized: k.maximized })
}

/// A window's place, as kept: None for a minimised or full-screen one
/// (nothing to keep), the place it had before for a maximised one.
pub fn noted(before: Option<Place>, x: i32, y: i32, w: u32, h: u32, minimized: bool, maximized: bool, fullscreen: bool) -> Option<Place> {
    if minimized || fullscreen || w == 0 || h == 0 {
        return before;
    }
    if maximized {
        return Some(match before {
            Some(p) => Place { maximized: true, ..p },
            // Maximised from the start: the size it comes back to is unknown;
            // keep the maximised state with the place it had.
            None => Place { x, y, w, h, maximized: true },
        });
    }
    Some(Place { x, y, w, h, maximized: false })
}

/// The file's text.
pub fn to_json(p: &Place) -> String {
    format!(r#"{{"x":{},"y":{},"width":{},"height":{},"maximized":{}}}"#, p.x, p.y, p.w, p.h, p.maximized)
}

/// What the file kept; None for anything that is not a place.
pub fn from_json(text: &str) -> Option<Place> {
    let value = |key: &str| {
        let quoted = format!("\"{key}\"");
        let at = text.find(&quoted)?;
        let rest = text[at + quoted.len()..].trim_start().strip_prefix(':')?.trim_start();
        let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-')).unwrap_or(rest.len());
        Some(&rest[..end])
    };
    Some(Place {
        x: value("x")?.parse().ok()?,
        y: value("y")?.parse().ok()?,
        w: value("width")?.parse().ok()?,
        h: value("height")?.parse().ok()?,
        maximized: value("maximized") == Some("true"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRIMARY: Area = Area { x: 0, y: 0, w: 1920, h: 1040 };
    const LEFT: Area = Area { x: -2560, y: 0, w: 2560, h: 1400 };

    #[test]
    fn the_place_goes_through_its_file() {
        let p = Place { x: -2400, y: 40, w: 1300, h: 900, maximized: true };
        assert_eq!(from_json(&to_json(&p)), Some(p));
        assert_eq!(from_json(r#"{"x": 5, "y": 6, "width": 700, "height": 600}"#), Some(Place { x: 5, y: 6, w: 700, h: 600, maximized: false }));
        assert_eq!(from_json("{}"), None);
        assert_eq!(from_json(r#"{"x":"a","y":1,"width":2,"height":3}"#), None);
        assert_eq!(from_json(r#"{"x":1,"y":1,"width":-2,"height":3}"#), None, "no negative size");
    }

    #[test]
    fn a_place_on_a_screen_there_is_comes_back_with_its_state() {
        let k = Place { x: -2400, y: 40, w: 1300, h: 900, maximized: true };
        assert_eq!(restore(Some(k), &[PRIMARY, LEFT]), Some(Restore { size: (1300, 900), position: Some((-2400, 40)), maximized: true }));
    }

    #[test]
    fn a_screen_unplugged_since_leaves_the_place_to_windows_but_keeps_the_size_that_fits() {
        let k = Place { x: -2400, y: 40, w: 2400, h: 1300, maximized: false };
        let r = restore(Some(k), &[PRIMARY]).unwrap();
        assert_eq!(r.position, None);
        assert_eq!(r.size, (1920, 1040), "no bigger than the screens there are");
        // Only the title strip counts: a window hanging off the bottom stays.
        let k = Place { x: 100, y: 900, w: 800, h: 700, maximized: false };
        assert_eq!(restore(Some(k), &[PRIMARY]).unwrap().position, Some((100, 900)));
        // Its title bar above the screen's top is not on it.
        let k = Place { x: 100, y: -200, w: 800, h: 700, maximized: false };
        assert_eq!(restore(Some(k), &[PRIMARY]).unwrap().position, None);
    }

    #[test]
    fn nothing_kept_or_a_nonsense_size_is_the_config_s_window() {
        assert_eq!(restore(None, &[PRIMARY]), None);
        assert_eq!(restore(Some(Place { x: 0, y: 0, w: 0, h: 600, maximized: false }), &[PRIMARY]), None);
        let tiny = restore(Some(Place { x: 10, y: 10, w: 20, h: 20, maximized: false }), &[PRIMARY]).unwrap();
        assert_eq!(tiny.size, MIN);
        // No screen known: the kept size, at least the minimum, no place.
        let r = restore(Some(Place { x: 10, y: 10, w: 1000, h: 800, maximized: false }), &[]).unwrap();
        assert_eq!((r.size, r.position), ((1000, 800), None));
    }

    #[test]
    fn only_the_ordinary_state_is_kept() {
        let p = noted(None, 10, 20, 1100, 720, false, false, false);
        assert_eq!(p, Some(Place { x: 10, y: 20, w: 1100, h: 720, maximized: false }));
        // Minimised: Windows says -32000; nothing changes.
        assert_eq!(noted(p, -32000, -32000, 160, 28, true, false, false), p);
        // Full screen: nothing changes.
        assert_eq!(noted(p, 0, 0, 1920, 1080, false, false, true), p);
        // Maximised: the ordinary place stays, marked maximised.
        let m = noted(p, -8, -8, 1936, 1056, false, true, false);
        assert_eq!(m, Some(Place { x: 10, y: 20, w: 1100, h: 720, maximized: true }));
        // Back to the ordinary state.
        assert_eq!(noted(m, 12, 22, 1100, 720, false, false, false), Some(Place { x: 12, y: 22, w: 1100, h: 720, maximized: false }));
        // Maximised before anything was kept.
        assert_eq!(noted(None, -8, -8, 1936, 1056, false, true, false).map(|p| p.maximized), Some(true));
    }

    #[test]
    fn each_profile_keeps_its_own() {
        assert_eq!(file_name(None), "main-window.json");
        assert_eq!(file_name(Some("work")), "main-window-work.json");
    }
}
