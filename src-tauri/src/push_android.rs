//! The Android app's push, the part in Rust: what `unifiedpush.rs` does for
//! the desktop once the bytes are in hand, reached from Kotlin over JNI
//! (`PushCrypto.kt`) because on Android the connector is Kotlin's.
//!
//! The UnifiedPush Android connector holds the registration and the RFC 8291
//! keys itself (it registers with a VAPID key, hands the page its P-256 key
//! set for the XEP-0357 node, and delivers each push decrypted), so of the
//! two layers the desktop takes off only mod_apush's sealed summary is left
//! here: the X25519 key it is sealed to, and the tag → account map that says
//! whose push it is. Both live in the same `unifiedpush.json` shape as the
//! desktop's (`push_crypto::Keys`), at a path Kotlin names, because the
//! process a push wakes has no Tauri app to ask for a directory.
//!
//! Every entry takes that path and works on the file, so it is right whether
//! the app is up or the distributor started the process for one push.
//!
//! The gms build's FCM pushes come here too, sealed to the same key: the
//! data message carries the envelope as it is (no RFC 8291 layer), and
//! Kotlin hands it over in the Web Push body's shape (PushRoute.fcmBody).
use std::path::{Path, PathBuf};

use jni::objects::{JByteArray, JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;

use crate::push_crypto::{notice, open_envelope, summary_of, Keys, PushBody};
use crate::push_notice::account_for;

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

/// `apushEncryptionPublicKey` for the registration: the X25519 public key,
/// standard base64; made on first use and kept.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_envelopeKey(mut env: JNIEnv, _this: JObject, path: JString) -> jstring {
    let path = PathBuf::from(string(&mut env, &path));
    let keys = load(&path);
    save(&path, &keys);
    let key = keys.public().map(|p| p.envelope_key).unwrap_or_default();
    ret(&env, key)
}

/// Which account a tag is (`unifiedpush_map`); an empty `acc` forgets the tag.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_map(mut env: JNIEnv, _this: JObject, path: JString, tag: JString, acc: JString) {
    let path = PathBuf::from(string(&mut env, &path));
    let (tag, acc) = (string(&mut env, &tag), string(&mut env, &acc));
    let mut keys = load(&path);
    if acc.is_empty() {
        keys.tags.remove(&tag);
    } else {
        keys.tags.insert(tag, acc);
    }
    save(&path, &keys);
}

/// A push the connector decrypted (apushd's JSON body), or an FCM data
/// message put in that shape (PushRoute.fcmBody): the notice it becomes,
/// as JSON `{"acc","jid","kind","title","body","count"}`, or `{"error"}`:
/// `body` is push_notice.rs's "3 new messages", never a message's text.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_open(mut env: JNIEnv, _this: JObject, path: JString, content: JByteArray) -> jstring {
    let path = PathBuf::from(string(&mut env, &path));
    let bytes = env.convert_byte_array(&content).unwrap_or_default();
    let out = match serde_json::from_slice::<PushBody>(&bytes) {
        Err(e) => serde_json::json!({ "error": format!("not an apushd body: {e}") }),
        Ok(body) => {
            let keys = load(&path);
            let summary = body
                .enc
                .as_deref()
                .and_then(|e| keys.x25519().ok().and_then(|s| open_envelope(e, &s).ok()))
                .map(|json| summary_of(&json));
            // The tag names the account over UnifiedPush; an FCM push has no
            // tag (one token for every account), and the sealed summary's
            // `account` says it instead, lower-cased as the server keeps it:
            // the account it is of the page's (`map`, as typed) is the one
            // Kotlin keys, mutes and connects by (push_notice.rs account_for).
            let acc = keys
                .tags
                .get(&body.t)
                .cloned()
                .or_else(|| {
                    summary
                        .as_ref()
                        .map(|s| s.account.as_str())
                        .filter(|a| !a.is_empty())
                        .map(|a| account_for(a, keys.tags.values().map(String::as_str)))
                })
                .unwrap_or_default();
            // Who and how many, never what was said (push_notice.rs). A call
            // goes to Kotlin as `voip`, the word PushNotices.kt rings for.
            let (title, text) = notice(&body.kind, &acc, summary.as_ref());
            let call = body.kind == "call" || summary.as_ref().is_some_and(|s| s.call);
            let count = summary.as_ref().map(|s| s.count).unwrap_or(1);
            let jid = summary.map(|s| s.sender).unwrap_or_default();
            let kind = if call { "voip" } else { "alert" };
            serde_json::json!({ "acc": acc, "jid": jid, "kind": kind, "title": title, "body": text, "count": count })
        }
    };
    ret(&env, out.to_string())
}
