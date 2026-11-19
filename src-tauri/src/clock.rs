//! The system's 12- or 24-hour clock, asked once at start and handed to
//! every page as `window.__ANOTHERIM_HOUR_CYCLE__` (app.rs's init script;
//! ui/src/views/format.ts `hourCycle`): the user, 2026-11-18, "respect the
//! system locale -- if my system is 24h, no need to show AM/PM". The page
//! alone knows only its language (en-US: AM/PM), not the clock the system
//! was set to. The reading of each answer is clock_logic.rs.
//!
//! - Linux: on GNOME (`XDG_CURRENT_DESKTOP`) its `clock-format` through the
//!   settings portal (in the Flatpak too), else `gsettings` outside it, and
//!   the locale named for times only when neither answers: GNOME's Formats
//!   writes `LC_TIME` too, its Time Format toggle only `clock-format`.
//!   Elsewhere the locale named for times (`LC_ALL`, else `LC_TIME`:
//!   Plasma's Formats) by its `T_FMT` first, then the portal as above.
//! - Windows: the user's `LOCALE_STIMEFORMAT`.
//! - macOS: the current locale's pattern for `j`, which follows System
//!   Settings' "24-hour time".
//! - Android: MainActivity's `hourCycle()` (the page asks AndroidShell).
//!
//! Not watched: a change of the setting shows from the next start.

use crate::clock_logic::Cycle;

/// The system's clock, or none where it says nothing (the page then writes
/// times as its language does).
pub fn system_cycle() -> Option<Cycle> {
    #[cfg(target_os = "linux")]
    {
        return linux::cycle();
    }
    #[cfg(target_os = "windows")]
    {
        return windows_cycle();
    }
    #[cfg(target_os = "macos")]
    {
        return mac_cycle();
    }
    #[allow(unreachable_code)]
    None
}

/// The page's line for it (clock_logic.rs `init_script`).
pub fn init_script() -> String {
    let cycle = system_cycle();
    if std::env::var_os("ANOTHERIM_DEBUG_CLOCK").is_some() {
        eprintln!("anotherim: the system's clock is {}", cycle.map_or("not known", Cycle::as_str));
    }
    crate::clock_logic::init_script(cycle)
}

#[cfg(target_os = "linux")]
mod linux {
    use std::ffi::{CStr, CString};
    use std::sync::mpsc;
    use std::time::Duration;

    use crate::clock_logic::{self, Cycle};

    /// How long the start waits on the portal: it answers in a millisecond
    /// or two when it runs, but may have to be started first.
    const PORTAL_WAIT: Duration = Duration::from_millis(250);

    pub fn cycle() -> Option<Cycle> {
        let named = || {
            clock_logic::named_time_locale(std::env::var("LC_ALL").ok().as_deref(), std::env::var("LC_TIME").ok().as_deref())
                .as_deref()
                .and_then(locale_cycle)
        };
        let gnome = clock_logic::is_gnome(std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref());
        clock_logic::choose(gnome, named, desktop)
    }

    /// The desktop's `clock-format`, waited on for [PORTAL_WAIT] at most.
    fn desktop() -> Option<Cycle> {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("clock-format".into())
            .spawn(move || {
                let _ = tx.send(gnome_clock());
            })
            .ok()?;
        rx.recv_timeout(PORTAL_WAIT).ok().flatten()
    }

    /// A locale's time format, `T_FMT`, read without touching the process's
    /// own locale (newlocale, not setlocale); none for a locale not installed.
    fn locale_cycle(name: &str) -> Option<Cycle> {
        let cname = CString::new(name).ok()?;
        // SAFETY: newlocale is given a NUL-terminated name and no base; the
        // string nl_langinfo_l returns belongs to the locale object and is
        // copied before freelocale.
        unsafe {
            let loc = libc::newlocale(libc::LC_TIME_MASK, cname.as_ptr(), std::ptr::null_mut());
            if loc.is_null() {
                return None;
            }
            let p = libc::nl_langinfo_l(libc::T_FMT, loc);
            let fmt = (!p.is_null()).then(|| CStr::from_ptr(p).to_string_lossy().into_owned());
            libc::freelocale(loc);
            clock_logic::cycle_of_posix_format(&fmt?)
        }
    }

    /// GNOME's `org.gnome.desktop.interface clock-format`: the settings
    /// portal's `ReadOne` (else the older `Read`), else `gsettings` outside
    /// the Flatpak.
    fn gnome_clock() -> Option<Cycle> {
        portal().or_else(|| if crate::portal::in_flatpak() { None } else { gsettings() })
    }

    fn portal() -> Option<Cycle> {
        use zbus::zvariant::{OwnedValue, Value};
        fn str_of(v: &Value<'_>) -> Option<String> {
            match v {
                Value::Str(s) => Some(s.as_str().to_owned()),
                Value::Value(inner) => str_of(inner),
                _ => None,
            }
        }
        let conn = crate::bus::session().ok()?;
        let ask = |method: &str| {
            conn.call_method(
                Some(crate::portal::DEST),
                crate::portal::PATH,
                Some("org.freedesktop.portal.Settings"),
                method,
                &("org.gnome.desktop.interface", "clock-format"),
            )
            .ok()
            .and_then(|m| m.body().deserialize::<OwnedValue>().ok())
        };
        let value = ask("ReadOne").or_else(|| ask("Read"))?;
        clock_logic::cycle_of_gnome_clock(&str_of(&value)?)
    }

    fn gsettings() -> Option<Cycle> {
        let out = std::process::Command::new("gsettings").args(["get", "org.gnome.desktop.interface", "clock-format"]).output().ok()?;
        if !out.status.success() {
            return None;
        }
        clock_logic::cycle_of_gnome_clock(&String::from_utf8_lossy(&out.stdout))
    }
}

/// The user's time format (`HH:mm:ss`, `h:mm:ss tt`).
#[cfg(target_os = "windows")]
fn windows_cycle() -> Option<Cycle> {
    use windows::Win32::Globalization::{GetLocaleInfoEx, LOCALE_STIMEFORMAT};
    use windows::core::PCWSTR;
    let mut buf = [0u16; 128];
    // SAFETY: a null name is LOCALE_NAME_USER_DEFAULT; the buffer is ours and its length is passed.
    let n = unsafe { GetLocaleInfoEx(PCWSTR::null(), LOCALE_STIMEFORMAT, Some(&mut buf)) };
    if n <= 1 {
        return None;
    }
    // n counts the closing NUL.
    crate::clock_logic::cycle_of_windows_format(&String::from_utf16_lossy(&buf[..n as usize - 1]))
}

/// The current locale's pattern for an hour (`HH`, `h a`).
#[cfg(target_os = "macos")]
fn mac_cycle() -> Option<Cycle> {
    use objc2_foundation::{NSDateFormatter, NSLocale, ns_string};
    let locale = NSLocale::currentLocale();
    let pattern = NSDateFormatter::dateFormatFromTemplate_options_locale(ns_string!("j"), 0, Some(&locale))?;
    crate::clock_logic::cycle_of_unicode_pattern(&pattern.to_string())
}
