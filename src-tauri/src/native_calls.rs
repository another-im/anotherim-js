//! The Android app's native call surface, the part in Rust: the bridge
//! between Kotlin (`NativeCalls.kt`, `CallCoordinator.kt`) and the backend
//! that works while the page is asleep (docs/android-calls.md).
//!
//! Two directions:
//!
//! - **Backend → Kotlin.** `on_frame` sees every frame the backend emits, on
//!   the backend thread, and hands the ones about a call's life
//!   (`call_events::WANTED`) to `NativeCalls.onCallEvent(name, json)`, and
//!   a `notify <Sealed>` the same way under the name `notify.Sealed`
//!   (`call_events::sealed_event`): the call tier's word of a message
//!   while the page is paused; and a chat read elsewhere, `notify
//!   <SealedRead>` and `message <OwnRead>` (`call_events::read_event`), for
//!   the shell to withdraw that chat's notice; the full session's `notify
//!   <Notify>` as `notify.Notify` (`call_events::notify_event`), which the
//!   shell tells itself while the activity is out of sight (LiveNotices.kt);
//!   someone turned away, `message <Blocked>` (`call_events::blocked_event`),
//!   whose push may be ringing here; a group call or voice channel as it
//!   stands, `groupcall <State>` (`call_events::group_event`), for the
//!   service that keeps its microphone in the background;
//!   and the store's own
//!   `storage <Unlocked>`, `<Locked>` and `<MigrationComplete>`
//!   (`call_events::storage_event`), on which the window kept over the
//!   keyguard for a call asks the status again.
//!   Kotlin posts them to its main thread (a `notify.Notify` to a worker
//!   thread of its own, which may ask the backend for the chat list) and
//!   returns at once: the emit
//!   callback must not block or re-enter the backend (`lib.rs`), and a
//!   Kotlin handler that answered a call synchronously would do both.
//!
//! - **Kotlin → backend.** `request` sends the backend a frame of the shell's
//!   own (`app::shell_request`, `shell_frames.rs`) and waits for its reply:
//!   `calls accept`, `reject` and `hangup` and `groupcall leave` for the
//!   notifications' buttons,
//!   `conn network_changed` to wake a hibernated stream when a push rings,
//!   and `conn set_online` / `network_changed` from `NetworkWatch.kt` as
//!   the app's network comes, goes or is blocked in the background.
//!   It blocks, so Kotlin calls it off the main thread.
//!
//! # What is kept, and what must not be
//!
//! `attach` runs once, on a Java thread, when MainActivity has loaded the
//! library, and resolves everything the backend thread will need: the Java
//! VM, a **global reference to the `NativeCalls` class**, and the **method id**
//! of `onCallEvent`. A method id is valid on every thread for the life of the
//! class; a global reference likewise. Nothing else crosses threads: a
//! `JNIEnv` is per thread and is never stored, and `on_frame` attaches the
//! backend thread itself and uses that thread's env. `FindClass` is never
//! called from a native thread, whose class loader would not find an app
//! class.
//!
//! `attach` and `request` are **instance** methods of the Kotlin `object`
//! (`external fun`, no `@JvmStatic`), so JNI's second argument to each is
//! the singleton `NativeCalls.INSTANCE`, not its class. The class is taken
//! from it with `GetObjectClass`. Taking that argument for a `jclass` was
//! this module's first bug: the instance was handed to `GetStaticMethodID`
//! as a class, and ART, verifying what it took for a class, read into the
//! object's fields and died (SIGSEGV in `ClassLinker::VerifyClass` on the
//! backend thread, the first time a call started). `onCallEvent` is
//! `@JvmStatic`, so it is a true static method of the class, which is what
//! the cached id names; NativeCallsTest pins both halves of that contract.
use std::sync::OnceLock;

use jni::objects::{GlobalRef, JClass, JObject, JStaticMethodID, JString, JValue};
use jni::signature::{Primitive, ReturnType};
use jni::sys::jstring;
use jni::{JNIEnv, JavaVM};

