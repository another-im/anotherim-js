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
//! the app is up or the distributor started the process for one push; one at
//! a time (`KEYS`), and the file is written only when it changes, whole
//! (config_file.rs). Keys are made only when there is no file: one that is
//! there and does not read is left alone and no envelope key is given out
//! (the page then registers nothing), since new keys would silently end
//! every push registered with the old ones (unifiedpush.rs `load_keys`).
//!
//! Google push's (FCM) come here too, sealed to the same key: the
//! data message carries the envelope as it is (no RFC 8291 layer), and
//! Kotlin hands it over in the Web Push body's shape (PushRoute.fcmBody).
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use jni::objects::{JByteArray, JObject, JString};
use jni::sys::{jboolean, jstring};
use jni::JNIEnv;

use crate::jni_util::{ret, string};
use crate::push_crypto::{notice, open_envelope, summary_of, Keys, PushBody};
use crate::push_notice::push_account;

/// Held across every read-change-write of the key file.
static KEYS: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    KEYS.lock().unwrap_or_else(|e| e.into_inner())
}

/// The keys; `None` when there is no file, an error when it does not read.
fn load(path: &Path) -> Result<Option<Keys>, String> {
    crate::unifiedpush::load_keys(path, |k| !k.x25519_secret.is_empty())
}

fn save(path: &Path, keys: &Keys) -> Result<(), String> {
    let text = serde_json::to_vec_pretty(keys).map_err(|e| e.to_string())?;
    crate::config_file::save(path, &text, true).map_err(|e| format!("{}: {e}", path.display()))
}

/// The keys, made and saved when there is no file yet.
fn load_or_make(path: &Path) -> Result<Keys, String> {
    match load(path)? {
        Some(keys) => Ok(keys),
        None => {
            let keys = Keys::fresh();
            save(path, &keys)?;
            Ok(keys)
        }
    }
}

/// `apushEncryptionPublicKey` for the registration: the X25519 public key,
/// standard base64; made on first use and kept. "" when the key file is
/// there and does not read, or cannot be written.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_envelopeKey(mut env: JNIEnv, _this: JObject, path: JString) -> jstring {
    let path = PathBuf::from(string(&mut env, &path));
    let key = {
        let _held = lock();
        load_or_make(&path).ok().and_then(|k| k.public().ok()).map(|p| p.envelope_key).unwrap_or_default()
    };
    ret(&env, key)
}

/// Which account a tag is (`unifiedpush_map`); an empty `acc` forgets the tag,
/// and answers whether it was the last.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_map(mut env: JNIEnv, _this: JObject, path: JString, tag: JString, acc: JString) -> jboolean {
    let path = PathBuf::from(string(&mut env, &path));
    let (tag, acc) = (string(&mut env, &tag), string(&mut env, &acc));
    let _held = lock();
    let Ok(mut keys) = load_or_make(&path) else { return 0 };
    if acc.is_empty() {
        if keys.tags.remove(&tag).is_none() {
            return 0;
        }
        let _ = save(&path, &keys);
        return keys.tags.is_empty().into();
    }
    if keys.tags.get(&tag) != Some(&acc) {
        keys.tags.insert(tag, acc);
        let _ = save(&path, &keys);
    }
    0
}

/// `acc` was removed here: its tags go, whatever the page still knew of them.
/// "" is every account's, and the keys with them (Start over): what was
/// sealed to those opens no more, and new ones are made at the next
/// registration. Whether that left no account at all, where there was one.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_forget(mut env: JNIEnv, _this: JObject, path: JString, acc: JString) -> jboolean {
    let path = PathBuf::from(string(&mut env, &path));
    let acc = string(&mut env, &acc);
    let _held = lock();
    if acc.is_empty() {
        return std::fs::remove_file(&path).is_ok().into();
    }
    let Ok(Some(mut keys)) = load(&path) else { return 0 };
    if !keys.forget(&acc) {
        return 0;
    }
    let _ = save(&path, &keys);
    keys.tags.is_empty().into()
}

