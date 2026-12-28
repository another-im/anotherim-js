//! Files between the webview and the backend's disk, for the calls that take
//! a path (`storage export`, `storage import`, `storage inspect_backup`, and
//! the page's HTTP: `http upload` sends what `file_put` left, `http download`
//! writes where `file_scratch` said and `file_take` collects it).
//!
//! The webview's `<input type=file>` yields bytes and a name, never a path,
//! and the backend opens paths and nothing else -- so a file picked in the
//! page is written to a transfer folder here and the backend is handed the
//! result (`file_put`), and one the backend wrote is read back out and
//! removed (`file_scratch` names the place, `file_take` collects).
//! `file_save` hands the reader a file to keep -- an attachment, a backup,
//! the log -- since the webview has no download handling of its own: on the
//! desktops through the platform's save dialog, in the downloads folder
//! under the file's own name unless the reader goes elsewhere; quietly into
//! the downloads folder for "Open", which only needs a copy to hand the
//! opener; on Android into the app's own storage.
//!
//! A file dropped on a page window comes the other way on Linux
//! (`NATIVE_DROPS`): the shell sees the drop and its paths, notes them
//! (`dropped.rs`) and tells the window's page (`DROP_EVENT`), which reads
//! each one back with `file_dropped` and attaches it as a drop in a browser
//! would be.
//!
//! Bodies are raw (`InvokeBody::Raw`) on the desktops: a backup or an
//! attachment is megabytes, and JSON-encoding those as an array of numbers
//! is not a serious way to move them. Android's IPC has no other way, so
//! there they arrive as just that array (`ipc_body.rs` reads both, and
//! refuses a body that is neither rather than writing an empty file).

use std::path::{Path, PathBuf};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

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
pub(crate) fn body(req: &Request<'_>) -> Result<Vec<u8>, String> {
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

use crate::dropped::Dropped;
use crate::ipc_body::{self, Body};
use crate::open::{Saved, clean, split_ext};

/// The transfer folder: this process's own run folder (xfer_runs.rs, C3-1),
/// made new and held by its lock while the process lives, under this
/// store's `xfer/` (`profile::subdir`, as the outbox): two instances never
/// number scratch paths in one folder nor take each other's files. The
/// user's alone (private_files.rs, N3-3).
fn xfer_dir(app: &AppHandle) -> Result<PathBuf, String> {
    static RUN: crate::xfer_runs::Current = crate::xfer_runs::Current::new();
    let root = xfer_root(app)?;
    RUN.dir(|| crate::xfer_runs::start(&root, crate::private_files::dir, crate::private_files::new_dir)).map_err(|e| format!("{}: {e}", root.display()))
}

/// This store's transfer folders' folder, the run folders under it.
fn xfer_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::profile::subdir(&app.path().app_cache_dir().map_err(|e| e.to_string())?).join(XFER))
}

/// How old a file an older build left directly in `xfer/` (before run
/// folders) must be before the start removes it (xfer_runs.rs `sweep`).
const LOOSE_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// At start: the run folders of instances no longer running go, what a
/// killed run left in them (a plain backup being restored, a decrypted
/// download) with them; a live instance's stay (xfer_runs.rs, C3-1).
pub fn sweep_xfer(app: &AppHandle) {
    if let Ok(root) = xfer_root(app) {
        crate::xfer_runs::sweep(&root, LOOSE_AGE, std::time::SystemTime::now());
    }
}

/// Whether anything is at `p`, a link to nothing included (`exists`
/// follows a link and says no for a dangling one).
fn occupied(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

/// A path under `dir` for `name` that nothing occupies yet.
fn fresh(dir: &Path, name: &str) -> PathBuf {
    let name = clean(name);
    let first = dir.join(&name);
    if !occupied(&first) {
        return first;
    }
    let (stem, ext) = split_ext(&name);
    (2..).map(|n| dir.join(format!("{stem}-{n}{ext}"))).find(|p| !occupied(p)).expect("an unused name")
}

/// Write `bytes` under `dir` as `name`, or a name beside it nothing has;
/// the path. Made new (O_EXCL), never written through whatever took the
/// name meanwhile -- a link planted there included (else Open's quiet save
/// could write through a dangling link in Downloads).
fn write_fresh(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    write_fresh_with(dir, name, bytes, |p| std::fs::OpenOptions::new().write(true).create_new(true).open(p))
}

/// [`write_fresh`] for the shell's own copies (the transfer folder, the
/// outbox): the file 0600 (private_files.rs).
fn write_private(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    write_fresh_with(dir, name, bytes, crate::private_files::create_new)
}

fn write_fresh_with(dir: &Path, name: &str, bytes: &[u8], create: impl Fn(&Path) -> std::io::Result<std::fs::File>) -> Result<PathBuf, String> {
    use std::io::Write;
    loop {
        let path = fresh(dir, name);
        match create(&path) {
            Ok(mut f) => {
                if let Err(e) = f.write_all(bytes) {
                    // A full disk: no cut file left under the name.
                    drop(f);
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("{}: {e}", path.display()));
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", path.display())),
        }
    }
}

/// `path` when it is a file directly in the transfer folder: the only place
/// the page may have the shell read or remove.
fn xfer_path(app: &AppHandle, path: String) -> Result<PathBuf, String> {
    let dir = xfer_dir(app)?;
    let path = PathBuf::from(path);
    if path.parent() != Some(dir.as_path()) {
        return Err("not a transfer path".into());
    }
    Ok(path)
}

/// Leave the request's bytes where the backend can open them; the path.
#[tauri::command]
pub fn file_put(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let name = ipc_body::name(header(&request, "x-name")?)?;
    let bytes = body(&request)?;
    write_private(&xfer_dir(&app)?, &name, &bytes).map(|p| p.to_string_lossy().into_owned())
}

/// The folder a file the page writes in pieces goes to (`file_begin`):
/// `xfer`, where `file_put` leaves one, or `outbox`, where `file_keep` does.
fn place_dir(app: &AppHandle, place: &str) -> Result<PathBuf, String> {
    match place {
        "xfer" => xfer_dir(app),
        "outbox" => outbox_dir(app),
        _ => Err(format!("no such place: {place}")),
    }
}

/// Start a file the page hands over in pieces (`file_append`), as
/// `file_put` (`place` "xfer") or `file_keep` ("outbox") would have
/// written it whole: an empty new file under `name`, its path. A file of
/// hundreds of megabytes -- a video picked to send -- is never one IPC body
/// and never one buffer in the page: the page reads it a slice at a time
/// (a file of hundreds of MB sent whole can take the window down, and
/// nothing is sent).
#[tauri::command]
pub fn file_begin(app: AppHandle, begun: State<'_, Begun>, place: String, name: String) -> Result<String, String> {
    let path = write_private(&place_dir(&app, &place)?, &name, &[])?;
    begun.add(&path);
    Ok(path.to_string_lossy().into_owned())
}

/// The files `file_begin` started and the page is still writing: the only
/// ones `file_append` extends (a copy in the outbox
/// that a Retry sends from, or the backend's scratch file mid-download, was
/// any page's to append to). In memory: a restart ends every write.
#[derive(Default)]
pub struct Begun(std::sync::Mutex<std::collections::HashSet<PathBuf>>);

impl Begun {
    fn add(&self, path: &Path) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf());
    }
    fn has(&self, path: &Path) -> bool {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).contains(path)
    }
    /// The write is over: done (the backend takes the path) or dropped.
    pub fn end(&self, path: &Path) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(path);
    }
}

