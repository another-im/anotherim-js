//! The Android app's native call surface, the part in Rust: the bridge
//! between Kotlin (`NativeCalls.kt`, `CallCoordinator.kt`) and the backend
//! that works while the page is asleep (docs/android-calls.md).
//!
//! Two directions:
//!
//! - **Backend → Kotlin.** `on_frame` sees every frame the backend emits, on
//!   the backend thread, and hands the ones about a call's life
//!   (`call_events::WANTED`) to `NativeCalls.onCallEvent(name, json)`.
//!   Kotlin posts them to its main thread and returns at once: the emit
//!   callback must not block or re-enter the backend (`lib.rs`), and a
//!   Kotlin handler that answered a call synchronously would do both.
//!
//! - **Kotlin → backend.** `request` sends the backend a frame of the shell's
//!   own (`app::shell_request`, `shell_frames.rs`) and waits for its reply:
//!   `calls accept`, `reject` and `hangup` for the notification's buttons,
//!   `conn network_changed` to wake a hibernated stream when a push rings.
//!   It blocks, so Kotlin calls it off the main thread.
//!
//! The Java VM and the `NativeCalls` class are kept from `attach`, which
//! MainActivity calls once it has loaded the library: a native thread's
//! `FindClass` sees only the system class loader and would not find an
//! app class, so the class is held as a global reference instead.
use std::sync::OnceLock;

use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use jni::sys::jstring;
use jni::{JNIEnv, JavaVM};

use crate::call_events::wanted_call_event;

static VM: OnceLock<JavaVM> = OnceLock::new();
static CLASS: OnceLock<GlobalRef> = OnceLock::new();

fn string(env: &mut JNIEnv, s: &JString) -> String {
    env.get_string(s).map(|s| s.into()).unwrap_or_default()
}

fn ret(env: &JNIEnv, s: String) -> jstring {
    env.new_string(s).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// Keep the VM and the class, so `on_frame` can call back into Kotlin.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_desktop_NativeCalls_attach(env: JNIEnv, class: JClass) {
    if let Ok(vm) = env.get_java_vm() {
        let _ = VM.set(vm);
    }
    if let Ok(global) = env.new_global_ref(&class) {
        let _ = CLASS.set(global);
    }
}

/// `module method {args}` to the backend, as the shell's own request; the
/// reply as JSON: `{"ok": <result>}` or `{"error": "<why>"}`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_desktop_NativeCalls_request(
    mut env: JNIEnv,
    _class: JClass,
    module: JString,
    method: JString,
    args: JString,
) -> jstring {
    let (module, method, args) = (string(&mut env, &module), string(&mut env, &method), string(&mut env, &args));
    let args = if args.trim().is_empty() { "{}".to_owned() } else { args };
    let out = match crate::app::shell_request(&module, &method, &args) {
        Ok(v) => serde_json::json!({ "ok": v }),
        Err(e) => serde_json::json!({ "error": e }),
    };
    ret(&env, out.to_string())
}

/// A frame on its way to the page: a call's life event goes to Kotlin too.
/// On the backend thread; returns without waiting on anything but the JNI
/// call itself, which Kotlin keeps to a post.
pub fn on_frame(frame: &str) {
    let Some((name, json)) = wanted_call_event(frame) else { return };
    let (Some(vm), Some(class)) = (VM.get(), CLASS.get()) else { return };
    let Ok(mut env) = vm.attach_current_thread() else { return };
    let (Ok(name), Ok(json)) = (env.new_string(name), env.new_string(json)) else { return };
    let cls = <&JClass>::from(class.as_obj());
    let name_obj: &JObject = &name;
    let json_obj: &JObject = &json;
    let result = env.call_static_method(
        cls,
        "onCallEvent",
        "(Ljava/lang/String;Ljava/lang/String;)V",
        &[JValue::Object(name_obj), JValue::Object(json_obj)],
    );
    if result.is_err() && env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
}