/// A push the connector decrypted (apushd's JSON body), or an FCM data
/// message put in that shape (PushRoute.fcmBody; `fcm` true, said by Kotlin,
/// never by the body): the notice it becomes,
/// as JSON `{"acc","jid","chat","kind","title","body","count","mention","silent","ids","reason","status","t","any"}`
/// (`kind` `voip` for a call, `read` for a chat read elsewhere, `callend` for
/// a call over elsewhere, whose sid is `ids`' first and `reason` why,
/// `subscribe` for a contact request, `status` the line it carried, `sealed`
/// for the wake for encrypted rooms on mentions only, `any` its flag, and `acc` "" for a wake that did not open, else `alert`), or
/// `{"error"}`: `body` is push_notice.rs's "3 new messages" (or "Mentioned
/// you"), never a message's text; `mention` the summary's flag, which
/// PushMutes.kt lets ring in a room muted but for mentions; `silent` the
/// summary's own, a message sent quietly, posted on the quiet channel.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_PushCrypto_open(mut env: JNIEnv, _this: JObject, path: JString, content: JByteArray, fcm: jboolean) -> jstring {
    let path = PathBuf::from(string(&mut env, &path));
    let bytes = env.convert_byte_array(&content).unwrap_or_default();
    let out = match serde_json::from_slice::<PushBody>(&bytes) {
        Err(e) => serde_json::json!({ "error": format!("not an apushd body: {e}") }),
        Ok(body) => {
            // Without readable keys the push still says who it is for where
            // it can, as one whose envelope does not open.
            let (keys, readable) = {
                let _held = lock();
                match load(&path) {
                    Ok(keys) => (keys.unwrap_or_default(), true),
                    Err(_) => (Keys::default(), false),
                }
            };
            let summary = body
                .enc
                .as_deref()
                .and_then(|e| keys.x25519().ok().and_then(|s| open_envelope(e, &s).ok()))
                .map(|json| summary_of(&json));
            // For an account that is not here any more (push_notice.rs nobodys):
            // nothing, whatever its server goes on sending.
            if readable
                && crate::push_notice::nobodys(
                    &body.t,
                    keys.tags.get(&body.t).map(String::as_str),
                    summary.as_ref().map(|s| s.account.as_str()),
                    fcm != 0,
                    keys.tags.values().map(String::as_str),
                )
            {
                return ret(&env, serde_json::json!({ "error": "for no account here" }).to_string());
            }
            if crate::push_notice::unopened_wake(&body.kind, body.enc.as_deref(), summary.as_ref()) {
                return ret(&env, serde_json::json!({ "acc": "", "kind": crate::push_notice::PushKind::Sealed.android_word() }).to_string());
            }
            // The tag names the account over UnifiedPush; an FCM push has no
            // tag (one token for every account), and the sealed summary's
            // `account` says it instead, lower-cased as the server keeps it:
            // the account it is of the page's (`map`, as typed) is the one
            // Kotlin keys, mutes and connects by (push_notice.rs account_for).
            // Every server of the user's has the one envelope key and
            // endpoint, so a summary naming another account than the tag's
            // is a forgery, dropped; over UnifiedPush a summary is never
            // what says whose push it is (push_notice.rs push_account).
            let Some((acc, believed)) = push_account(
                &body.t,
                keys.tags.get(&body.t).map(String::as_str),
                summary.as_ref().map(|s| s.account.as_str()),
                fcm != 0,
                keys.tags.values().map(String::as_str),
            ) else {
                return ret(&env, serde_json::json!({ "error": "the summary names another account than the push's tag" }).to_string());
            };
            let summary = summary.filter(|_| believed);
            // A wake starts a run, so it is taken for an account of ours alone.
            if summary.as_ref().is_some_and(|s| s.sealed) && !crate::push_notice::is_ours(&acc, keys.tags.values().map(String::as_str)) {
                return ret(&env, serde_json::json!({ "error": "a sealed wake for no account here" }).to_string());
            }
            // Who and how many, never what was said (push_notice.rs). A call
            // goes to Kotlin as `voip`, the word PushNotices.kt rings for.
            let (title, text) = notice(&body.kind, &acc, summary.as_ref());
            let call = body.kind == "call" || summary.as_ref().is_some_and(|s| s.call);
            let count = summary.as_ref().map(|s| s.count).unwrap_or(1);
            let mention = summary.as_ref().is_some_and(|s| s.mention);
            // Sent quietly (mod_apush's `silent`): the "Quiet messages"
            // channel (ShellNotifications.kt). Never a call's.
            let silent = !call && summary.as_ref().is_some_and(|s| s.silent);
            // The message's ids (PushNotices.Push.ids): a notice the live
            // session posted for the same message is not posted again.
            let ids: Vec<String> = summary.as_ref().map(|s| [s.id.clone(), s.archive_id.clone()].into_iter().filter(|i| !i.is_empty()).collect()).unwrap_or_default();
            // `kind` below (push_notice.rs push_kind): `voip` rings; `read`
            // (read on another device) has Kotlin withdraw the chat's notice
            // (ShellNotifications.readElsewhere); `callend` (a call over
            // elsewhere) stops its ring (CallCoordinator.pushEnded) by the
            // sid in `ids`.
            let reason = summary.as_ref().map(|s| s.reason.clone()).unwrap_or_default();
            // A contact request (mod_apush's `kind: "subscribe"`): its own
            // word, so PushNotices.kt says "Wants to be your contact" in the
            // app's language with the line it carried (`status`), and no
            // connect run waits for a message.
            let status = summary.as_ref().filter(|s| s.subscribe).map(|s| s.status.clone()).unwrap_or_default();
            let kind = crate::push_notice::push_kind(&body.kind, summary.as_ref()).android_word();
            // The chat the notice opens (push_notice.rs notice_chat): a room's own `room?join`.
            let chat = crate::push_notice::notice_chat(summary.as_ref());
            // The server's time of the summary (mod_apush's `t`, unix ms, 0
            // for none): a read push older than the chat's newest message
            // push withdraws nothing (PushNotices.readWithdraws).
            let t = summary.as_ref().map(|s| s.t).unwrap_or(0);
            let any = summary.as_ref().is_some_and(|s| s.any);
            let jid = summary.map(|s| s.sender).unwrap_or_default();
            serde_json::json!({ "acc": acc, "jid": jid, "chat": chat, "kind": kind, "title": title, "body": text, "count": count, "mention": mention, "silent": silent, "ids": ids, "reason": reason, "status": status, "t": t, "any": any })
        }
    };
    ret(&env, out.to_string())
}
