//! Staying in the background and starting at login through the XDG
//! Background portal, in the Flatpak.
//!
//! GNOME without the AppIndicator extension has no tray host, so "Stay
//! connected when closed" was unavailable there and closing the window quit
//! the messenger; and the Flatpak could not autostart at all, its home being
//! its own. `org.freedesktop.portal.Background.RequestBackground` answers
//! both: once the person allows it, the desktop lists the app among its
//! background apps (GNOME's quick settings, "Background Apps"), from where
//! it is reopened or quit -- counted as shown, as a tray icon is -- and
//! with `autostart` the portal writes the
//! login entry on the host, starting `anotherim --background` in the
//! sandbox. Outside the Flatpak nothing here runs: GNOME's list is of
//! sandboxed apps, so a host-run app would be left running unseen.
//!
//! The portal is asked when something wants it: at start when "Stay
//! connected" (with no icon shown) or autostart is on, and when either is
//! turned on. Its answer sets the tray's `Background` (tray_logic.rs) and the
//! stored autostart; a refusal leaves both off for the rest of the run.

use tauri::{AppHandle, Manager};

use crate::portal_logic;
use crate::tray::Tray;
use crate::tray_logic::Background;

const IFACE: &str = "org.freedesktop.portal.Background";

/// The words the portal may show the person.
const REASON: &str = "Stay connected and announce new messages while the window is closed";

/// Whether the portal offers the Background interface (its `version`).
fn has() -> bool {
    let Ok(conn) = crate::bus::session() else { return false };
    conn.call_method(Some(crate::portal::DEST), crate::portal::PATH, Some("org.freedesktop.DBus.Properties"), "Get", &(IFACE, "version")).is_ok()
}

/// The stored autostart (background.rs), which in the Flatpak only this portal acts on.
fn autostart_wanted(app: &AppHandle) -> bool {
    app.try_state::<crate::background::Background>().map(|b| b.autostart_stored()).unwrap_or(false)
}

/// At start (tray.rs setup): in the Flatpak, whether the portal is there,
/// and when something wants it, asked at once; a hidden start waits for it
/// (`Tray::set_background_pending`, set by the caller).
pub fn start(app: &AppHandle) {
    if !crate::portal::in_flatpak() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if tauri::async_runtime::spawn_blocking(has).await.unwrap_or(false) {
            app.state::<Tray>().set_background(Background::Possible);
            let autostart = autostart_wanted(&app);
            if app.state::<Tray>().state().asks_background(autostart) {
                ask(&app, autostart).await;
            }
        }
        app.state::<Tray>().set_background_pending(false);
        crate::tray::background_changed(&app);
    });
}

/// "Stay connected" just turned on (tray_set, background_set): the portal
/// asked if it has not been and there is no icon to keep the app in.
pub async fn ask_if_wanted(app: &AppHandle) {
    if !crate::portal::in_flatpak() {
        return;
    }
    let autostart = autostart_wanted(app);
    if app.state::<Tray>().state().asks_background(autostart) {
        ask(app, autostart).await;
        crate::tray::background_changed(app);
    }
}

/// Autostart set in the Flatpak (background_set): the portal writes or
/// removes the entry. Unavailable (an error) when it refused or is not there.
pub async fn set_autostart(app: &AppHandle, on: bool) -> Result<(), String> {
    if app.state::<Tray>().state().background == Background::None {
        if let (false, Some(bg)) = (on, app.try_state::<crate::background::Background>()) {
            bg.set_autostart_stored(false);
            return Ok(());
        }
        return Err("autostart is not available on this platform".into());
    }
    ask(app, on).await;
    crate::tray::background_changed(app);
    Ok(())
}

/// RequestBackground, over the main window, `autostart` as asked; its
/// answer kept: the tray's Background, and the stored autostart.
async fn ask(app: &AppHandle, autostart: bool) -> Background {
    let parent = match app.get_webview_window("main") {
        Some(w) => Some(crate::portal::parent(&w).await),
        None => None,
    };
    let id = parent.as_ref().map(|p| p.id.clone()).unwrap_or_default();
    let commandline = portal_logic::background_commandline(crate::profile::current().as_deref());
    let answer = tauri::async_runtime::spawn_blocking(move || {
        crate::portal::request("background", |conn, token| {
            use std::collections::HashMap;
            use zbus::zvariant::Value;
            let mut options: HashMap<&str, Value<'_>> = HashMap::new();
            options.insert("handle_token", Value::from(token));
            options.insert("reason", Value::from(REASON));
            options.insert("autostart", Value::Bool(autostart));
            options.insert("commandline", Value::from(commandline.clone()));
            options.insert("dbus-activatable", Value::Bool(false));
            conn.call_method(Some(crate::portal::DEST), crate::portal::PATH, Some(IFACE), "RequestBackground", &(id.as_str(), options))
        })
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    drop(parent);
    let flag = |results: &std::collections::HashMap<String, zbus::zvariant::OwnedValue>, key: &str| results.get(key).and_then(|v| bool::try_from(v).ok());
    let (allowed, started) = match &answer {
        Ok((code, results)) => portal_logic::background_outcome(*code, flag(results, "background"), flag(results, "autostart")),
        Err(err) => {
            eprintln!("anotherim: the Background portal did not answer: {err}");
            (false, false)
        }
    };
    let b = if allowed { Background::Granted } else { Background::None };
    app.state::<Tray>().set_background(b);
    // Only the portal's own word is kept: with no answer the entry on the host
    // is as it was, and stored as off it was removed at the next start.
    if let (Ok((portal_logic::Answer::Granted | portal_logic::Answer::Cancelled, _)), Some(bg)) = (&answer, app.try_state::<crate::background::Background>()) {
        bg.set_autostart_stored(started);
    }
    b
}
