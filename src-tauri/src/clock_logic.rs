//! Whether the system's clock is 12- or 24-hour, read from what each
//! system writes it in (the user, 2026-11-18: "respect the system locale --
//! if my system is 24h, no need to show AM/PM"), and the line that hands it
//! to every page (`window.__ANOTHERIM_HOUR_CYCLE__`, ui/src/views/format.ts).
//! The asking is clock.rs; this is the reading. Plain `std`, so
//! `make test-shell` compiles this file alone.

/// The clock the system uses: Intl's `hourCycle` names, which the page passes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cycle {
    /// 0-23: "21:05".
    H23,
    /// 1-12 with AM and PM: "9:05 PM".
    H12,
}

impl Cycle {
    pub fn as_str(self) -> &'static str {
        match self {
            Cycle::H23 => "h23",
            Cycle::H12 => "h12",
        }
    }
}

/// The page's line for the clock: `window.__ANOTHERIM_HOUR_CYCLE__ = "h23";`,
/// nothing when the system said nothing (the page then writes times as
/// its language does).
pub fn init_script(cycle: Option<Cycle>) -> String {
    match cycle {
        Some(c) => format!("window.__ANOTHERIM_HOUR_CYCLE__ = \"{}\";", c.as_str()),
        None => String::new(),
    }
}

/// The locale a time is written in when one was named for it alone or for
/// everything: `LC_ALL`, else `LC_TIME` (the user's "LANG=en_US but
/// LC_TIME=en_GB.UTF-8"). `LANG` alone is not asked here: it is the
/// language the page already follows, and a desktop's own clock setting
/// (GNOME's) says more than it.
pub fn named_time_locale(lc_all: Option<&str>, lc_time: Option<&str>) -> Option<String> {
    [lc_all, lc_time].into_iter().flatten().map(str::trim).find(|s| !s.is_empty()).map(str::to_owned)
}

/// Whether the session is GNOME's (`XDG_CURRENT_DESKTOP`, a colon list:
/// `GNOME`, `ubuntu:GNOME`, `GNOME-Classic:GNOME`). There the desktop's own
/// `clock-format` is the clock the user sees and sets: GNOME Settings'
/// Formats writes `LC_TIME` into the session as well, and its "Time Format"
/// toggle only `clock-format`, so the toggle has to outrank the locale.
pub fn is_gnome(desktop: Option<&str>) -> bool {
    desktop.is_some_and(|d| d.split(':').any(|p| p.trim().eq_ignore_ascii_case("gnome")))
}

/// The clock from the two Linux sources, in the order the desktop wants:
/// on GNOME its `clock-format` (`desktop`), the locale named for times
/// (`named`) only when the desktop says nothing; elsewhere (Plasma, whose
/// Formats is `LC_TIME` itself) the named locale first. Each is asked only
/// when needed.
pub fn choose(gnome: bool, named: impl FnOnce() -> Option<Cycle>, desktop: impl FnOnce() -> Option<Cycle>) -> Option<Cycle> {
    if gnome { desktop().or_else(named) } else { named().or_else(desktop) }
}

/// A POSIX locale's time format (`nl_langinfo(T_FMT)`): `%H:%M:%S` is a
/// 24-hour clock, `%I:%M:%S %p` or `%r` a 12-hour one.
pub fn cycle_of_posix_format(fmt: &str) -> Option<Cycle> {
    let mut chars = fmt.chars();
    let mut found = None;
    while let Some(c) = chars.next() {
        if c != '%' {
            continue;
        }
        // Flags and widths glibc takes (`%-I`, `%_H`, `%0k`, `%E`/`%O` modifiers).
        let mut d = chars.next();
        while matches!(d, Some('-' | '_' | '0' | '^' | '#' | 'E' | 'O')) {
            d = chars.next();
        }
        match d {
            Some('I' | 'l' | 'r' | 'p' | 'P') => return Some(Cycle::H12),
            Some('H' | 'k' | 'T' | 'R') => found = Some(Cycle::H23),
            _ => {}
        }
    }
    found
}

/// GNOME's `org.gnome.desktop.interface clock-format`, as `gsettings get`
/// prints it (`'24h'`) or the settings portal answers it (`24h`).
pub fn cycle_of_gnome_clock(value: &str) -> Option<Cycle> {
    match value.trim().trim_matches(|c| c == '\'' || c == '"') {
        "24h" => Some(Cycle::H23),
        "12h" => Some(Cycle::H12),
        _ => None,
    }
}

/// A pattern with its quoted text out: Windows' `'Uhr'` and Unicode's
/// (macOS's) `'h'` are words, not fields; `''` is a quote.
fn fields_only(pattern: &str) -> String {
    let mut out = String::new();
    let mut quoted = false;
    for c in pattern.chars() {
        if c == '\'' {
            quoted = !quoted;
        } else if !quoted {
            out.push(c);
        }
    }
    out
}

/// Windows' time format (`GetLocaleInfoEx(LOCALE_STIMEFORMAT)`): `HH:mm:ss`
/// is a 24-hour clock, `h:mm:ss tt` a 12-hour one.
pub fn cycle_of_windows_format(fmt: &str) -> Option<Cycle> {
    let f = fields_only(fmt);
    if f.contains('h') || f.contains('t') {
        Some(Cycle::H12)
    } else if f.contains('H') {
        Some(Cycle::H23)
    } else {
        None
    }
}