/// The write `file_begin` started at `path` is over (the page has all of
/// it there, or gave up): no more pieces go to it.
#[tauri::command]
pub fn file_end(begun: State<'_, Begun>, path: String) {
    begun.end(Path::new(&path));
}

/// One piece of a file `file_begin` started: `x-path` (percent-encoded) names
/// it, `x-offset` says where the piece goes, which must be the file's length
/// so far -- a piece lost or sent twice is an error, never a file with a
/// hole or a repeat in it. Only a file `file_begin` started and not yet
/// ended (`Begun`), directly in the transfer folder or the outbox.
#[tauri::command]
pub async fn file_append(app: AppHandle, begun: State<'_, Begun>, request: Request<'_>) -> Result<(), String> {
    let path = PathBuf::from(ipc_body::name(header(&request, "x-path")?)?);
    let offset: u64 = header(&request, "x-offset")?.parse().map_err(|_| "x-offset is not a number".to_string())?;
    let parent = path.parent().map(Path::to_path_buf);
    if parent != Some(xfer_dir(&app)?) && parent != Some(outbox_dir(&app)?) {
        return Err("not a transfer path".into());
    }
    if !begun.has(&path) {
        return Err("not a file being written".into());
    }
    let bytes = body(&request)?;
    tauri::async_runtime::spawn_blocking(move || append_at(&path, offset, &bytes)).await.map_err(|e| e.to_string())?
}

/// `bytes` onto the end of the regular file at `path`, which must be
/// `offset` long now.
fn append_at(path: &Path, offset: u64, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let meta = path.symlink_metadata().map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{}: not a file", path.display()));
    }
    if meta.len() != offset {
        return Err(format!("{}: {} bytes so far, not {offset}", path.display(), meta.len()));
    }
    let mut f = std::fs::OpenOptions::new().append(true).open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    f.write_all(bytes).map_err(|e| format!("{}: {e}", path.display()))
}

/// Where a file sent from this device is kept for the backend: the app's
/// own data, not its cache. `message send_file -path` stores the path on
/// the row, and a failed upload is retried from it (`message retry_upload`)
/// whenever the reader asks -- after a restart too, and on Android a cache
/// is the system's to clear. So the bytes go where only the app removes
/// them, beside the store that names them.
const OUTBOX: &str = "outbox";

