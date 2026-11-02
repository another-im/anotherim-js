//! `embed/tacky.h`'s four functions in Rust, for the tests (feature
//! `fake-tacky`): the binding in lib.rs and the glue over it run against
//! this rather than libtacky.a.
//!
//! It keeps the header's contract where a test could see the difference:
//! the emit callback fires on a thread of its own (the "backend thread"),
//! may fire before `tacky_create` returns, gets bytes valid only for the
//! call, and never fires again once `tacky_destroy` has returned.
//!
//! An instance named by `--fake-id ID` echoes: each frame sent comes back
//! emitted, as it was. One with no `--fake-id` is the app's (the glue's
//! tests start the app, which names none), logged under the empty ID, and
//! answers as a backend does ([`answer`]). Three arguments steer it:
//!
//! - `--fake-id ID` names the instance in the log ([`log`]), which records
//!   its arguments, each frame sent and how it was destroyed;
//! - `--fake-fail 1` makes `tacky_create` return NULL;
//! - `--fake-hello TEXT` emits TEXT before `tacky_create` returns.
//!
//! A frame `!bytes` is answered with three bytes that are not UTF-8 rather
//! than echoed.

use std::collections::HashMap;
use std::ffi::{CStr, c_char, c_uint, c_void};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;

use crate::{CTacky, EmitFn};

/// What happened to one instance, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Created(Vec<String>),
    Sent(String),
    Destroyed,
    DestroyedWaiting(u32),
}

fn registry() -> &'static Mutex<HashMap<String, Vec<Event>>> {
    static LOG: OnceLock<Mutex<HashMap<String, Vec<Event>>>> = OnceLock::new();
    LOG.get_or_init(Default::default)
}

fn record(id: &str, event: Event) {
    registry().lock().unwrap().entry(id.to_owned()).or_default().push(event);
}

/// The events of the instance created with `--fake-id ID`, in order.
pub fn log(id: &str) -> Vec<Event> {
    registry().lock().unwrap().get(id).cloned().unwrap_or_default()
}

struct Fake {
    id: String,
    tx: Sender<Vec<u8>>,
    thread: Option<JoinHandle<()>>,
}

/// The user data pointer crosses to the backend thread as an integer: the
/// binding guarantees it stays live until destroy has joined that thread.
#[derive(Clone, Copy)]
struct Ud(usize);

fn emit_bytes(emit: EmitFn, ud: Ud, bytes: &[u8]) {
    // A copy whose buffer is gone after the call, as the header says.
    let copy = bytes.to_vec();
    unsafe { emit(ud.0 as *mut c_void, copy.as_ptr().cast(), copy.len()) };
}

/// # Safety
/// `args` is NULL-terminated, each a C string; `ud` lives until destroy.
pub(crate) unsafe extern "C" fn tacky_create(args: *const *const c_char, emit: EmitFn, ud: *mut c_void) -> *mut CTacky {
    let mut argv = Vec::new();
    let mut p = args;
    // SAFETY: NULL-terminated array of C strings, per the header.
    unsafe {
        while !(*p).is_null() {
            argv.push(CStr::from_ptr(*p).to_string_lossy().into_owned());
            p = p.add(1);
        }
    }
    let opt = |name: &str| argv.iter().position(|a| a == name).and_then(|i| argv.get(i + 1)).cloned();
    if opt("--fake-fail").is_some() {
        return std::ptr::null_mut();
    }
    let id = opt("--fake-id").unwrap_or_default();
    record(&id, Event::Created(argv.clone()));
    let ud = Ud(ud as usize);
    if let Some(hello) = opt("--fake-hello") {
        emit_bytes(emit, ud, hello.as_bytes());
    }
    let echo = opt("--fake-id").is_some();
    let (tx, rx) = channel::<Vec<u8>>();
    let thread = std::thread::spawn(move || {
        for frame in rx {
            if frame == b"!bytes" {
                emit_bytes(emit, ud, b"\xff\xfe\xfd");
            } else if echo {
                emit_bytes(emit, ud, &frame);
            } else {
                for out in answer(&frame) {
                    emit_bytes(emit, ud, out.as_bytes());
                }
            }
        }
    });
    Box::into_raw(Box::new(Fake { id, tx, thread: Some(thread) })).cast()
}

/// # Safety
/// `t` came from `tacky_create`; `json` has `len` readable bytes.
pub(crate) unsafe extern "C" fn tacky_send(t: *mut CTacky, json: *const c_char, len: usize) {
    // SAFETY: as documented.
    let (fake, bytes) = unsafe { (&*(t as *const Fake), std::slice::from_raw_parts(json.cast::<u8>(), len)) };
    record(&fake.id, Event::Sent(String::from_utf8_lossy(bytes).into_owned()));
    let _ = fake.tx.send(bytes.to_vec());
}

fn stop(t: *mut CTacky) -> String {
    // SAFETY: `t` came from `tacky_create` and is destroyed once.
    let mut fake = unsafe { Box::from_raw(t as *mut Fake) };
    let (tx, _) = channel();
    drop(std::mem::replace(&mut fake.tx, tx));
    if let Some(thread) = fake.thread.take() {
        let _ = thread.join();
    }
    fake.id.clone()
}

/// # Safety
/// `t` came from `tacky_create` and is not used afterwards.
pub(crate) unsafe extern "C" fn tacky_destroy(t: *mut CTacky) {
    let id = stop(t);
    record(&id, Event::Destroyed);
}

/// # Safety
/// `t` came from `tacky_create` and is not used afterwards.
pub(crate) unsafe extern "C" fn tacky_destroy_wait(t: *mut CTacky, max_ms: c_uint) {
    let id = stop(t);
    record(&id, Event::DestroyedWaiting(max_ms));
}

/// What the app's instance emits for a frame, as a backend would:
///
/// - `["fake","emit",{"frames":[...]},TOKEN?]`: each string in `frames`
///   emitted as it is (an event the test wants the app to see), then the
///   reply when there is a token;
/// - `["fake","quiet",{},TOKEN]`: nothing, ever (a request left
///   unanswered);
/// - any request whose arguments hold `"fail"`: `["error",TOKEN,FAIL]`;
/// - `account xml_console`: `{"enabled":ENABLED,"backlog":["<presence/>"]}`;
/// - any other request: `{"module":M,"method":N,"args":ARGS}`;
/// - a frame that is not a request (no JSON array, or no token): nothing.
pub fn answer(frame: &[u8]) -> Vec<String> {
    use serde_json::{Value, json};
    let Ok(Value::Array(parts)) = serde_json::from_slice::<Value>(frame) else { return Vec::new() };
    let module = parts.first().and_then(Value::as_str).unwrap_or_default();
    let method = parts.get(1).and_then(Value::as_str).unwrap_or_default();
    let args = parts.get(2).cloned().unwrap_or(Value::Null);
    let token = parts.get(3).cloned();
    let mut out = Vec::new();
    if (module, method) == ("fake", "emit") {
        for f in args.get("frames").and_then(Value::as_array).into_iter().flatten() {
            out.extend(f.as_str().map(str::to_owned));
        }
    }
    if (module, method) == ("fake", "quiet") {
        return out;
    }
    let Some(token) = token else { return out };
    if let Some(why) = args.get("fail") {
        out.push(json!(["error", token, why]).to_string());
        return out;
    }
    let data = match (module, method) {
        ("account", "xml_console") => json!({ "enabled": args.get("enabled").cloned().unwrap_or(Value::Null), "backlog": ["<presence/>"] }),
        _ => json!({ "module": module, "method": method, "args": args }),
    };
    out.push(json!(["result", token, data]).to_string());
    out
}