/// macOS's pattern for the template `j` (`NSDateFormatter
/// dateFormatFromTemplate:options:locale:` with the current locale, which
/// follows System Settings' "24-hour time"): `HH` is a 24-hour clock,
/// `h a` a 12-hour one.
pub fn cycle_of_unicode_pattern(pattern: &str) -> Option<Cycle> {
    let f = fields_only(pattern);
    if f.contains('a') || f.contains('h') || f.contains('K') || f.contains('b') || f.contains('B') {
        Some(Cycle::H12)
    } else if f.contains('H') || f.contains('k') {
        Some(Cycle::H23)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_line() {
        assert_eq!(init_script(Some(Cycle::H23)), "window.__ANOTHERIM_HOUR_CYCLE__ = \"h23\";");
        assert_eq!(init_script(Some(Cycle::H12)), "window.__ANOTHERIM_HOUR_CYCLE__ = \"h12\";");
        assert_eq!(init_script(None), "");
    }

    #[test]
    fn the_named_locale() {
        assert_eq!(named_time_locale(None, Some("en_GB.UTF-8")).as_deref(), Some("en_GB.UTF-8"));
        assert_eq!(named_time_locale(Some("de_DE.UTF-8"), Some("en_US.UTF-8")).as_deref(), Some("de_DE.UTF-8"));
        assert_eq!(named_time_locale(Some(""), Some("en_GB.UTF-8")).as_deref(), Some("en_GB.UTF-8"));
        assert_eq!(named_time_locale(Some(" "), None), None);
        assert_eq!(named_time_locale(None, None), None);
    }

    #[test]
    fn gnome_sessions() {
        assert!(is_gnome(Some("GNOME")));
        assert!(is_gnome(Some("ubuntu:GNOME")));
        assert!(is_gnome(Some("GNOME-Classic:GNOME")));
        assert!(is_gnome(Some("gnome")));
        assert!(!is_gnome(Some("KDE")));
        assert!(!is_gnome(Some("GNOME-Flashback-ish")));
        assert!(!is_gnome(Some("")));
        assert!(!is_gnome(None));
    }

    #[test]
    fn gnomes_own_toggle_outranks_lc_time() {
        // GNOME: Formats set LC_TIME=en_US (12-hour), the toggle says 24-hour.
        assert_eq!(choose(true, || Some(Cycle::H12), || Some(Cycle::H23)), Some(Cycle::H23));
        // No desktop answer (no portal, no gsettings): the locale.
        assert_eq!(choose(true, || Some(Cycle::H12), || None), Some(Cycle::H12));
        // Plasma: LC_TIME is its Formats; the desktop is not asked.
        assert_eq!(choose(false, || Some(Cycle::H12), || panic!("asked the desktop")), Some(Cycle::H12));
        assert_eq!(choose(false, || None, || Some(Cycle::H23)), Some(Cycle::H23));
        // GNOME with an answer: the locale is not read.
        assert_eq!(choose(true, || panic!("read the locale"), || Some(Cycle::H12)), Some(Cycle::H12));
        assert_eq!(choose(true, || None, || None), None);
    }

    #[test]
    fn posix_formats() {
        assert_eq!(cycle_of_posix_format("%H:%M:%S"), Some(Cycle::H23));
        assert_eq!(cycle_of_posix_format("%T"), Some(Cycle::H23));
        assert_eq!(cycle_of_posix_format("%k:%M"), Some(Cycle::H23));
        assert_eq!(cycle_of_posix_format("%I:%M:%S %p"), Some(Cycle::H12));
        assert_eq!(cycle_of_posix_format("%r"), Some(Cycle::H12));
        assert_eq!(cycle_of_posix_format("%l:%M:%S %P"), Some(Cycle::H12));
        assert_eq!(cycle_of_posix_format("%-I.%M"), Some(Cycle::H12));
        assert_eq!(cycle_of_posix_format("%OH:%M"), Some(Cycle::H23));
        assert_eq!(cycle_of_posix_format("%%H"), None);
        assert_eq!(cycle_of_posix_format(""), None);
        assert_eq!(cycle_of_posix_format("%M:%S"), None);
    }

    #[test]
    fn gnome_clock_format() {
        assert_eq!(cycle_of_gnome_clock("'24h'\n"), Some(Cycle::H23));
        assert_eq!(cycle_of_gnome_clock("'12h'"), Some(Cycle::H12));
        assert_eq!(cycle_of_gnome_clock("24h"), Some(Cycle::H23));
        assert_eq!(cycle_of_gnome_clock("No such schema"), None);
        assert_eq!(cycle_of_gnome_clock(""), None);
    }

    #[test]
    fn windows_formats() {
        assert_eq!(cycle_of_windows_format("HH:mm:ss"), Some(Cycle::H23));
        assert_eq!(cycle_of_windows_format("H:mm:ss"), Some(Cycle::H23));
        assert_eq!(cycle_of_windows_format("h:mm:ss tt"), Some(Cycle::H12));
        assert_eq!(cycle_of_windows_format("tt hh:mm:ss"), Some(Cycle::H12));
        assert_eq!(cycle_of_windows_format("HH' h 'mm"), Some(Cycle::H23));
        assert_eq!(cycle_of_windows_format("H:mm' Uhr'"), Some(Cycle::H23));
        assert_eq!(cycle_of_windows_format(""), None);
    }

    #[test]
    fn unicode_patterns() {
        assert_eq!(cycle_of_unicode_pattern("HH"), Some(Cycle::H23));
        assert_eq!(cycle_of_unicode_pattern("H"), Some(Cycle::H23));
        assert_eq!(cycle_of_unicode_pattern("h a"), Some(Cycle::H12));
        assert_eq!(cycle_of_unicode_pattern("a h"), Some(Cycle::H12));
        assert_eq!(cycle_of_unicode_pattern("K a"), Some(Cycle::H12));
        assert_eq!(cycle_of_unicode_pattern("HH 'h'"), Some(Cycle::H23));
        assert_eq!(cycle_of_unicode_pattern("''"), None);
    }
}