fn outbox_dir(app: &AppHandle) -> Result<PathBuf, String> {
    // A profile's own under `--profile NAME`, a store's own under
    // `stores/TAG` when directories are given by hand (profile.rs,
    // `subdir`): the files its store names, trimmed by its own bound.
    let dir = crate::profile::subdir(&app.path().app_data_dir().map_err(|e| e.to_string())?).join(OUTBOX);
    crate::private_files::dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

/// Keep the request's bytes for the backend to send and retry from; the path.
#[tauri::command]
pub fn file_keep(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let name = ipc_body::name(header(&request, "x-name")?)?;
    let bytes = body(&request)?;
    write_private(&outbox_dir(&app)?, &name, &bytes).map(|p| p.to_string_lossy().into_owned())
}

/// A file another app shared, which the Android shell copied into
/// `<cache>/incoming` (ShareInbox.kt), moved into the outbox under `name`
/// for the backend to send and retry from, as `file_keep` would have
/// written it; the path. The page holds such a file by its path alone and
/// never its bytes: a shared video would cross the WebView twice, as base64 and then as Android's JSON
/// array of numbers, and the renderer was killed for it.
#[tauri::command(async)]
pub fn file_adopt(app: AppHandle, path: String, name: String) -> Result<String, String> {
    let incoming = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(INCOMING);
    let src = crate::outbox::adoptable(&incoming, Path::new(&path))?;
    let dir = outbox_dir(&app)?;
    let first = fresh(&dir, &name);
    let cleaned = clean(&name);
    let (stem, ext) = split_ext(&cleaned);
    let (stem, ext) = (stem.to_string(), ext.to_string());
    let names = std::iter::once(first).chain((2..10_000).map(move |n| dir.join(format!("{stem}-{n}{ext}"))));
    let adopted = crate::outbox::adopt(&src, names).map(|p| p.to_string_lossy().into_owned())?;
    // A dropped file's own folder (`hold_copy`) is left empty: it goes too.
    if let Some(dir) = src.parent().filter(|d| is_drop_dir(d)) {
        let _ = std::fs::remove_dir(dir);
    }
    Ok(adopted)
}

/// [`file_adopt`] for a picture: a copy of it goes into the outbox, with
/// `clean` without the place, the time and the camera written in it
/// (photo_meta.rs, issue #308), and the file stays where it is, should it be
/// sent the other way after all; it goes with the share or the drop it came
/// in. `unread`: such data may be in it and could not be taken out.
/// `unsure`: nobody told its type; one whose first bytes are no picture's is
/// moved as [`file_adopt`] moves it, unread (`moved`).
#[tauri::command(async)]
pub fn file_adopt_photo(app: AppHandle, path: String, name: String, clean: bool, unsure: Option<bool>) -> Result<serde_json::Value, String> {
    use crate::photo_meta::Mended;
    let incoming = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(INCOMING);
    let src = crate::outbox::adoptable(&incoming, Path::new(&path))?;
    if unsure == Some(true) {
        use std::io::Read;
        let mut head = Vec::new();
        let opened = std::fs::File::open(&src).map_err(|e| format!("{}: {e}", src.display()))?;
        let size = opened.metadata().map_err(|e| format!("{}: {e}", src.display()))?.len();
        opened.take(crate::photo_meta::HEAD as u64).read_to_end(&mut head).map_err(|e| format!("{}: {e}", src.display()))?;
        if !crate::photo_meta::looks_picture(&head, &name) {
            return Ok(serde_json::json!({ "path": file_adopt(app, path, name)?, "size": size, "unread": false, "moved": true }));
        }
    }
    let file = std::fs::read(&src).map_err(|e| format!("{}: {e}", src.display()))?;
    let mended = if clean { crate::photo_meta::mend(&file) } else { Mended::Same };
    let bytes = if let Mended::Clean(bytes) = &mended { bytes } else { &file };
    let kept = write_private(&outbox_dir(&app)?, &name, bytes)?;
    Ok(serde_json::json!({ "path": kept.to_string_lossy(), "size": bytes.len(), "unread": mended == Mended::Unread }))
}

/// The clean JPEG in a camera's raw the shell holds (photo_meta.rs `raw_jpeg`),
/// to be sent in its place (issue #332); empty for any other file, of which
/// no more than the first bytes are read.
#[tauri::command(async)]
pub fn file_photo_jpeg(app: AppHandle, path: String) -> Result<tauri::ipc::Response, String> {
    use std::io::Read;
    let incoming = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(INCOMING);
    let src = crate::outbox::adoptable(&incoming, Path::new(&path))?;
    let told = |e: std::io::Error| format!("{}: {e}", src.display());
    let mut file = std::fs::File::open(&src).map_err(told)?;
    let mut bytes = Vec::new();
    (&mut file).take(crate::photo_meta::HEAD as u64).read_to_end(&mut bytes).map_err(told)?;
    if !crate::photo_meta::may_be_raw(&bytes) {
        return Ok(tauri::ipc::Response::new(Vec::new()));
    }
    file.read_to_end(&mut bytes).map_err(told)?;
    Ok(tauri::ipc::Response::new(crate::photo_meta::raw_jpeg(&bytes).unwrap_or_default()))
}

/// Whether `dir` is one `hold_copy` made: `drop-…` under `incoming`.
fn is_drop_dir(dir: &Path) -> bool {
    dir.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(DROP_PREFIX))
}

/// What `hold_copy` names its folders with, under `incoming`.
const DROP_PREFIX: &str = "drop-";

/// A dropped file the shell holds (`file_dropped_hold`) let go unsent: the
/// tray's file removed, its draft discarded. The copy and its folder are
/// removed; only such a copy (else a large drop taken back out of the tray
/// stays in the cache for good). Gone already is fine.
#[tauri::command]
pub fn file_dropped_release(app: AppHandle, path: String) -> Result<(), String> {
    let incoming = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(INCOMING);
    let path = PathBuf::from(path);
    let dir = path.parent().filter(|d| d.parent() == Some(incoming.as_path()) && is_drop_dir(d)).ok_or("not a held drop")?;
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", dir.display())),
        _ => Ok(()),
    }
}

/// At start: the shell's own folders made the user's alone, what an older
/// build left readable to others included (N3-3); the transfer folder's
/// leftovers go by `sweep_xfer`.
pub fn sweep_private(app: &AppHandle) {
    if let Ok(xfer) = xfer_root(app) {
        crate::private_files::tighten(&xfer);
    }
    if let Ok(data) = app.path().app_data_dir() {
        crate::private_files::tighten(&crate::profile::subdir(&data).join(OUTBOX));
    }
    if let Ok(cache) = app.path().app_cache_dir() {
        crate::private_files::tighten(&cache.join(INCOMING));
        crate::private_files::tighten(&cache.join(crate::notify_icon::DIR));
    }
}

/// Whether held-drop folder `name` (`drop-PID-N`) is another running
/// instance's: a profile's beside this one keeps its files until they are sent.
fn held_elsewhere(name: &str) -> bool {
    let pid = name.strip_prefix(DROP_PREFIX).and_then(|r| r.split('-').next()).and_then(|p| p.parse::<u32>().ok());
    pid.is_some_and(|p| p != std::process::id() && Path::new("/proc").join(p.to_string()).exists())
}