use crate::call_events::{
    blocked_event, group_event, missed_event, notify_event, read_event, sealed_event, storage_event, up_event, wanted_call_event, BLOCKED, CONN_UP, GROUP,
    MISSED, NOTIFY, SEALED,
};
use crate::jni_util::{ret, string};

/// The Kotlin side's static method and its JNI descriptor: `fun onCallEvent(name: String, json: String)`.
pub const ON_CALL_EVENT: &str = "onCallEvent";
pub const ON_CALL_EVENT_SIG: &str = "(Ljava/lang/String;Ljava/lang/String;)V";

/// What `attach` resolves on the Java thread for the backend thread to use.
struct Bridge {
    vm: JavaVM,
    /// `im.another.messenger.NativeCalls`, held for the life of the process.
    class: GlobalRef,
    on_call_event: JStaticMethodID,
}

static BRIDGE: OnceLock<Bridge> = OnceLock::new();

/// Resolve the VM, the class and `onCallEvent` once, from the object's own
/// thread. `this` is the Kotlin singleton; its class is what is kept.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_NativeCalls_attach(mut env: JNIEnv, this: JObject) {
    if BRIDGE.get().is_some() {
        return;
    }
    let Ok(vm) = env.get_java_vm() else { return };
    let Ok(class) = env.get_object_class(&this) else { return };
    let method = match env.get_static_method_id(&class, ON_CALL_EVENT, ON_CALL_EVENT_SIG) {
        Ok(m) => m,
        Err(_) => {
            // NoSuchMethodError is pending: cleared, so the Kotlin caller
            // goes on; a call's events then simply do not reach Kotlin.
            let _ = env.exception_clear();
            return;
        }
    };
    let Ok(class) = env.new_global_ref(&class) else { return };
    let _ = BRIDGE.set(Bridge { vm, class, on_call_event: method });
}

/// `module method {args}` to the backend, as the shell's own request; the
/// reply as JSON: `{"ok": <result>}` or `{"error": "<why>"}`. `this` is the
/// Kotlin singleton (an instance method), unused.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_NativeCalls_request(
    mut env: JNIEnv,
    _this: JObject,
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
/// On the backend thread, which is attached here for the call and detached
/// after it; nothing is waited for but the JNI call itself, which Kotlin
/// keeps to a post. Before `attach` has run there is no Kotlin to tell.
pub fn on_frame(frame: &str) {
    let Some((name, json)) = wanted_call_event(frame)
        .or_else(|| sealed_event(frame).map(|o| (SEALED, o)))
        .or_else(|| missed_event(frame).map(|o| (MISSED, o)))
        .or_else(|| notify_event(frame).map(|o| (NOTIFY, o)))
        .or_else(|| read_event(frame))
        .or_else(|| blocked_event(frame).map(|o| (BLOCKED, o)))
        .or_else(|| storage_event(frame))
        .or_else(|| group_event(frame).map(|o| (GROUP, o)))
        .or_else(|| up_event(frame).map(|o| (CONN_UP, o)))
    else {
        return;
    };
    let Some(bridge) = BRIDGE.get() else { return };
    let Ok(mut env) = bridge.vm.attach_current_thread() else { return };
    let (Ok(name), Ok(json)) = (env.new_string(name), env.new_string(json)) else { return };
    let class = <&JClass>::from(bridge.class.as_obj());
    let name_obj: &JObject = &name;
    let json_obj: &JObject = &json;
    let args = [JValue::Object(name_obj).as_jni(), JValue::Object(json_obj).as_jni()];
    // SAFETY: the method id was resolved on this class with this descriptor
    // (two Strings, void), and both arguments are live local references of
    // this thread's env.
    let result = unsafe { env.call_static_method_unchecked(class, bridge.on_call_event, ReturnType::Primitive(Primitive::Void), &args) };
    if result.is_err() && env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
}
