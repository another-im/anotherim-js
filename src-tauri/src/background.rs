//! The desktop's background path (the page's state/delivery.ts, docs/delivery.md).
//!
//! Without a UnifiedPush distributor on the bus nothing wakes a closed
//! another.im for a message: it has to keep running. Two settings:
//!
//! - `hide_on_close`: closing the window hides it instead of quitting. This
//!   is the tray's "Stay connected when closed" (`tray.rs`, kept in
//!   `tray.json`) under its old name, read and set here for the delivery
//!   sheet: it acts only while the tray icon is shown (the user,
//!   2026-10-12), which `hide_on_close_available` says. The connection stays
//!   up and a message is announced through `notify.rs` as while the window
//!   was open; the window comes back from the tray, a notice's click
//!   (`notify::listen` shows it) or launching the app again, which the
//!   single-instance plugin turns into a show of this one (`app.rs`). Its
//!   old value in `background.json` carries over once.
//! - `autostart`: an XDG autostart entry (`~/.config/autostart/<id>.desktop`,
//!   `<id>.profile-NAME.desktop` for a profile) that starts the app hidden at
//!   login, `--background`; what it starts and how it is named are
//!   autostart_entry.rs's rules (the AppImage itself, not its mount). The
//!   file is the setting; `background.json` keeps a copy. An entry whose
//!   program is gone reads as on and stale, which the page says. Linux
//!   only: on Windows and macOS the setting reads as unavailable and the
//!   page says so.
//!
//! `--background` (`started_in_background`) hides the window at start and
//! otherwise changes nothing -- unlike `--unifiedpush`, which also leaves
//! again after 90 s when no notice is clicked; `tray.rs` shows it again
//! unless closing would hide it too.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

pub use crate::autostart_entry::BACKGROUND_FLAG;

/// Whether this start was asked to keep its window hidden.
pub fn started_in_background() -> bool {
    std::env::args().skip(1).any(|a| a == BACKGROUND_FLAG)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Settings {
    #[serde(default)]
    pub hide_on_close: bool,
    #[serde(default)]
    pub autostart: bool,
}

pub struct Background {
    path: PathBuf,
    /// The app's identifier, which names the autostart entry.
    id: String,
    settings: Mutex<Settings>,
}

impl Background {
    pub fn load(app: &AppHandle) -> Self {
        let path = crate::config_file::path(app, "background.json");
        let settings = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Settings>(&b).ok())
            .unwrap_or_default();
        Self { path, id: app.config().identifier.clone(), settings: Mutex::new(settings) }
    }

    /// "Keep running in the background" as stored before it became the
    /// tray's "Stay connected when closed": read once, for the migration.
    pub fn legacy_hide_on_close(&self) -> bool {
        self.settings.lock().map(|s| s.hide_on_close).unwrap_or(false)
    }

    fn save(&self) {
        let Ok(settings) = self.settings.lock() else { return };
        if let Ok(text) = serde_json::to_vec_pretty(&*settings) {
            let _ = crate::config_file::save(&self.path, &text, false);
        }
    }
}

/// What the page reads: the two settings, whether hiding on close acts now
/// (the tray icon shown), whether autostart can be set here, and whether
/// the entry there starts a program that is gone.
#[derive(Serialize)]
pub struct Status {
    hide_on_close: bool,
    hide_on_close_available: bool,
    autostart: bool,
    autostart_available: bool,
    autostart_stale: bool,
}

fn status(app: &AppHandle, bg: &Background) -> Result<Status, String> {
    use crate::autostart_entry::State;
    let tray = app.try_state::<crate::tray::Tray>().map(|t| t.state());
    let entry = autostart::state(&bg.id);
    Ok(Status {
        hide_on_close: tray.map(|t| t.stay_connected).unwrap_or(false),
        hide_on_close_available: tray.map(|t| t.stay_available()).unwrap_or(false),
        autostart: entry != State::Off,
        autostart_available: autostart::available(),
        autostart_stale: entry == State::Stale,
    })
}

#[tauri::command]
pub fn background_status(app: AppHandle, bg: State<'_, Background>) -> Result<Status, String> {
    status(&app, &bg)
}

/// Set either setting; `null` leaves one as it is. Autostart writes or removes the entry.
#[tauri::command]
pub fn background_set(app: AppHandle, hide_on_close: Option<bool>, autostart: Option<bool>, bg: State<'_, Background>) -> Result<Status, String> {
    {
        let mut s = bg.settings.lock().map_err(|_| "lock")?;
        if let Some(on) = hide_on_close {
            if let Some(tray) = app.try_state::<crate::tray::Tray>() {
                tray.set_stay_connected(on);
            }
        }
        if let Some(on) = autostart {
            if on && !autostart::available() {
                return Err("autostart is not available on this platform".into());
            }
            autostart::set(&bg.id, on)?;
            s.autostart = on;
        }
    }
    bg.save();
    status(&app, &bg)
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod autostart {
    use crate::autostart_entry::{self, State};
    use std::path::PathBuf;

    fn dir() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(xdg).join("autostart"));
        }
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config").join("autostart"))
    }

    fn file(id: &str) -> Option<PathBuf> {
        let name = autostart_entry::file_name(id, crate::profile::current().as_deref());
        dir().map(|d| d.join(name))
    }

    pub fn available() -> bool {
        // A Flatpak's home is its own sandbox: the entry would start nothing.
        dir().is_some() && std::env::var_os("FLATPAK_ID").is_none()
    }

    /// The setting read back from the file system, not from memory: off
    /// without the entry, stale when what it starts is gone.
    pub fn state(id: &str) -> State {
        let text = file(id).and_then(|f| std::fs::read_to_string(f).ok());
        let path = std::env::var_os("PATH");
        autostart_entry::state(text.as_deref(), path.as_deref(), |p| p.is_file())
    }

    /// What the entry starts (autostart_entry::launcher): the AppImage, else
    /// the launcher on PATH that is this binary, else this binary.
    fn launcher() -> Result<PathBuf, String> {
        let exe = std::env::current_exe().map_err(|e| format!("the executable's path is unknown: {e}"))?;
        let appimage = std::env::var_os("APPIMAGE");
        let path = std::env::var_os("PATH");
        Ok(autostart_entry::launcher(appimage.as_deref(), &exe, path.as_deref(), |p| std::fs::canonicalize(p).ok()))
    }

    pub fn set(id: &str, on: bool) -> Result<(), String> {
        let path = file(id).ok_or("no home directory for the autostart entry")?;
        if on {
            let text = autostart_entry::entry(&launcher()?, crate::profile::current().as_deref());
            crate::config_file::save(&path, text.as_bytes(), false).map_err(|e| format!("cannot write {}: {e}", path.display()))
        } else {
            match std::fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("cannot remove {}: {e}", path.display())),
            }
        }
    }
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
mod autostart {
    use crate::autostart_entry::State;

    pub fn available() -> bool {
        false
    }
    pub fn state(_: &str) -> State {
        State::Off
    }
    pub fn set(_: &str, _: bool) -> Result<(), String> {
        Err("autostart is not available on this platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_read_back_what_was_written_and_default_to_off() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(s, Settings::default());
        let s: Settings = serde_json::from_str(r#"{"hide_on_close":true}"#).unwrap();
        assert!(s.hide_on_close && !s.autostart);
        let text = serde_json::to_string(&Settings { hide_on_close: true, autostart: true }).unwrap();
        assert_eq!(text, r#"{"hide_on_close":true,"autostart":true}"#);
    }
}