/// At start: every dropped file a run before held and never sent goes. The
/// page's hold of one does not outlive its run.
pub fn sweep_dropped(app: &AppHandle) {
    let Ok(cache) = app.path().app_cache_dir() else { return };
    let Ok(entries) = std::fs::read_dir(cache.join(INCOMING)) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if is_drop_dir(&p) && !held_elsewhere(&e.file_name().to_string_lossy()) && e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            let _ = std::fs::remove_dir_all(&p);
        }
    }
}

/// ShareInbox.kt's INCOMING_DIR, under the cache both name the same way.
const INCOMING: &str = "incoming";

/// Bring the outbox under `cap` bytes, oldest copies first, never one of
/// `keep` -- the paths `message pending_uploads` names, whose upload has not
/// succeeded and which a Retry is sent from, and the ones the page holds on
/// their way to a row -- and never one kept in the last minutes (`outbox.rs`). The page runs it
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
    // A copy younger than the grace is on its way to a row (outbox.rs, GRACE).
    let r = crate::outbox::trim(&dir, cap, &keep, crate::outbox::GRACE)?;
    Ok([r.removed, r.freed, r.left, r.pending])
}

/// The bytes the outbox holds, for Preferences to show.
#[tauri::command]
pub fn outbox_usage(app: AppHandle) -> Result<u64, String> {
    crate::outbox::usage(&outbox_dir(&app)?)
}

/// What the shell keeps readable of `acc`, logged out (account_files.rs):
/// its notices' pictures, and of `paths` (its messages' files that no other
/// account names, ui/src/state/account-files.ts) the ones in the outbox or
/// among the backend's downloads; `all`: every account's. Those that could
/// not go yet, `acc` itself for its pictures. Off the main thread: a sent
/// album is many files.
#[tauri::command(async)]
pub fn account_files_forget(app: AppHandle, acc: String, paths: Vec<String>, all: bool) -> Result<Vec<String>, String> {
    let mut folders = vec![outbox_dir(&app)?];
    folders.extend(backend_data_dir(&app).map(|d| d.join("attachments")));
    let mut left = crate::account_files::forget(&folders, &paths, all);
    let pictures = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(crate::notify_icon::DIR);
    if !crate::account_files::forget_pictures(&pictures, &crate::notify::account_dir(&acc), all) {
        left.push(acc);
    }
    Ok(left)
}

/// The backend's data directory, where it keeps what it downloaded
/// (`attachments`): app.rs `store_dirs` on Android, else profile.rs's.
fn backend_data_dir(app: &AppHandle) -> Option<PathBuf> {
    if cfg!(target_os = "android") {
        return app.path().app_data_dir().ok().map(|d| d.join(crate::args::PRODUCT_SEGMENT).join("data"));
    }
    crate::profile::data_dir()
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
/// Off the main thread, as `file_adopt`: a big file read there froze every window.
#[tauri::command(async)]
pub fn file_take(app: AppHandle, path: String) -> Result<Response, String> {
    let path = xfer_path(&app, path)?;
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let _ = std::fs::remove_file(&path);
    Ok(Response::new(bytes))
}

/// Remove what `file_put` left at `path`, once the backend is done with it:
/// a restore's copy is the whole backup, a plain
/// one with the passwords in the clear, and it otherwise
/// stayed in the cache for good. Only the transfer folder, as `file_take`;
/// a path already gone is not an error.
#[tauri::command]
pub fn file_drop(app: AppHandle, begun: State<'_, Begun>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    // A piecewise write into the outbox that failed is dropped as well:
    // only one still being written, never a sent copy
    // a Retry goes from.
    let path = if begun.has(&path) && path.parent() == Some(outbox_dir(&app)?.as_path()) {
        path
    } else {
        xfer_path(&app, path.to_string_lossy().into_owned())?
    };
    begun.end(&path);
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", path.display())),
        _ => Ok(()),
    }
}

/// Where `file_save` puts files without asking, and where its dialog
/// starts: the downloads folder. Android has none to ask the path API for;
/// the app's own data directory is where a file it wrote can be found again.
fn downloads_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match app.path().download_dir() {
        Ok(d) => Ok(d),
        Err(e) => app.path().app_data_dir().map(|d| d.join("Downloads")).map_err(|_| e.to_string()),
    }
}

/// The error `file_save` gives when the reader closed the save dialog
/// without choosing a place: nothing was written, and the page says
/// nothing about it (ui/src/protocol/transport.ts, `SAVE_CANCELLED`).
pub const CANCELLED: &str = "cancelled";

