//! The Android app's push, the part in Rust: what `unifiedpush.rs` does for
//! the desktop once the bytes are in hand, reached from Kotlin over JNI
//! (`PushCrypto.kt`) because on Android the connector is Kotlin's.
//!
//! The UnifiedPush Android connector holds the registration and the RFC 8291
//! keys itself (it registers with a VAPID key, hands the page its P-256 key
//! set for the XEP-0357 node, and delivers each push decrypted), so of the
//! two layers the desktop takes off only mod_fpush's sealed summary is left
//! here: the X25519 key it is sealed to, and the tag → account map that says
//! whose push it is. Both live in the same `unifiedpush.json` shape as the
//! desktop's (`push_crypto::Keys`), at a path Kotlin names, because the
//! process a push wakes has no Tauri app to ask for a directory.
//!
//! Every entry takes that path and works on the file, so it is right whether
//! the app is up or the distributor started the process for one push.
use std::path::{Path, PathBuf};

use jni::objects::{JByteArray, JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;

use crate::push_crypto::{notice, open_envelope, summary_fields, Keys, PushBody};

fn load(path: &Path) -> Keys {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Keys>(&b).ok())
        .filter(|k| !k.x25519_secret.is_empty())
        .unwrap_or_else(Keys::fresh)
}

fn save(path: &Path, keys: &Keys) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_vec_pretty(keys) {
        let _ = crate::unifiedpush::write_private(path, &text);
    }
}

fn string(env: &mut JNIEnv, s: &JString) -> String {
    env.get_string(s).map(|s| s.into()).unwrap_or_default()
}

fn ret(env: &JNIEnv, s: String) -> jstring {
    env.new_string(s).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

/// `fpushEncryptionPublicKey` for the registration: the X25519 public key,
/// standard base64; made on first use and kept.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_desktop_PushCrypto_envelopeKey(mut env: JNIEnv, _this: JObject, path: JString) -> jstring {
    let path = PathBuf::from(string(&mut env, &path));
    let keys = load(&path);
    save(&path, &keys);
    let key = keys.public().map(|p| p.envelope_key).unwrap_or_default();
    ret(&env, key)
}

/// Which account a tag is (`unifiedpush_map`).
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_desktop_PushCrypto_map(mut env: JNIEnv, _this: JObject, path: JString, tag: JString, acc: JString) {
    let path = PathBuf::from(string(&mut env, &path));
    let (tag, acc) = (string(&mut env, &tag), string(&mut env, &acc));
    let mut keys = load(&path);
    keys.tags.insert(tag, acc);
    save(&path, &keys);
}

/// A push the connector decrypted (fpush-webpush's JSON body): the notice it
/// becomes, as JSON `{"acc","jid","kind","title","body"}`, or `{"error"}`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_desktop_PushCrypto_open(mut env: JNIEnv, _this: JObject, path: JString, content: JByteArray) -> jstring {
    let path = PathBuf::from(string(&mut env, &path));
    let bytes = env.convert_byte_array(&content).unwrap_or_default();
    let out = match serde_json::from_slice::<PushBody>(&bytes) {
        Err(e) => serde_json::json!({ "error": format!("not an fpush body: {e}") }),
        Ok(body) => {
            let keys = load(&path);
            let acc = keys.tags.get(&body.t).cloned().unwrap_or_default();
            let summary = body
                .enc
                .as_deref()
                .and_then(|e| keys.x25519().ok().and_then(|s| open_envelope(e, &s).ok()))
                .map(|xml| summary_fields(&xml));
            let (title, text) = notice(&body, &acc, summary.clone());
            let jid = summary.map(|(s, _)| s).unwrap_or_default();
            serde_json::json!({ "acc": acc, "jid": jid, "kind": body.kind, "title": title, "body": text })
        }
    };
    ret(&env, out.to_string())
}
