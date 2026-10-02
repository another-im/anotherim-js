//! Files between the webview and the backend's disk, for the calls that take
//! a path (`storage export`, `storage import`, `storage inspect_backup`, and
//! the page's HTTP: `http upload` sends what `file_put` left, `http download`
//! writes where `file_scratch` said and `file_take` collects it).
//!
//! The webview's `<input type=file>` yields bytes and a name, never a path,
//! and the backend opens paths and nothing else -- so a file picked in the
//! page is written to a transfer folder here and the backend is handed the
//! result (`file_put`), and one the backend wrote is read back out and
//! removed (`file_scratch` names the place, `file_take` collects). `file_save`
//! is the last step of a backup: the bytes land in the user's downloads
//! folder, which is where a browser would have put them, since the webview
//! has no download handling of its own.
//!
//! Bodies are raw (`InvokeBody::Raw`) on the desktops: a backup or an
//! attachment is megabytes, and JSON-encoding those as an array of numbers
//! is not a serious way to move them. Android's IPC has no other way, so
//! there they arrive as just that array (`ipc_body.rs` reads both, and
//! refuses a body that is neither rather than writing an empty file).

use std::path::{Path, PathBuf};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager};

const XFER: &str = "xfer";

fn header<'a>(req: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    req.headers()
        .get(name)
        .ok_or_else(|| format!("{name} missing"))?
        .to_str()
        .map_err(|_| format!("{name} is not text"))
}

/// The file's bytes in `req`: raw on the desktops, a JSON array of numbers
/// on Android, anything else (or an empty body the page did not declare
/// empty with `x-size: 0`) refused -- `ipc_body.rs`.
fn body(req: &Request<'_>) -> Result<Vec<u8>, String> {
    use serde_json::Value;
    let shape = match req.body() {
        InvokeBody::Raw(bytes) => Body::Raw(bytes.clone()),
        InvokeBody::Json(Value::Array(items)) => Body::Numbers(items.iter().map(Value::as_u64).collect()),
        InvokeBody::Json(Value::Null) => Body::Other("null"),
        InvokeBody::Json(Value::Bool(_)) => Body::Other("boolean"),
        InvokeBody::Json(Value::Number(_)) => Body::Other("number"),
        InvokeBody::Json(Value::String(_)) => Body::Other("string"),
        InvokeBody::Json(Value::Object(_)) => Body::Other("object"),
    };
    let size = match req.headers().get("x-size") {
        Some(v) => Some(v.to_str().map_err(|_| "x-size is not text".to_string())?),
        None => None,
    };
    ipc_body::bytes(shape, size)
}

use crate::ipc_body::{self, Body};
use crate::open::clean;

fn xfer_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(XFER);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

/// A path under `dir` for `name` that nothing occupies yet.
fn fresh(dir: &Path, name: &str) -> PathBuf {
    let name = clean(name);
    let first = dir.join(&name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name.as_str(), ""),
    };
    (2..).map(|n| dir.join(format!("{stem}-{n}{ext}"))).find(|p| !p.exists()).expect("an unused name")
}

