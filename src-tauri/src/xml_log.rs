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
//! frame of all) makes the session keep what came before that, which the
//! turning on answers and which is written first. Lines are in arrival
//! order; a backlog's and an early event's may cross, `ts` orders them.
//! While the log is on, closing a console window leaves its console on
//! (console_window.rs).

use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::{Mutex, Once, OnceLock};

use crate::xml_log_logic::{BACKLOG, ENV, console_line, event_account, path_from};

/// The file, when the environment named one and it opened.
static FILE: OnceLock<Option<Mutex<File>>> = OnceLock::new();
/// The accounts whose console has been asked on.
static ASKED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
/// The backlog setting, asked once.
static BACKLOG_SET: Once = Once::new();

fn file() -> Option<&'static Mutex<File>> {
    FILE.get_or_init(|| {
        let path = path_from(std::env::var(ENV).ok().as_deref())?.to_owned();
        match OpenOptions::new().create(true).append(true).open(&path) {
            Ok(f) => Some(Mutex::new(f)),
            Err(e) => {
                eprintln!("{ENV}: cannot open {path}: {e}");
                None
            }
        }
    })
    .as_ref()
}

/// Whether the XML log is on: console windows then leave consoles on.
pub(crate) fn active() -> bool {
    file().is_some()
}

fn write_line(line: &str) {
    if let Some(f) = file() {
        if let Ok(mut f) = f.lock() {
            // A line and its newline in one write, flushed by the OS on its
            // own: a crash loses nothing written so far.
            let _ = f.write_all(format!("{line}\n").as_bytes());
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
        std::thread::spawn(|| {
            let args = serde_json::json!({ "key": "xml_console_backlog", "value": BACKLOG }).to_string();
            if let Err(e) = crate::app::shell_request("setting", "set", &args) {
                eprintln!("{ENV}: xml_console_backlog not set: {e}");
            }
        });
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
