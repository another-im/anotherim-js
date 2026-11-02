//! The Mac app's once-a-day update check (macos-18), over update_check.rs's
//! plain-std rules: the forge asked through libtacky's `http request`
//! (`app::shell_request`), what it said kept in `update-check.txt` beside
//! the app's other settings, and the page told by `update://available`
//! and, whenever it asks, by `update_status`. Started on macOS only; the
//! command answers everywhere (nothing newer known elsewhere).

use std::sync::Mutex;

use tauri::AppHandle;

use crate::update_check::{self, Kept};

/// The event the page hears a newer version on.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const AVAILABLE_EVENT: &str = "update://available";

/// What the forge last said, this run or a kept one.
static LATEST: Mutex<Option<Kept>> = Mutex::new(None);

#[derive(serde::Serialize)]
pub struct UpdateStatus {
    /// The running version.
    current: String,
    /// The newest final release known, "" for none yet.
    latest: String,
    /// Whether it is newer than the running one.
    newer: bool,
    /// Its page on the forge.
    url: String,
}

fn kept_path(app: &AppHandle) -> std::path::PathBuf {
    crate::config_file::path(app, "update-check.txt")
}

fn kept(app: &AppHandle) -> Option<Kept> {
    if let Some(k) = LATEST.lock().ok().and_then(|g| g.clone()) {
        return Some(k);
    }
    let k = update_check::kept_from(&std::fs::read_to_string(kept_path(app)).ok()?)?;
    if let Ok(mut g) = LATEST.lock() {
        *g = Some(k.clone());
    }
    Some(k)
}

fn status(app: &AppHandle, k: Option<&Kept>) -> UpdateStatus {
    let current = app.package_info().version.to_string();
    let latest = k.map(|k| k.latest.clone()).unwrap_or_default();
    let newer = update_check::newer(&current, &latest);
    let url = update_check::page_for(k.map(|k| k.url.as_str()).unwrap_or(""));
    UpdateStatus { current, latest, newer, url }
}

/// The running version and the newest one the forge has named.
#[tauri::command]
pub fn update_status(app: AppHandle) -> UpdateStatus {
    let k = if cfg!(target_os = "macos") { kept(&app) } else { None };
    status(&app, k.as_ref())
}

/// The checks, on a thread of their own for the app's life (macOS).
pub fn start(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        let _ = std::thread::Builder::new().name("update-check".into()).spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(update_check::FIRST_DELAY_SECS));
            loop {
                let now = crate::push_mutes::now_ms();
                if update_check::due(kept(&app).map(|k| k.checked), now) {
                    if let Err(e) = check(&app, now) {
                        eprintln!("anotherim: the update check failed: {e}");
                    }
                }
                // Looked at hourly, asked daily: a Mac asleep through the
                // day's turn asks soon after it wakes.
                std::thread::sleep(std::time::Duration::from_secs(60 * 60));
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
fn check(app: &AppHandle, now: i64) -> Result<(), String> {
    use tauri::Emitter;
    let args = serde_json::json!({
        "method": "GET",
        "url": update_check::RELEASES_API,
        "headers": { "Accept": "application/json" },
        "timeout_ms": 20_000,
    })
    .to_string();
    let reply = crate::app::shell_request("http", "request", &args)?;
    let code = reply.get("status").and_then(|s| s.as_i64()).unwrap_or(0);
    if !(200..300).contains(&code) {
        return Err(format!("the forge answered {code}"));
    }
    let body = reply.get("body").and_then(|b| b.as_str()).unwrap_or("[]");
    let list: Vec<serde_json::Value> = serde_json::from_str(body).map_err(|e| format!("the forge's answer does not read: {e}"))?;
    let releases: Vec<update_check::Release> = list
        .iter()
        .map(|r| update_check::Release {
            tag: r.get("tag_name").and_then(|t| t.as_str()).unwrap_or("").to_owned(),
            draft: r.get("draft").and_then(|d| d.as_bool()).unwrap_or(false),
            prerelease: r.get("prerelease").and_then(|p| p.as_bool()).unwrap_or(false),
            url: r.get("html_url").and_then(|u| u.as_str()).unwrap_or("").to_owned(),
        })
        .collect();
    let picked = update_check::pick(&releases);
    let k = Kept { checked: now, latest: picked.map(|r| r.tag.clone()).unwrap_or_default(), url: picked.map(|r| r.url.clone()).unwrap_or_default() };
    if let Err(e) = crate::config_file::save(&kept_path(app), update_check::kept_text(&k).as_bytes(), false) {
        eprintln!("anotherim: the update check's answer was not kept: {e}");
    }
    if let Ok(mut g) = LATEST.lock() {
        *g = Some(k.clone());
    }
    let s = status(app, Some(&k));
    if s.newer {
        let _ = app.emit(AVAILABLE_EVENT, &s);
    }
    Ok(())
}
