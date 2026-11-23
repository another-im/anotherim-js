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
//!   program is gone reads as on and stale, which the page says. On Windows
//!   the `Run` value under HKEY_CURRENT_USER (autostart_run.rs), the
//!   profile's own and read back from the registry; on macOS 13 and later
//!   the app registered as its own login item (SMAppService, login_item.rs),
//!   started hidden the same way. On macOS 11 and 12 the setting reads as
//!   unavailable and the
//!   page says so. In the Flatpak the entry is the Background portal's to
//!   write on the host (background_portal.rs, linux-8), so there the stored
//!   setting is what the portal last said.
//!
//! On Windows and Linux the autostart is on by default (the user,
//! 2026-11-16: the tray agent keeps the app connected there, starting
//! hidden in the tray): turned on while never set, once a tray icon is
//! shown (`with_tray`), never without one; and a start points an entry
//! whose program is gone at this copy (`at_start`).
//!
//! `--background` (`started_in_background`) hides the window at start and
//! otherwise changes nothing -- unlike `--unifiedpush`, which makes no
//! window nor backend until a notice is clicked and leaves once its
//! notices are gone (app.rs `linger`, push_linger.rs); `tray.rs` shows it
//! again unless closing would hide it too.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

pub use crate::autostart_entry::BACKGROUND_FLAG;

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
    /// None while never set, here or (Windows) in the installer: then a
    /// start turns it on where that is the default (`at_start`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub autostart: Option<bool>,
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

    /// The stored autostart (in the Flatpak, the portal's last word).
    pub fn autostart_stored(&self) -> bool {
        self.settings.lock().map(|s| s.autostart.unwrap_or(false)).unwrap_or(false)
    }

    /// The autostart as last set, None while never set.
    fn recorded(&self) -> Option<bool> {
        self.settings.lock().ok().and_then(|s| s.autostart)
    }

    /// The portal's word on autostart, kept (background_portal.rs).
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    pub fn set_autostart_stored(&self, on: bool) {
        if let Ok(mut s) = self.settings.lock() {
            s.autostart = Some(on);
        }
        self.save();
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
    /// Where the hidden window is found again: "tray", "background" (the
    /// desktop's background apps, linux-8), or "".
    hide_on_close_where: &'static str,
    autostart: bool,
    autostart_available: bool,
    autostart_stale: bool,
    /// Windows says the app's notifications are turned off (Settings >
    /// System > Notifications, for the app or for every app, or by policy).
    notifications_off: bool,
}

/// Whether the app runs in the Flatpak, where autostart is the Background
/// portal's (background_portal.rs).
fn portal_autostart() -> bool {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    return crate::portal::in_flatpak();
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    false
}

fn status(app: &AppHandle, bg: &Background) -> Result<Status, String> {
    use crate::autostart_entry::State;
    let tray = app.try_state::<crate::tray::Tray>().map(|t| t.state());
    let (entry, available) = if portal_autostart() {
        let on = if bg.autostart_stored() { State::On } else { State::Off };
        (on, tray.is_some_and(|t| t.background != crate::tray_logic::Background::None))
    } else {
        (autostart::state(&bg.id), autostart::available())
    };
    Ok(Status {
        hide_on_close: tray.map(|t| t.stay_connected).unwrap_or(false),
        hide_on_close_available: tray.map(|t| t.stay_available()).unwrap_or(false),
        hide_on_close_where: tray.map(|t| t.kept_in()).unwrap_or(""),
        autostart: entry != State::Off,
        autostart_available: available,
        autostart_stale: entry == State::Stale,
        #[cfg(target_os = "windows")]
        notifications_off: crate::notify_windows::turned_off(),
        #[cfg(not(target_os = "windows"))]
        notifications_off: false,
    })
}

#[tauri::command]
pub fn background_status(app: AppHandle, bg: State<'_, Background>) -> Result<Status, String> {
    status(&app, &bg)
}

