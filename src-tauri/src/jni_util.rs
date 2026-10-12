//! The two string conversions every JNI entry of the Android shell makes.

use jni::JNIEnv;
use jni::objects::JString;
use jni::sys::jstring;

/// A Java string argument as Rust's; empty when it cannot be read.
pub fn string(env: &mut JNIEnv, s: &JString) -> String {
    env.get_string(s).map(|s| s.into()).unwrap_or_default()
}

/// A Rust string as the Java string a native method returns; null when it
/// cannot be made.
pub fn ret(env: &JNIEnv, s: String) -> jstring {
    env.new_string(s).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}
