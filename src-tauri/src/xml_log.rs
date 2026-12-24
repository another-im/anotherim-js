//! The XML log: with `ANOTHERIM_XML_LOG=<file>` in the environment, every
//! account's XML console is turned on and each of its elements appended to
//! the file as one JSON line, `{acc,dir,ts,bytes,xml}`, the `account
//! <XmlConsole>` event's arguments (redacted by libtacky as in the console
//! window). For testers who need the stanzas of a session as proof without
//! opening and saving a console by hand; nothing happens without the
//! variable. The frame reading is xml_log_logic.rs.
//!
//! An account's console goes on at the first backend event that names the
//! account; the backlog setting (`xml_console_backlog`, set at the first
//! frame of all and put back at a clean quit, `restore`) makes the session keep what came before that, which the
//! turning on answers and which is written first. Lines are in arrival
//! order; a backlog's and an early event's may cross, `ts` orders them.
//! While the log is on, closing a console window leaves its console on
//! (console_window.rs).
//!
//! The file holds whole stanzas, message bodies included where they are not
//! encrypted, so it is made readable by its owner only, its first line says
//! which build wrote it (`{"xml_log":1,...}`), the shell log notes that it is
//! on, and it stops at `ANOTHERIM_XML_LOG_MAX` bytes (512 MiB unless set; 0
//! for none) with a last line saying so.

use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::{Mutex, Once, OnceLock};

use crate::xml_log_logic::{BACKLOG, BACKLOG_KEY, ENV, ENV_MAX, backlog_before, Room, console_line, event_account, header_line, max_from, path_from, room, truncated_line};

/// The open file and how much of the cap it has used.
struct Log {
    file: File,
    written: u64,
    max: u64,
    truncated: bool,
}

/// The file, when the environment named one and it opened.
static FILE: OnceLock<Option<Mutex<Log>>> = OnceLock::new();
/// The accounts whose console has been asked on.
static ASKED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// The backlog setting, asked once.
static BACKLOG_SET: Once = Once::new();
/// The backlog setting as it was before this run set it, once it is set.
static BACKLOG_BEFORE: OnceLock<String> = OnceLock::new();

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn file() -> Option<&'static Mutex<Log>> {
    FILE.get_or_init(|| {
        let path = path_from(std::env::var(ENV).ok().as_deref())?.to_owned();
        let max = max_from(std::env::var(ENV_MAX).ok().as_deref());
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        match options.open(&path) {
            Ok(file) => {
                // The mode above is a new file's alone.
                #[cfg(unix)]
                let _ = file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600));
                let written = file.metadata().map(|m| m.len()).unwrap_or(0);
                let mut log = Log { file, written, max, truncated: false };
                put(&mut log, &header_line(env!("CARGO_PKG_VERSION"), now_ms(), max));
                eprintln!("{ENV}: every account's XML console goes to {path}");
                crate::lock_log::note(&format!("XML log on: {path} (cap {max} bytes)"));
                Some(Mutex::new(log))
            }
            Err(e) => {
                eprintln!("{ENV}: cannot open {path}: {e}");
                None
            }
        }
    })
    .as_ref()
}

/// One line and its newline in one write, under the cap; flushed by the OS
/// on its own, so a crash loses nothing written so far.
fn put(log: &mut Log, line: &str) {
    let line = &crate::log_mask::mask(line);
    let len = line.len() + 1;
    let line = match room(log.written, len, log.max, log.truncated) {
        Room::Write => line.to_owned(),
        Room::Truncate => {
            log.truncated = true;
            truncated_line(now_ms(), log.max)
        }
        Room::Full => return,
    };
    if log.file.write_all(format!("{line}\n").as_bytes()).is_ok() {
        log.written += line.len() as u64 + 1;
    }
}

/// Whether the XML log is on: console windows then leave consoles on.
pub(crate) fn active() -> bool {
    file().is_some()
}

fn write_line(line: &str) {
    if let Some(log) = file() {
        if let Ok(mut log) = log.lock() {
            put(&mut log, line);
        }
    }
}

/// Every backend frame, on the backend thread (app.rs `shell_takes`): a
/// console element written, an account's console turned on at its first
/// event. Asking the backend happens on a thread of its own, since the
/// backend thread delivers the answer.
pub(crate) fn on_frame(frame: &str) {
    if !active() {
        return;
    }
    if let Some(line) = console_line(frame) {
        write_line(line);
        return;
    }
    BACKLOG_SET.call_once(|| {
        std::thread::spawn(set_backlog);
    });
    let Some(acc) = event_account(frame) else { return };
    {
        let Ok(mut asked) = ASKED.lock() else { return };
        if !asked.get_or_insert_with(HashSet::new).insert(acc.to_owned()) {
            return;
        }
    }
    let acc = acc.to_owned();
    std::thread::spawn(move || turn_on(acc));
}

/// The backlog setting at [`BACKLOG`] for this run, what it was before kept
/// in [`BACKLOG_BEFORE`] for [`restore`]. Left alone when it cannot be read,
/// since it could not be put back.
fn set_backlog() {
    let args = serde_json::json!({ "key": BACKLOG_KEY }).to_string();
    let before = match crate::app::shell_request("setting", "get", &args) {
        Ok(v) => v.as_str().map(str::to_owned).unwrap_or_default(),
        Err(e) => {
            eprintln!("{ENV}: {BACKLOG_KEY} not read, left as it is: {e}");
            return;
        }
    };
    let args = serde_json::json!({ "key": BACKLOG_KEY, "value": BACKLOG }).to_string();
    match crate::app::shell_request("setting", "set", &args) {
        Ok(_) => {
            let _ = BACKLOG_BEFORE.set(before);
        }
        Err(e) => eprintln!("{ENV}: {BACKLOG_KEY} not set: {e}"),
    }
}

/// At a clean quit (app.rs, `RunEvent::Exit`, before the backend stops):
/// the backlog setting back to what it was before this run set it, so one
/// logged session does not leave every later one keeping a backlog. A
/// crash leaves it at [`BACKLOG`]; the next logged run reads that as its
/// own leftover and puts it back to unset (xml_log_logic.rs, `backlog_before`).
pub(crate) fn restore() {
    let Some(before) = BACKLOG_BEFORE.get() else { return };
    let args = serde_json::json!({ "key": BACKLOG_KEY, "value": backlog_before(before) }).to_string();
    if let Err(e) = crate::app::shell_request("setting", "set", &args) {
        eprintln!("{ENV}: {BACKLOG_KEY} not put back: {e}");
    }
}

/// `account xml_console -enabled 1` for the account, its backlog written
/// first. Asked again at its next event when the backend refused.
fn turn_on(acc: String) {
    let args = serde_json::json!({ "acc": acc, "enabled": 1 }).to_string();
    match crate::app::shell_request("account", "xml_console", &args) {
        Ok(answer) => {
            for el in answer.get("backlog").and_then(|b| b.as_array()).into_iter().flatten() {
                let mut el = el.clone();
                if let Some(o) = el.as_object_mut() {
                    o.insert("acc".to_owned(), serde_json::Value::from(acc.as_str()));
                    o.insert("backlog".to_owned(), serde_json::Value::from(1));
                }
                write_line(&el.to_string());
            }
        }
        Err(e) => {
            eprintln!("{ENV}: console of {acc} not turned on: {e}");
            if let Ok(mut asked) = ASKED.lock() {
                if let Some(set) = asked.as_mut() {
                    set.remove(&acc);
                }
            }
        }
    }
}