/// Write the request's bytes for the reader to keep; the path they went to.
///
/// On the desktops the platform's save dialog asks where, starting in the
/// downloads folder with `x-name` (cleaned) as the name; the place the
/// reader chose is written, over a file already there when that is what
/// they chose (the dialog asked them about it), and a dialog closed without
/// a choice is `CANCELLED`. With an `x-quiet` header -- "Open", which only
/// needs a copy for the opener -- and always on Android, where the dialog
/// would have nothing to show but the app's private storage, no dialog:
/// the downloads folder (`downloads_dir`), never over an existing file, or
/// its `another.im` folder for a kind "Open" never opens. Either way the file is marked as downloaded and noted in `Saved`, so
/// `file_open` takes it wherever it is.
#[tauri::command]
pub async fn file_save(
    app: AppHandle,
    window: tauri::WebviewWindow,
    saved: State<'_, Saved>,
    folders: State<'_, Folders>,
    request: Request<'_>,
) -> Result<String, String> {
    let name = ipc_body::name(header(&request, "x-name")?)?;
    // Only a page window saves without the dialog: the XML console's
    // capability promises the reader chooses.
    let quiet = request.headers().contains_key("x-quiet") && crate::page_windows::is_page(window.label());
    let bytes = body(&request)?;
    // The dialog's title in the page's language (Linux's portal dialog
    // needs one; the plugin's has its own).
    let title = request.headers().get("x-title").and_then(|v| v.to_str().ok()).and_then(|t| ipc_body::name(t).ok()).unwrap_or_default();
    // Into a folder the reader picked for "Save all" (`file_pick_folder`):
    // no dialog per file, never over what is there.
    let into = match request.headers().get("x-folder") {
        Some(v) if crate::page_windows::is_page(window.label()) => Some(folders.get(v.to_str().map_err(|_| "x-folder is not text".to_string())?)?),
        Some(_) => return Err("not a page window".into()),
        None => None,
    };
    let dir = downloads_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = if let Some(into) = into {
        write_fresh(&into, &name, &bytes)?
    } else if quiet || cfg!(target_os = "android") {
        // A kind "Open" never opens goes into a folder of its own, not
        // beside the installers in the downloads folder (`quiet_dir`).
        let dir = crate::open::quiet_dir(&dir, &name);
        std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        write_fresh(&dir, &name, &bytes)?
    } else {
        let path = ask(&app, &window, &title, &dir, &name).await?;
        std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
        path
    };
    crate::open::mark_downloaded(&path);
    saved.remember(&path);
    Ok(path.to_string_lossy().into_owned())
}

/// Hand the reader a file already on disk, as `file_save` hands one it is
/// given the bytes of: `path` is a file in the transfer folder (one the
/// page wrote in pieces, or the backend wrote there: `file export`, `http
/// download`), moved -- never read into memory, never through the page --
/// to where the save dialog says, or quietly (`quiet`, and always on
/// Android) into the downloads folder under a name nothing has. The
/// path it went to, never through the page: a file of hundreds of MB
/// crossing the page twice on its way to the disk can take the window down.
#[tauri::command]
pub async fn file_save_from(
    app: AppHandle,
    window: tauri::WebviewWindow,
    saved: State<'_, Saved>,
    folders: State<'_, Folders>,
    path: String,
    name: String,
    title: Option<String>,
    quiet: Option<bool>,
    folder: Option<String>,
) -> Result<String, String> {
    let src = xfer_path(&app, path)?;
    if !src.symlink_metadata().map(|m| m.is_file()).unwrap_or(false) {
        return Err(format!("{}: not a file", src.display()));
    }
    // As file_save: only a page window saves without the dialog.
    let page = crate::page_windows::is_page(window.label());
    let quiet = quiet.unwrap_or(false) && page;
    let into = match folder {
        Some(id) if page => Some(folders.get(&id)?),
        Some(_) => return Err("not a page window".into()),
        None => None,
    };
    let dir = downloads_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = if let Some(into) = into {
        tauri::async_runtime::spawn_blocking(move || move_fresh(&src, &into, &name)).await.map_err(|e| e.to_string())??
    } else if quiet || cfg!(target_os = "android") {
        let dir = crate::open::quiet_dir(&dir, &name);
        std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        tauri::async_runtime::spawn_blocking(move || move_fresh(&src, &dir, &name)).await.map_err(|e| e.to_string())??
    } else {
        let chosen = match ask(&app, &window, title.as_deref().unwrap_or(""), &dir, &name).await {
            Ok(p) => p,
            Err(e) => {
                let _ = std::fs::remove_file(&src);
                return Err(e);
            }
        };
        tauri::async_runtime::spawn_blocking(move || move_over(&src, &chosen)).await.map_err(|e| e.to_string())??
    };
    crate::open::mark_downloaded(&path);
    saved.remember(&path);
    Ok(path.to_string_lossy().into_owned())
}

/// The folders the reader picked for "Save all" (`file_pick_folder`), by
/// the name the page was given for each: the page names a folder by that
/// alone, never by a path, so it can write only where the reader chose. In
/// memory only, as `Saved`.
#[derive(Default)]
pub struct Folders(std::sync::Mutex<std::collections::HashMap<String, PathBuf>>);

impl Folders {
    /// Note `dir`, picked; the name the page calls it by.
    pub fn add(&self, dir: PathBuf) -> String {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let id = format!("folder-{}", map.len() + 1);
        map.insert(id.clone(), dir);
        id
    }

    /// The folder `id` names.
    pub fn get(&self, id: &str) -> Result<PathBuf, String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned().ok_or_else(|| "no such folder".to_owned())
    }
}

/// A folder picked: the page's name for it and where it is (for the notice).
#[derive(serde::Serialize)]
pub struct PickedFolder {
    id: String,
    path: String,
}

/// "Save all": the platform's folder chooser, once, over the window, in the
/// downloads folder; the folder picked, which `file_save` and
/// `file_save_from` then write each file into under a name nothing has
/// (`folder`), or `CANCELLED`. A page window's alone. Android has none:
/// there every file goes to Downloads.
#[tauri::command]
pub async fn file_pick_folder(app: AppHandle, window: tauri::WebviewWindow, folders: State<'_, Folders>, title: Option<String>) -> Result<PickedFolder, String> {
    if !crate::page_windows::is_page(window.label()) {
        return Err("not a page window".into());
    }
    let dir = downloads_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let title = title.as_deref().and_then(|t| ipc_body::name(t).ok()).unwrap_or_default();
    let picked = ask_folder(&app, &window, &title, &dir).await?;
    if !picked.is_dir() {
        return Err(format!("{}: not a folder", picked.display()));
    }
    Ok(PickedFolder { path: picked.to_string_lossy().into_owned(), id: folders.add(picked) })
}

