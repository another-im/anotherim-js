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
//! - `autostart`: an XDG autostart entry (`~/.config/autostart/<id>.desktop`)
//!   that starts the app hidden at login, `--background`, kept in
//!   `background.json` beside `unifiedpush.json`; on Windows the `Run`
//!   value under HKEY_CURRENT_USER (autostart_run.rs), the profile's own and
//!   read back from the registry; on macOS 13 and later the app registered
//!   as its own login item (SMAppService, login_item.rs), started hidden the
//!   same way. On macOS 11 and 12 the setting reads as unavailable and the
//!   page says so.
//!
//! `--background` (`started_in_background`) hides the window at start and
//! otherwise changes nothing -- unlike `--unifiedpush`, which also leaves
//! again after 90 s when no notice is clicked; `tray.rs` shows it again
//! unless closing would hide it too.

#[cfg(any(all(unix, not(target_os = "macos"), not(target_os = "android")), test))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

pub const BACKGROUND_FLAG: &str = "--background";

/// Whether this start was asked to keep its window hidden: `--background`
/// (Linux's autostart entry, Windows' Run value), or on macOS a start as
/// the app's login item,
/// which carries no arguments (login_item.rs). Asked first in the app's
/// setup, while macOS still holds the launch's Apple Event, and kept.
pub fn started_in_background() -> bool {
    static HIDDEN: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *HIDDEN.get_or_init(|| std::env::args().skip(1).any(|a| a == BACKGROUND_FLAG) || autostart::launched_at_login())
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
/// (the tray icon shown), and whether autostart can be set here.
#[derive(Serialize)]
pub struct Status {
    hide_on_close: bool,
    hide_on_close_available: bool,
    autostart: bool,
    autostart_available: bool,
}

fn status(app: &AppHandle, bg: &Background) -> Result<Status, String> {
    let s = bg.settings.lock().map_err(|_| "lock")?;
    let tray = app.try_state::<crate::tray::Tray>().map(|t| t.state());
    Ok(Status {
        hide_on_close: tray.map(|t| t.stay_connected).unwrap_or(false),
        hide_on_close_available: tray.map(|t| t.stay_available()).unwrap_or(false),
        autostart: s.autostart && autostart::enabled(&bg.id),
        autostart_available: autostart::available(),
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
            let exec = std::env::current_exe().map_err(|e| format!("the executable's path is unknown: {e}"))?;
            autostart::set(&bg.id, &exec, on)?;
            s.autostart = on;
        }
    }
    bg.save();
    status(&app, &bg)
}

/// The XDG autostart entry's text: the app, started hidden.
#[cfg(any(all(unix, not(target_os = "macos"), not(target_os = "android")), test))]
pub fn autostart_entry(exec: &Path) -> String {
    // A path with a space or a quote is quoted as the Desktop Entry spec
    // wants (backslash-escaped inside double quotes).
    let path = exec.to_string_lossy();
    let quoted = if path.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'') {
        format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        path.into_owned()
    };
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=another.im\n\
         Comment=Started with the session so messages arrive while the window is closed\n\
         Exec={quoted} {BACKGROUND_FLAG}\n\
         Icon=im.another.messenger\n\
         Terminal=false\n\
         X-GNOME-Autostart-enabled=true\n"
    )
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod autostart {
    use std::path::{Path, PathBuf};

    fn dir() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(xdg).join("autostart"));
        }
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config").join("autostart"))
    }

    fn file(id: &str) -> Option<PathBuf> {
        dir().map(|d| d.join(format!("{id}.desktop")))
    }

    pub fn available() -> bool {
        // A Flatpak's home is its own sandbox: the entry would start nothing.
        dir().is_some() && std::env::var_os("FLATPAK_ID").is_none()
    }

    /// The autostart entry says `--background` itself.
    pub fn launched_at_login() -> bool {
        false
    }

    /// Whether the entry is there: the setting read back from the file system, not from memory.
    pub fn enabled(id: &str) -> bool {
        file(id).map(|f| f.exists()).unwrap_or(false)
    }

    pub fn set(id: &str, exec: &Path, on: bool) -> Result<(), String> {
        let path = file(id).ok_or("no home directory for the autostart entry")?;
        if on {
            if let Some(d) = path.parent() {
                std::fs::create_dir_all(d).map_err(|e| format!("cannot create {}: {e}", d.display()))?;
            }
            std::fs::write(&path, super::autostart_entry(exec)).map_err(|e| format!("cannot write {}: {e}", path.display()))
        } else {
            match std::fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("cannot remove {}: {e}", path.display())),
            }
        }
    }
}

