//! This app among those the system offers for `tg:` links, told so at run
//! time by the page (ui/src/state/telegram-handler.ts) while an account is
//! linked to Telegram and the user said yes, and taken back when not. The
//! packages themselves declare nothing, so that an app with no Telegram in
//! it is in no chooser.
//!
//! - Linux, but for the Flatpak: a desktop file of its own in the user's
//!   applications folder (`autostart_entry::telegram_entry`), and the
//!   desktop's cache of types made afresh. Never set as the default; a
//!   handler that only our file's being there would displace is named the
//!   default again (`handler_to_keep`).
//! - Windows: an entry in Default apps (url_scheme.rs `telegram_values`),
//!   never `Software\Classes\tg`, which is the running Telegram's.
//! - Android: the activity's alias (MainActivity.kt `telegramLinks`), not here.
//! - The Flatpak: not. Its exported desktop file is fixed, its sandbox does
//!   not reach the applications folder, and the DynamicLauncher portal,
//!   which would write a file there, leaves the cache of types as it was, so
//!   that no GLib desktop offers it. macOS: not. A scheme is the bundle's
//!   Info.plist alone. Neither is declared with the package either: with
//!   nothing linked the link would have to go on to its https page, which
//!   calls `tg:` again as it opens, round and round.
//!
//! Only for the default instance, which is the one a link starts (profile.rs).

/// Whether this package can be offered and taken back.
#[tauri::command]
pub fn telegram_links_available() -> bool {
    cfg!(not(target_os = "android")) && !crate::profile::own_store() && system::available()
}

/// Offer this app for `tg:` links, or take that back. Nothing is written
/// where it is so already.
#[tauri::command]
pub async fn telegram_links_set(on: bool) -> Result<(), String> {
    if !telegram_links_available() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || system::set(on)).await.map_err(|e| e.to_string())?
}

#[cfg(target_os = "windows")]
mod system {
    use crate::{url_scheme, win_registry};

    pub fn available() -> bool {
        true
    }

    pub fn set(on: bool) -> Result<(), String> {
        if !on {
            win_registry::delete_value(&url_scheme::associations_key(), url_scheme::TELEGRAM_SCHEME)?;
            return win_registry::delete_tree(&url_scheme::telegram_class_key());
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
        for (key, name, data) in url_scheme::to_write(url_scheme::telegram_values(&exe), win_registry::read_sz) {
            win_registry::set_sz(&key, name, &data)?;
        }
        Ok(())
    }
}

#[cfg(any(target_os = "macos", target_os = "android"))]
mod system {
    pub fn available() -> bool {
        false
    }

    pub fn set(_on: bool) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "android")))]
mod system {
    use crate::autostart_entry::{TELEGRAM_FILE, TELEGRAM_TYPE, handler_to_keep, telegram_entry};
    use std::ffi::OsStr;
    use std::path::{Path, PathBuf};

    fn dir() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute()) {
            return Some(xdg.join("applications"));
        }
        std::env::var_os("HOME").filter(|h| !h.is_empty()).map(|h| PathBuf::from(h).join(".local/share/applications"))
    }

    pub fn available() -> bool {
        dir().is_some() && std::env::var_os("FLATPAK_ID").is_none()
    }

    /// What a desktop tool printed, trimmed; "" when it is not there or failed.
    fn run<S: AsRef<OsStr>>(program: &str, args: &[S]) -> String {
        match crate::opener::tool(program).args(args).stdin(std::process::Stdio::null()).output() {
            Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim().to_owned(),
            Ok(_) => String::new(),
            Err(e) => {
                eprintln!("anotherim: {program}: {e}");
                String::new()
            }
        }
    }

    /// The desktop's cache of which file takes which type; KDE reads the files by itself.
    fn refresh(dir: &Path) {
        run("update-desktop-database", &[dir.as_os_str()]);
    }

    pub fn set(on: bool) -> Result<(), String> {
        let dir = dir().ok_or("no home directory")?;
        let path = dir.join(TELEGRAM_FILE);
        let now = std::fs::read_to_string(&path).ok();
        if !on {
            return match std::fs::remove_file(&path) {
                Ok(()) => {
                    refresh(&dir);
                    Ok(())
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("cannot remove {}: {e}", path.display())),
            };
        }
        let text = telegram_entry(&crate::background::launcher()?);
        if now.as_deref() == Some(text.as_str()) {
            return Ok(());
        }
        let ask = ["query", "default", TELEGRAM_TYPE];
        let before = if now.is_none() { run("xdg-mime", &ask) } else { String::new() };
        crate::config_file::save(&path, text.as_bytes(), false).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        refresh(&dir);
        if !before.is_empty()
            && let Some(theirs) = handler_to_keep(&before, &run("xdg-mime", &ask))
        {
            run("xdg-mime", &["default", theirs, TELEGRAM_TYPE]);
        }
        Ok(())
    }
}