/// The platform's folder chooser (the plugin's, or the FileChooser portal's
/// inside the Flatpak, as `ask`); the folder, or `CANCELLED`.
#[cfg(not(target_os = "android"))]
async fn ask_folder(app: &AppHandle, window: &tauri::WebviewWindow, title: &str, dir: &Path) -> Result<PathBuf, String> {
    #[cfg(all(unix, not(target_os = "macos")))]
    if crate::portal::in_flatpak() {
        let title = if title.trim().is_empty() { "Save all" } else { title };
        return crate::portal::pick_folder(window, title, dir).await?.ok_or_else(|| CANCELLED.into());
    }
    let _ = title;
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let dialog = app.dialog().file().set_directory(dir).set_parent(window);
    dialog.pick_folder(move |chosen| {
        let _ = tx.send(chosen);
    });
    match rx.await {
        Ok(Some(chosen)) => chosen.into_path().map_err(|e| e.to_string()),
        _ => Err(CANCELLED.into()),
    }
}

#[cfg(target_os = "android")]
async fn ask_folder(_app: &AppHandle, _window: &tauri::WebviewWindow, _title: &str, _dir: &Path) -> Result<PathBuf, String> {
    Err("no folder chooser here".into())
}

/// `src` moved to `dest`, over what is there (the reader chose it in the
/// dialog, which asked): renamed where the two share a disk, else copied a
/// piece at a time and `src` removed; `dest`.
fn move_over(src: &Path, dest: &Path) -> Result<PathBuf, String> {
    if std::fs::rename(src, dest).is_err() {
        // The staged copy goes only once the bytes are where the reader
        // chose: a failed copy can be tried again.
        std::fs::copy(src, dest).map_err(|e| format!("{}: {e}", dest.display()))?;
        let _ = std::fs::remove_file(src);
    }
    Ok(dest.to_path_buf())
}

/// `src` moved under `dir` as `name`, or a name beside it nothing has, as
/// `write_fresh` writes: never over or through whatever is there. A hard
/// link where the two share a disk (which fails, rather than replaces, when
/// the name is taken), else a copy into a file made new; `src` removed.
fn move_fresh(src: &Path, dir: &Path, name: &str) -> Result<PathBuf, String> {
    loop {
        let dest = fresh(dir, name);
        match std::fs::hard_link(src, &dest) {
            Ok(()) => {
                let _ = std::fs::remove_file(src);
                return Ok(dest);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {}
        }
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(mut out) => {
                let copied = std::fs::File::open(src).and_then(|mut f| std::io::copy(&mut f, &mut out));
                drop(out);
                if let Err(e) = copied {
                    let _ = std::fs::remove_file(&dest);
                    return Err(format!("{}: {e}", dest.display()));
                }
                let _ = std::fs::remove_file(src);
                return Ok(dest);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", dest.display())),
        }
    }
}

/// The platform's save dialog (tauri-plugin-dialog: GTK's file chooser on
/// Linux, NSSavePanel on macOS, IFileSaveDialog on Windows), in `dir` with
/// `name` suggested, over the window that asked; the path chosen, or
/// `CANCELLED`. The plugin shows it on the main thread and calls back; this
/// command is async, so it waits on the answer off that thread.
///
/// Inside the Flatpak the desktop's own dialog through the FileChooser
/// portal instead (portal.rs): the plugin's GTK chooser never goes
/// through the portal and sees only the sandbox, where nothing but
/// Downloads exists. `title` is the portal dialog's.
#[cfg(not(target_os = "android"))]
async fn ask(app: &AppHandle, window: &tauri::WebviewWindow, title: &str, dir: &Path, name: &str) -> Result<PathBuf, String> {
    #[cfg(all(unix, not(target_os = "macos")))]
    if crate::portal::in_flatpak() {
        let title = if title.trim().is_empty() { "Save" } else { title };
        return crate::portal::save_file(window, title, dir, &clean(name)).await?.ok_or_else(|| CANCELLED.into());
    }
    let _ = title;
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let dialog = app.dialog().file().set_file_name(clean(name)).set_directory(dir).set_parent(window);
    dialog.save_file(move |chosen| {
        let _ = tx.send(chosen);
    });
    match rx.await {
        Ok(Some(chosen)) => chosen.into_path().map_err(|e| e.to_string()),
        _ => Err(CANCELLED.into()),
    }
}

#[cfg(target_os = "android")]
async fn ask(_app: &AppHandle, _window: &tauri::WebviewWindow, _title: &str, dir: &Path, name: &str) -> Result<PathBuf, String> {
    Ok(fresh(dir, name))
}

/// Open a file `file_save` put down, with the platform's own opener (the
/// page's "Open": a webview gives it no tab to show a blob in). Only a file
/// directly in the downloads folder, or one this shell process saved
/// wherever the save dialog put it, is opened -- the check is `open.rs`'s,
/// tested alone -- so the page cannot make the shell open anything it did
/// not save itself, and only one of the kinds a viewer shows: the bytes
/// are a sender's, and a program among them is left saved, not run.
#[tauri::command]
pub fn file_open(app: AppHandle, saved: State<'_, Saved>, path: String) -> Result<(), String> {
    let file = saved.check(&path, &downloads_dir(&app)?)?;
    crate::opener::open(crate::opener::Target::File(&file), crate::activation::launch_token())
}

/// The days of the log before the `keep` that end today removed beside
/// today's file `path` (Settings' "Enable logging",
/// ui/src/state/log-days.ts): only files named as a day's log, the check
/// log_days.rs's. Its folder is looked after from now on: the day's file
/// moved aside in pieces as it grows, all of them bounded (forge #283).
#[tauri::command]
pub fn log_prune(path: String, keep: usize) -> Result<(), String> {
    crate::log_days::prune(&path, keep)?;
    if let Some(dir) = Path::new(&path).parent() {
        crate::log_days::keep(dir.to_owned(), crate::log_mask::sweep);
    }
    Ok(())
}

/// The day's log files beside today's file `path`, the newest first, for
/// the anonymous report (ui/src/views/sheets/report.ts).
#[tauri::command(async)]
pub fn log_files(path: String) -> Result<Vec<String>, String> {
    crate::log_days::files_beside(&path)
}

/// One of them, `name`, as text: only a day's log, only in that folder.
#[tauri::command(async)]
pub fn log_file_read(path: String, name: String) -> Result<String, String> {
    crate::log_days::read_beside(&path, &name).map(|text| crate::log_mask::mask(&text))
}

/// The page's log choice, kept on Android beside the logs
/// (log_days.rs CHOICE_FILE): on at `level`, or off. Each start of the
/// backend there -- the app's, a push's with no page (headless.rs) --
/// writes to the day's file at that level from its first line (app.rs
/// `store_dirs`). Elsewhere the page alone starts the backend's file.
#[tauri::command]
pub fn log_choice(app: AppHandle, on: bool, level: String) -> Result<(), String> {
    if !on {
        crate::log_days::rest();
    }
    #[cfg(target_os = "android")]
    {
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(crate::args::PRODUCT_SEGMENT);
        crate::log_days::choice_write(&dir, on.then_some(level.as_str())).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, level);
        Ok(())
    }
}