/// Leave the request's bytes where the backend can open them; the path.
#[tauri::command]
pub fn file_put(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let name = header(&request, "x-name")?.to_owned();
    let bytes = body(&request)?;
    let path = fresh(&xfer_dir(&app)?, &name);
    std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Where a file sent from this device is kept for the backend: the app's
/// own data, not its cache. `message send_file -path` stores the path on
/// the row, and a failed upload is retried from it (`message retry_upload`)
/// whenever the reader asks -- after a restart too, and on Android a cache
/// is the system's to clear. So the bytes go where only the app removes
/// them, beside the store that names them.
const OUTBOX: &str = "outbox";

fn outbox_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join(OUTBOX);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

/// Keep the request's bytes for the backend to send and retry from; the path.
#[tauri::command]
pub fn file_keep(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let name = header(&request, "x-name")?.to_owned();
    let bytes = body(&request)?;
    let path = fresh(&outbox_dir(&app)?, &name);
    std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Bring the outbox under `cap` bytes, oldest copies first, never one of
/// `keep` -- the paths `message pending_uploads` names, whose upload has not
/// succeeded and which a Retry is sent from (`outbox.rs`). The page runs it
/// at start, after each upload that succeeds, when the cap is changed and
/// for "Clear sent-file copies now" (a cap of 0). What it did and left, as
/// `[removed, freed, left, pending]`.
#[tauri::command]
pub fn outbox_trim(app: AppHandle, cap: u64, keep: Vec<String>) -> Result<[u64; 4], String> {
    let dir = outbox_dir(&app)?;
    // Only a path in the outbox itself is worth keeping by name: the list
    // is the backend's, read off rows, and a stray path elsewhere names
    // nothing here.
    let keep: std::collections::HashSet<PathBuf> =
        keep.into_iter().map(PathBuf::from).filter(|p| p.parent() == Some(dir.as_path())).collect();
    let r = crate::outbox::trim(&dir, cap, &keep)?;
    Ok([r.removed, r.freed, r.left, r.pending])
}

/// The bytes the outbox holds, for Preferences to show.
#[tauri::command]
pub fn outbox_usage(app: AppHandle) -> Result<u64, String> {
    crate::outbox::usage(&outbox_dir(&app)?)
}

/// A path the backend may write `name` to, for `file_take` later: never one
/// an earlier call was given (`open.rs`'s `scratch_path`), since two
/// downloads in flight once shared one and each took back a mix of both.
#[tauri::command]
pub fn file_scratch(app: AppHandle, name: String) -> Result<String, String> {
    Ok(crate::open::scratch_path(&xfer_dir(&app)?, &name).to_string_lossy().into_owned())
}

/// The bytes the backend left at `path`, which is removed. Only the transfer
/// folder is readable this way: the webview is not to be handed the disk.
#[tauri::command]
pub fn file_take(app: AppHandle, path: String) -> Result<Response, String> {
    let dir = xfer_dir(&app)?;
    let path = PathBuf::from(path);
    if path.parent() != Some(dir.as_path()) {
        return Err("not a transfer path".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let _ = std::fs::remove_file(&path);
    Ok(Response::new(bytes))
}

/// Remove what `file_put` left at `path`, once the backend is done with it
/// (review 2026-09-29, M7): a restore's copy is the whole backup, a plain
/// one with the passwords in the clear, and it otherwise
/// stayed in the cache for good. Only the transfer folder, as `file_take`;
/// a path already gone is not an error.
#[tauri::command]
pub fn file_drop(app: AppHandle, path: String) -> Result<(), String> {
    let dir = xfer_dir(&app)?;
    let path = PathBuf::from(path);
    if path.parent() != Some(dir.as_path()) {
        return Err("not a transfer path".into());
    }
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", path.display())),
        _ => Ok(()),
    }
}

/// Where `file_save` puts files: the downloads folder. Android has none to
/// ask the path API for; the app's own data directory is where a file it
/// wrote can be found again.
fn downloads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match app.path().download_dir() {
        Ok(d) => Ok(d),
        Err(e) => app.path().app_data_dir().map(|d| d.join("Downloads")).map_err(|_| e.to_string()),
    }
}

/// Write the request's bytes to the downloads folder under `x-name`, never
/// over an existing file; where they went.
#[tauri::command]
pub fn file_save(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let name = header(&request, "x-name")?.to_owned();
    let bytes = body(&request)?;
    let dir = downloads_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = fresh(&dir, &name);
    std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    crate::open::mark_downloaded(&path);
    Ok(path.to_string_lossy().into_owned())
}

/// Open a file `file_save` put down, with the platform's own opener (the
/// page's "Open": a webview gives it no tab to show a blob in). Only a file
/// directly in the downloads folder is opened -- the check is `open.rs`'s,
/// tested alone -- so the page cannot make the shell open anything it did
/// not save itself, and only one of the kinds a viewer shows: the bytes
/// are a sender's, and a program among them is left saved, not run.
#[tauri::command]
pub fn file_open(app: AppHandle, path: String) -> Result<(), String> {
    let file = crate::open::saved_file(&path, &downloads_dir(&app)?)?;
    crate::open::open_file(&file)
}