/// macOS's login item (login_item.rs): `SMAppService.mainAppService`,
/// found by name at run time (macOS 13 and later; on 11 and 12 there is
/// none, and the setting reads as unavailable), its framework linked.
#[cfg(target_os = "macos")]
mod autostart {
    use std::path::Path;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::msg_send;
    use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager, NSError};

    use crate::login_item::{self, Status, Step};

    #[link(name = "ServiceManagement", kind = "framework")]
    unsafe extern "C" {}

    fn class() -> Option<&'static AnyClass> {
        AnyClass::get(c"SMAppService")
    }

    fn main_app() -> Option<Retained<AnyObject>> {
        let class = class()?;
        // SAFETY: a class method of SMAppService, no arguments, an object back.
        unsafe { msg_send![class, mainAppService] }
    }

    fn status(service: &AnyObject) -> Status {
        // SAFETY: SMAppService's `status`, an NSInteger.
        Status::from_raw(unsafe { msg_send![service, status] })
    }

    pub fn available() -> bool {
        main_app().is_some()
    }

    /// Whether the login item is on: SMAppService's word, so a change made
    /// in System Settings is read back too.
    pub fn enabled(_: &str) -> bool {
        main_app().is_some_and(|s| status(&s) == Status::Enabled)
    }

    pub fn set(_: &str, _: &Path, on: bool) -> Result<(), String> {
        let service = main_app().ok_or("Open at Login needs macOS 13 or later")?;
        let answer: Result<(), Retained<NSError>> = match login_item::step(on, status(&service)) {
            Step::Nothing => Ok(()),
            // SAFETY: SMAppService's own methods, the error out-parameter
            // taken by objc2 (`_`).
            Step::Register => unsafe { msg_send![&*service, registerAndReturnError: _] },
            Step::Unregister => unsafe { msg_send![&*service, unregisterAndReturnError: _] },
            Step::OpenSettings => Ok(()),
        };
        answer.map_err(|e| format!("Open at Login: {}", e.localizedDescription()))?;
        // Registered, but the person has to allow it in System Settings
        // (General, Login Items): that pane is opened for them.
        if on && status(&service) == Status::RequiresApproval {
            if let Some(class) = class() {
                // SAFETY: a class method of SMAppService, no arguments.
                let _: () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
            }
        }
        Ok(())
    }

    /// Whether this launch is the system starting the login item: the
    /// launch's Apple Event, while it is still the current one.
    pub fn launched_at_login() -> bool {
        let Some(event) = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent() else { return false };
        // SAFETY: NSAppleEventDescriptor's `eventID` (an AEEventID, a
        // FourCharCode) and `paramDescriptorForKeyword:` (an AEKeyword in,
        // a descriptor or nil out); objc2-foundation gates both behind
        // CoreServices' types, which are plain u32 codes.
        let id: u32 = unsafe { msg_send![&*event, eventID] };
        let prop: Option<Retained<NSAppleEventDescriptor>> = unsafe { msg_send![&*event, paramDescriptorForKeyword: login_item::PROP_DATA] };
        login_item::launched_as_login_item(Some(id), prop.map(|p| p.enumCodeValue()))
    }
}

/// Windows: the `Run` value under HKEY_CURRENT_USER (autostart_run.rs says
/// what it holds and how it reads back), this profile's own.
#[cfg(target_os = "windows")]
mod autostart {
    use std::path::Path;

    use crate::autostart_run::{self, APPROVED_KEY, RUN_KEY};
    use crate::win_registry;

    fn name(id: &str) -> String {
        autostart_run::value_name(id, crate::profile::current().as_deref())
    }

    pub fn available() -> bool {
        true
    }

    /// Whether the entry is there for this exe, and not turned off in Task
    /// Manager: the setting read back from the registry, not from memory.
    pub fn enabled(id: &str) -> bool {
        let Ok(exe) = std::env::current_exe() else { return false };
        let name = name(id);
        let line = win_registry::read_sz(RUN_KEY, &name);
        let word = win_registry::read_binary(APPROVED_KEY, &name);
        autostart_run::enabled(line.as_deref(), &exe.to_string_lossy(), word.as_deref())
    }

    pub fn set(id: &str, exec: &Path, on: bool) -> Result<(), String> {
        let name = name(id);
        // Task Manager's "Disabled" goes either way: on here means on.
        win_registry::delete_value(APPROVED_KEY, &name)?;
        if on {
            let line = autostart_run::command(&exec.to_string_lossy(), crate::profile::current().as_deref());
            win_registry::set_sz(RUN_KEY, &name, &line)
        } else {
            win_registry::delete_value(RUN_KEY, &name)
        }
    }

    /// The Run value starts the app with `--background`, read from the
    /// command line; no other sign of a login start.
    pub fn launched_at_login() -> bool {
        false
    }
}

#[cfg(not(any(all(unix, not(target_os = "macos"), not(target_os = "android")), target_os = "macos", target_os = "windows")))]
mod autostart {
    use std::path::Path;

    pub fn available() -> bool {
        false
    }
    pub fn launched_at_login() -> bool {
        false
    }
    pub fn enabled(_: &str) -> bool {
        false
    }
    pub fn set(_: &str, _: &Path, _: bool) -> Result<(), String> {
        Err("autostart is not available on this platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_autostart_entry_starts_the_app_hidden_and_quotes_a_path_with_spaces() {
        let plain = autostart_entry(Path::new("/usr/bin/anotherim"));
        assert!(plain.starts_with("[Desktop Entry]\nType=Application\n"), "{plain}");
        assert!(plain.contains("\nExec=/usr/bin/anotherim --background\n"), "{plain}");
        assert!(plain.contains("\nTerminal=false\n"));
        let spaced = autostart_entry(Path::new("/home/ann/Apps/another im/anotherim.AppImage"));
        assert!(spaced.contains("\nExec=\"/home/ann/Apps/another im/anotherim.AppImage\" --background\n"), "{spaced}");
    }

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