/// Today's log file opened with the system's own handler (Settings' "Log
/// file", Open): only a file named as a day's log that is there, so the
/// page can have nothing else opened, and a log is text, never run.
#[tauri::command]
pub fn log_open(path: String) -> Result<(), String> {
    let file = crate::log_days::checked(&path)?;
    if !file.is_file() {
        return Err("no log file yet".into());
    }
    // What the keeper has not come to yet: a file that cannot be masked is not opened.
    crate::log_mask::scrub(&file, 0).map_err(|e| e.to_string())?;
    crate::opener::open(crate::opener::Target::File(&file), crate::activation::launch_token())
}

/// Whether the shell takes the files dropped on a page window itself
/// (Tauri's drag-and-drop handler on: `window_frame.rs` for the main
/// window, `page_window.rs` for those beside it), rather than leaving the
/// drop to the page as a browser would. Linux's alone: WebKitGTK no longer
/// gives a page the contents of a file dragged onto it (2.50.3, the
/// workaround for CVE-2025-13947), only its address, and a drop the page
/// did not take would be loaded in the window (a PDF from the GNOME
/// desktop replacing the app with WebKit's error page). GTK hands the shell the paths; inside the Flatpak those are
/// the host's, and the files come through the document portal instead
/// (app.rs's `portal_drops`, dropped.rs). macOS's, Windows' and Android's webviews
/// still give the page an ordinary HTML5 drop, `dataTransfer.files`, and
/// there Tauri's handler would only take it from the page (tauri.conf.json
/// has it off).
pub const NATIVE_DROPS: bool = cfg!(all(unix, not(target_os = "macos"), not(target_os = "android")));

/// Told to a page window about a drag of files over it, when the shell
/// takes drops (`NATIVE_DROPS`): `{stage: "enter"}` as one comes over the
/// window, `{stage: "leave"}` as it goes without a drop, and `{stage:
/// "drop", paths}` with the files dropped that `file_dropped` will read
/// (none when nothing dropped was a file it may).
pub const DROP_EVENT: &str = "file-drop";

#[derive(serde::Serialize, Clone)]
struct DropStage<'a> {
    stage: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    paths: Option<Vec<String>>,
    /// The folders among the paths dropped, which are never read: the page
    /// says at once that a folder cannot be sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    folders: Option<usize>,
    /// Each path's size, in the same order: the page reads a small file's
    /// bytes (`file_dropped`) and has a large one held (`file_dropped_hold`).
    #[serde(skip_serializing_if = "Option::is_none")]
    sizes: Option<Vec<u64>>,
}

/// A page window's drag-and-drop event (`app.rs`'s window events): the
/// dropped files noted for `file_dropped`, and the stage told to the
/// window's page. The pointer's moves are Tauri's own `tauri://drag-over`,
/// which the page has no use for.
pub fn on_drag_drop(window: &tauri::Window, event: &tauri::DragDropEvent) {
    use tauri::Emitter;
    let label = window.label();
    let stage = match event {
        tauri::DragDropEvent::Enter { .. } => DropStage { stage: "enter", paths: None, folders: None, sizes: None },
        tauri::DragDropEvent::Leave => DropStage { stage: "leave", paths: None, folders: None, sizes: None },
        tauri::DragDropEvent::Drop { paths, .. } => {
            // Inside the Flatpak, the document portal's files for this drag
            // in place of the host's paths (dropped.rs, app.rs's `portal_drops`).
            let dropped = window.state::<Dropped>();
            let now = std::time::Instant::now();
            let own = dropped.own_drag_ends(label);
            let paths = &dropped.through_portal(label, paths, now);
            // A drag the page started itself is no file drop (dropped.rs,
            // app.rs's `own_drags`): whatever file:// it names stays unread.
            let noted = if own { Vec::new() } else { dropped.note(label, paths, now) };
            // Files for the page: it may bring the window forward for them.
            if !noted.is_empty() {
                dropped.landed(label, now);
            }
            if own && !paths.is_empty() {
                eprintln!("anotherim: a drag that started in {label} itself dropped on it: none of its {} paths is read", paths.len());
            } else if noted.len() < paths.len() {
                eprintln!("anotherim: {} of the {} paths dropped on {label} are not files the page may read", paths.len() - noted.len(), paths.len());
            }
            let folders = if own { 0 } else { paths.iter().filter(|p| p.is_dir()).count() };
            let sizes = noted.iter().map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)).collect();
            DropStage { stage: "drop", paths: Some(noted), folders: (folders > 0).then_some(folders), sizes: Some(sizes) }
        }
        _ => return,
    };
    if let Err(err) = window.emit_to(tauri::EventTarget::webview_window(label), DROP_EVENT, stage) {
        eprintln!("anotherim: could not tell {label} about a drop: {err}");
    }
}