/// Set either setting; `null` leaves one as it is. Autostart writes or
/// removes the entry; in the Flatpak the Background portal does, and "Stay
/// connected" turned on with no tray asks it too (background_portal.rs):
/// the answer comes once the person has given theirs.
#[tauri::command]
pub async fn background_set(app: AppHandle, hide_on_close: Option<bool>, autostart: Option<bool>) -> Result<Status, String> {
    let portal = portal_autostart() && autostart.is_some();
    {
        let bg = app.state::<Background>();
        let mut s = bg.settings.lock().map_err(|_| "lock")?;
        if let Some(on) = hide_on_close {
            if let Some(tray) = app.try_state::<crate::tray::Tray>() {
                tray.set_stay_connected(on);
            }
        }
        if let (Some(on), false) = (autostart, portal) {
            if on && !autostart::available() {
                return Err("autostart is not available on this platform".into());
            }
            autostart::set(&bg.id, on)?;
            s.autostart = Some(on);
        }
    }
    app.state::<Background>().save();
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        if let (Some(on), true) = (autostart, portal) {
            crate::background_portal::set_autostart(&app, on).await?;
        } else if hide_on_close == Some(true) {
            crate::background_portal::ask_if_wanted(&app).await;
        }
    }
    let bg = app.state::<Background>();
    status(&app, &bg)
}

/// At start (app.rs, before the tray and the Background portal): on
/// Windows the installer's "Start with Windows" left unticked taken as the
/// setting turned off; and an entry whose program is gone (an AppImage or a
/// portable copy moved) pointed at this copy, the person having wanted the
/// app started -- as is, on Linux, one the setting says is on but that is
/// not there (#159, `autostart::missing`). The default itself waits for a
/// tray icon (`with_tray`). Not in the Flatpak: there the Background
/// portal writes the entry on the host, asked again at every start while
/// the setting is on (background_portal.rs `start`), and the sandbox
/// never writes a host file itself.
pub fn at_start(app: &AppHandle) {
    let bg = app.state::<Background>();
    if autostart::installer_said_off() {
        if let Ok(mut s) = bg.settings.lock() {
            s.autostart = Some(false);
        }
        bg.save();
    }
    if portal_autostart() || !autostart::available() {
        return;
    }
    if autostart::stale(&bg.id) || autostart::missing(&bg.id, bg.recorded()) {
        write_on(&bg);
    }
}

/// The tray icon is on the panel (tray.rs `settle`): the autostart turned on
/// where it is on by default -- Windows and Linux, the tray keeping the app
/// connected there (the user, 2026-11-16) -- unless it was ever set, so the
/// app starts hidden in the tray at login. Only with an icon shown: never on
/// a Linux desktop without a tray host, nor with the icon turned off (the
/// user: no staying in the background without a tray icon). In the Flatpak
/// the Background portal writes it, asked once the start's own question is
/// done (background_portal.rs).
pub fn with_tray(app: &AppHandle) {
    let bg = app.state::<Background>();
    if bg.recorded().is_some() || !crate::autostart_entry::on_by_default(std::env::consts::OS) {
        return;
    }
    if portal_autostart() {
        bg.set_autostart_stored(true);
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        if !app.try_state::<crate::tray::Tray>().is_some_and(|t| t.background_pending()) {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { crate::background_portal::ask_if_wanted(&app).await });
        }
        return;
    }
    if !autostart::available() {
        return;
    }
    if autostart::write_at_start(&bg.id, true, None) {
        write_on(&bg);
    } else {
        // An entry there already (the installer's, by hand): kept as it is.
        let on = autostart::state(&bg.id) != crate::autostart_entry::State::Off;
        if let Ok(mut s) = bg.settings.lock() {
            s.autostart = Some(on);
        }
        bg.save();
    }
}

/// The autostart written for this copy, and kept as set.
fn write_on(bg: &Background) {
    match autostart::set(&bg.id, true) {
        Ok(()) => {
            if let Ok(mut s) = bg.settings.lock() {
                s.autostart = Some(true);
            }
            bg.save();
        }
        Err(e) => eprintln!("anotherim: the autostart was not set: {e}"),
    }
}

/// The autostart as never set, for the app tests of the default.
#[cfg(test)]
pub fn forget_autostart(app: &AppHandle) {
    let bg = app.state::<Background>();
    if let Ok(mut s) = bg.settings.lock() {
        s.autostart = None;
    }
    bg.save();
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

    /// The autostart entry says `--background` itself.
    pub fn launched_at_login() -> bool {
        false
    }

    /// No installer here.
    pub fn installer_said_off() -> bool {
        false
    }

    /// An entry whose program is gone, to point at this copy.
    pub fn stale(id: &str) -> bool {
        write_at_start(id, false, Some(true)) || superseded(id)
    }

    /// An entry that starts this binary while a launcher is there to start
    /// instead (autostart_entry::superseded): rewritten at start, as a stale
    /// one is.
    fn superseded(id: &str) -> bool {
        let text = file(id).and_then(|f| std::fs::read_to_string(f).ok());
        let (Ok(exe), Ok(launcher)) = (std::env::current_exe(), launcher()) else { return false };
        autostart_entry::superseded(text.as_deref(), &exe, &launcher)
    }

    /// Whether this start writes the entry (autostart_entry::write_at_start).
    pub fn write_at_start(id: &str, by_default: bool, recorded: Option<bool>) -> bool {
        autostart_entry::write_at_start(by_default, recorded, state(id))
    }

    /// The setting read back from the file system, not from memory: off
    /// without the entry, stale when what it starts is gone.
    pub fn state(id: &str) -> State {
        let text = file(id).and_then(|f| std::fs::read_to_string(f).ok());
        let path = std::env::var_os("PATH");
        autostart_entry::state(text.as_deref(), path.as_deref(), |p| p.is_file())
    }

    /// The setting on with no entry there (autostart_entry::missing), to
    /// write again. A host build here: in the Flatpak `available` is false
    /// and the portal writes it. An entry another build wrote under this
    /// name (the Flatpak's portal entry, `flatpak run`) reads on and is
    /// left alone.
    pub fn missing(id: &str, recorded: Option<bool>) -> bool {
        autostart_entry::missing(recorded, state(id))
    }

    /// What the entry starts (autostart_entry::launcher): the AppImage, else
    /// the launcher a package's wrapper names, else the launcher on PATH
    /// that is this binary, else this binary.
    fn launcher() -> Result<PathBuf, String> {
        let exe = std::env::current_exe().map_err(|e| format!("the executable's path is unknown: {e}"))?;
        let appimage = std::env::var_os("APPIMAGE");
        let named = std::env::var_os("ANOTHERIM_LAUNCHER");
        let path = std::env::var_os("PATH");
        // An executable file: a directory of the name, or a file no one may
        // run, is no program.
        Ok(autostart_entry::launcher(appimage.as_deref(), named.as_deref(), &exe, path.as_deref(), |p| {
            use std::os::unix::fs::PermissionsExt;
            let real = std::fs::canonicalize(p).ok()?;
            let meta = real.metadata().ok()?;
            (meta.is_file() && meta.permissions().mode() & 0o111 != 0).then_some(real)
        }))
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

/// macOS's login item (login_item.rs): `SMAppService.mainAppService`,
/// found by name at run time (macOS 13 and later; on 11 and 12 there is
/// none, and the setting reads as unavailable), its framework linked.
#[cfg(target_os = "macos")]
mod autostart {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::msg_send;
    use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager, NSError};

    use crate::autostart_entry::State;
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

    /// No installer's word on a Mac.
    pub fn installer_said_off() -> bool {
        false
    }

    /// An entry whose program is gone, to point at this copy.
    pub fn stale(id: &str) -> bool {
        write_at_start(id, false, Some(true))
    }

    /// A login item is never on by default, nor stale.
    pub fn write_at_start(_: &str, _: bool, _: Option<bool>) -> bool {
        false
    }

    /// SMAppService's state is the setting; nothing to write back.
    pub fn missing(_: &str, _: Option<bool>) -> bool {
        false
    }

    /// Whether the login item is on: SMAppService's word, so a change made
    /// in System Settings is read back too.
    pub fn state(_: &str) -> State {
        if main_app().is_some_and(|s| status(&s) == Status::Enabled) { State::On } else { State::Off }
    }

    pub fn set(_: &str, on: bool) -> Result<(), String> {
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
    use crate::autostart_entry::State;
    use crate::autostart_run::{self, APPROVED_KEY, RUN_KEY};
    use crate::win_registry;

    fn name(id: &str) -> String {
        autostart_run::value_name(id, crate::profile::current().as_deref())
    }

    pub fn available() -> bool {
        true
    }

    /// The installer's "Start with Windows" left unticked (hooks.nsh): its
    /// mark taken, for the default profile, whose value the installer sets.
    pub fn installer_said_off() -> bool {
        if crate::profile::current().is_some() || win_registry::read_dword(autostart_run::CHOICE_KEY, autostart_run::OFF_MARK) != Some(1) {
            return false;
        }
        if let Err(e) = win_registry::delete_value(autostart_run::CHOICE_KEY, autostart_run::OFF_MARK) {
            eprintln!("anotherim: the installer's autostart mark was not removed: {e}");
        }
        true
    }

    /// An entry whose program is gone, to point at this copy.
    pub fn stale(id: &str) -> bool {
        write_at_start(id, false, Some(true))
    }

    /// Linux's rule only (#159): here no other build shares the value, and
    /// one gone while the setting says on was removed on purpose.
    pub fn missing(_: &str, _: Option<bool>) -> bool {
        false
    }

    /// Whether this start writes the `Run` value (autostart_run::write_at_start).
    pub fn write_at_start(id: &str, by_default: bool, recorded: Option<bool>) -> bool {
        let Ok(exe) = std::env::current_exe() else { return false };
        let name = name(id);
        let line = win_registry::read_sz(RUN_KEY, &name);
        let word = win_registry::read_binary(APPROVED_KEY, &name);
        autostart_run::write_at_start(by_default, recorded, line.as_deref(), &exe.to_string_lossy(), word.as_deref(), |p| std::path::Path::new(p).is_file())
    }

    /// On while the entry is there for this exe and not turned off in Task
    /// Manager: the setting read back from the registry, not from memory.
    /// (A value naming another exe reads as off, as autostart_run.rs says,
    /// so never as stale.)
    pub fn state(id: &str) -> State {
        let Ok(exe) = std::env::current_exe() else { return State::Off };
        let name = name(id);
        let line = win_registry::read_sz(RUN_KEY, &name);
        let word = win_registry::read_binary(APPROVED_KEY, &name);
        if autostart_run::enabled(line.as_deref(), &exe.to_string_lossy(), word.as_deref()) { State::On } else { State::Off }
    }

    pub fn set(id: &str, on: bool) -> Result<(), String> {
        let exec = std::env::current_exe().map_err(|e| format!("the executable's path is unknown: {e}"))?;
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
    use crate::autostart_entry::State;

    pub fn available() -> bool {
        false
    }
    pub fn launched_at_login() -> bool {
        false
    }
    pub fn installer_said_off() -> bool {
        false
    }
    pub fn write_at_start(_: &str, _: bool, _: Option<bool>) -> bool {
        false
    }
    pub fn stale(_: &str) -> bool {
        false
    }
    pub fn missing(_: &str, _: Option<bool>) -> bool {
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
        assert!(s.hide_on_close && s.autostart.is_none(), "never set");
        let s: Settings = serde_json::from_str(r#"{"autostart":false}"#).unwrap();
        assert_eq!(s.autostart, Some(false), "set off");
        let text = serde_json::to_string(&Settings { hide_on_close: true, autostart: Some(true) }).unwrap();
        assert_eq!(text, r#"{"hide_on_close":true,"autostart":true}"#);
        // Never set stays never set when the file is written for something else.
        assert_eq!(serde_json::to_string(&Settings { hide_on_close: false, autostart: None }).unwrap(), r#"{"hide_on_close":false}"#);
        // The line the Windows installer looks for (hooks.nsh, autostart_run.rs).
        let pretty = String::from_utf8(serde_json::to_vec_pretty(&Settings { hide_on_close: false, autostart: Some(false) }).unwrap()).unwrap();
        assert!(pretty.contains("\n  \"autostart\": false\n"), "{pretty}");
    }
}