/// Bring this window to the front, shown and focused, for the files just
/// dropped on it and put in the open chat's draft (else the app stays in
/// the background); the page then puts the
/// caret in the message field. Only for a file drop the shell saw on this
/// window just before, once (`Dropped::raise_for_drop`), where it takes
/// drops; elsewhere at most once in a while. On Linux with the drag's own
/// time, which X11's window managers weigh against the focus-stealing
/// rules; on Wayland the desktop decides (GNOME may say "another.im is
/// ready" instead). Whether the window was asked to come forward.
#[tauri::command]
pub fn window_drop_raise(window: tauri::WebviewWindow, dropped: State<'_, Dropped>) -> bool {
    let Some(time) = dropped.raise_for_drop(window.label(), NATIVE_DROPS, std::time::Instant::now()) else { return false };
    if window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
        return false;
    }
    crate::app::bring_up_at(&window, time);
    true
}

/// The bytes of a file just dropped on this window, by the path `DROP_EVENT`
/// named: only one the shell itself saw dropped on the window that asks,
/// once and within a minute (`dropped.rs`), never any other file on the
/// disk. Off the main thread: a dropped video is hundreds of megabytes.
#[tauri::command]
pub async fn file_dropped(window: tauri::WebviewWindow, dropped: State<'_, Dropped>, path: String) -> Result<Response, String> {
    let path = dropped.take(window.label(), &path, std::time::Instant::now())?;
    let read = tauri::async_runtime::spawn_blocking(move || std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display())));
    let bytes = read.await.map_err(|e| e.to_string())??;
    Ok(Response::new(bytes))
}

/// A file just dropped on this window, by the path `DROP_EVENT` named (as
/// `file_dropped` takes one), copied a piece at a time beside the files
/// another app shared (`<cache>/incoming`), where `file_adopt` moves it into
/// the outbox at the send: `{path, size}`. The page holds it by that path
/// and never reads it (`state/held-file.ts`): a dropped video of hundreds of
/// megabytes read into the page and handed back can take the window down.
/// A copy, not the user's own file, which stays theirs.
#[tauri::command]
pub async fn file_dropped_hold(app: AppHandle, window: tauri::WebviewWindow, dropped: State<'_, Dropped>, path: String) -> Result<serde_json::Value, String> {
    let src = dropped.take(window.label(), &path, std::time::Instant::now())?;
    let incoming = app.path().app_cache_dir().map_err(|e| e.to_string())?.join(INCOMING);
    let copy = tauri::async_runtime::spawn_blocking(move || hold_copy(&src, &incoming)).await.map_err(|e| e.to_string())??;
    let size = std::fs::metadata(&copy).map_err(|e| format!("{}: {e}", copy.display()))?.len();
    Ok(serde_json::json!({ "path": copy.to_string_lossy(), "size": size }))
}

/// `src` copied into a folder of its own under `incoming` (`drop-N/0`, the
/// shape `outbox::adoptable` takes); the copy.
fn hold_copy(src: &Path, incoming: &Path) -> Result<PathBuf, String> {
    crate::private_files::dir(incoming).map_err(|e| format!("{}: {e}", incoming.display()))?;
    let dir = (1..100_000)
        .map(|n| incoming.join(format!("{DROP_PREFIX}{}-{n}", std::process::id())))
        .find(|d| crate::private_files::new_dir(d).is_ok())
        .ok_or_else(|| format!("{}: no free folder", incoming.display()))?;
    let dest = dir.join("0");
    let copied = crate::private_files::create_new(&dest)
        .and_then(|mut out| std::fs::File::open(src).and_then(|mut f| std::io::copy(&mut f, &mut out)));
    if let Err(e) = copied {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("{}: {e}", src.display()));
    }
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn a_full_disk_leaves_no_cut_file() {
        let dir = std::env::temp_dir().join(format!("full-disk-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // The file is made, and takes no byte: /dev/full.
        let made = |p: &Path| {
            std::fs::File::create_new(p)?;
            std::fs::OpenOptions::new().write(true).open("/dev/full")
        };
        assert!(write_fresh_with(&dir, "a.txt", b"bytes", made).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn another_running_instances_drops_stay() {
        assert!(held_elsewhere("drop-1-3"), "a process there is");
        assert!(!held_elsewhere(&format!("drop-{}-1", std::process::id())), "this pid's are an earlier run's");
        assert!(!held_elsewhere("drop-4194999-1") && !held_elsewhere("drop-x"));
    }

    /// A copy that fails (the chosen folder is not there, a full disk)
    /// keeps the staged file for the next Save.
    #[test]
    fn a_failed_move_keeps_the_staged_file() {
        let dir = std::env::temp_dir().join(format!("move-over-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("staged.bin");
        std::fs::write(&src, b"bytes").unwrap();
        assert!(move_over(&src, &dir.join("no-such-dir").join("x.bin")).is_err());
        assert_eq!(std::fs::read(&src).unwrap(), b"bytes");
        let dest = dir.join("chosen.bin");
        assert_eq!(move_over(&src, &dest).unwrap(), dest);
        assert!(!src.exists() && std::fs::read(&dest).unwrap() == b"bytes");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
