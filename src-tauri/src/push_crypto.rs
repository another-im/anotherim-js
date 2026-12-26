//! The part of the UnifiedPush connector that is only bytes: the keys, the
//! RFC 8291 layer, mod_apush's envelope (and, from push_notice.rs, the
//! notice's words). No Tauri in
//! here, so its tests run without the app (and without libtacky.a).

// A push is opened and worded on Linux (the D-Bus connector) and Android
// (push_android.rs, which uses only part of it); macOS and Windows receive
// none, so the code is unused there and says so once rather than per item.
#![cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]

use std::collections::HashMap;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Keys {
    /// P-256 secret scalar, base64url.
    pub p256_secret: String,
    /// RFC 8291 auth secret, 16 bytes, base64url.
    pub auth: String,
    /// X25519 secret for mod_apush's envelope, base64url.
    pub x25519_secret: String,
    pub token: String,
    pub endpoint: String,
    /// The distributor that holds the registration.
    pub distributor: String,
    /// Push tag -> account (the page's per-account `t`).
    pub tags: HashMap<String, String>,
}

impl Keys {
    pub fn fresh() -> Self {
        use rand::RngCore;
        let mut rng = rand::rngs::OsRng;
        let p256 = p256::SecretKey::random(&mut rng);
        let mut auth = [0u8; 16];
        rng.fill_bytes(&mut auth);
        let mut x = [0u8; 32];
        rng.fill_bytes(&mut x);
        let mut token = [0u8; 16];
        rng.fill_bytes(&mut token);
        Self {
            p256_secret: URL_SAFE_NO_PAD.encode(p256.to_bytes()),
            auth: URL_SAFE_NO_PAD.encode(auth),
            x25519_secret: URL_SAFE_NO_PAD.encode(x),
            token: format!("anotherim-{}", hex(&token)),
            ..Default::default()
        }
    }

    /// `acc`'s tags gone (its case aside); whether it had any.
    pub fn forget(&mut self, acc: &str) -> bool {
        let gone = crate::push_notice::notice_jid(acc);
        let had = self.tags.len();
        self.tags.retain(|_, a| crate::push_notice::notice_jid(a) != gone);
        self.tags.len() != had
    }

    pub fn p256(&self) -> Result<p256::SecretKey, String> {
        let raw = URL_SAFE_NO_PAD.decode(&self.p256_secret).map_err(|e| e.to_string())?;
        p256::SecretKey::from_slice(&raw).map_err(|e| e.to_string())
    }

    pub fn auth(&self) -> Result<[u8; 16], String> {
        URL_SAFE_NO_PAD
            .decode(&self.auth)
            .map_err(|e| e.to_string())?
            .try_into()
            .map_err(|_| "auth is not 16 bytes".to_owned())
    }

    pub fn x25519(&self) -> Result<x25519_dalek::StaticSecret, String> {
        let raw: [u8; 32] = URL_SAFE_NO_PAD
            .decode(&self.x25519_secret)
            .map_err(|e| e.to_string())?
            .try_into()
            .map_err(|_| "x25519 secret is not 32 bytes".to_owned())?;
        Ok(x25519_dalek::StaticSecret::from(raw))
    }

    /// What the page needs to declare the target: the subscription's public
    /// half (`k`, `a` of the node) and the envelope key, in the encodings
    /// apushd and mod_apush read.
    pub fn public(&self) -> Result<Public, String> {
        use p256::elliptic_curve::sec1::ToEncodedPoint;
        let point = self.p256()?.public_key().to_encoded_point(false);
        let x = x25519_dalek::PublicKey::from(&self.x25519()?);
        Ok(Public {
            endpoint: self.endpoint.clone(),
            p256dh: URL_SAFE_NO_PAD.encode(point.as_bytes()),
            auth: self.auth.clone(),
            envelope_key: STANDARD.encode(x.as_bytes()),
        })
    }
}

#[derive(Serialize, Clone)]
pub struct Public {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    /// `apushEncryptionPublicKey`: raw X25519, standard base64.
    pub envelope_key: String,
}

/// What apushd sends a Web Push subscription (its README, "What it sends"):
/// `{"v":2,"kind":"message"|"call","t":tag,"enc":envelope}`.
#[derive(Deserialize, Default, Debug, PartialEq)]
pub struct PushBody {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub t: String,
    #[serde(default)]
    pub enc: Option<String>,
}

pub use crate::push_notice::Summary;
// The notice's words, for the two shells that open a push.
#[cfg(any(all(unix, not(target_os = "macos"), not(target_os = "android")), target_os = "android"))]
pub use crate::push_notice::notice;

/// RFC 8188's smallest record size: a record holds its 16-byte tag and a
/// delimiter. ece-native cuts the records with `chunks_mut(rs)`, which
/// panics on 0 (B2-M3), so a smaller one is refused before it is reached.
const MIN_RECORD_SIZE: u32 = 18;

/// Take the RFC 8291 layer off.
pub fn decrypt_push(bytes: &[u8], keys: &Keys) -> Result<PushBody, String> {
    // The header: salt(16) || rs(4, big-endian) || idlen(1) || keyid.
    let rs: [u8; 4] = bytes.get(16..20).and_then(|b| b.try_into().ok()).ok_or("not a push: no RFC 8188 header")?;
    if u32::from_be_bytes(rs) < MIN_RECORD_SIZE {
        return Err(format!("not a push: record size {} below {MIN_RECORD_SIZE}", u32::from_be_bytes(rs)));
    }
    let auth = keys.auth()?;
    let plain = web_push_native::decrypt(bytes.to_vec(), &keys.p256()?, web_push_native::Auth::from_slice(&auth))
        .map_err(|e| format!("not a push for this subscription: {e}"))?;
    serde_json::from_slice(&plain).map_err(|e| format!("not an apushd body: {e}"))
}

/// Open mod_apush's envelope (mod_apush.erl `seal/2`): version(1) ||
/// ephemeral X25519 public(32) || nonce(12) || tag(16) || ciphertext, keyed by
/// HKDF-SHA256(salt 32 zero bytes, info = AAD) into AES-256-GCM with AAD
/// `apush-v2`. The plaintext is the summary's JSON (`summary_of`).
pub fn open_envelope(b64: &str, secret: &x25519_dalek::StaticSecret) -> Result<String, String> {
    use aes_gcm::aead::{Aead, KeyInit, Payload};
    const AAD: &[u8] = b"apush-v2";
    let env = STANDARD.decode(b64.trim()).map_err(|_| "envelope is not base64")?;
    if env.len() < 61 || env[0] != 1 {
        return Err("not a v1 envelope".into());
    }
    let eph: [u8; 32] = env[1..33].try_into().expect("32 bytes");
    let nonce = &env[33..45];
    let tag = &env[45..61];
    let ct = &env[61..];
    let shared = secret.diffie_hellman(&x25519_dalek::PublicKey::from(eph));
    let hk = hkdf::Hkdf::<sha2::Sha256>::new(Some(&[0u8; 32]), shared.as_bytes());
    let mut key = [0u8; 32];
    hk.expand(AAD, &mut key).map_err(|_| "hkdf")?;
    let mut sealed = ct.to_vec();
    sealed.extend_from_slice(tag);
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(&key).map_err(|_| "key")?;
    let plain = cipher
        .decrypt(aes_gcm::Nonce::from_slice(nonce), Payload { msg: &sealed, aad: AAD })
        .map_err(|_| "the envelope does not open with this key")?;
    String::from_utf8(plain).map_err(|_| "the summary is not text".into())
}

/// What the summary's JSON says: the chat, how many, a call or not, the
/// server's names, and whether it is a mention (`mention`, which mod_apush
/// sets `true` on a groupchat push that mentions this user and leaves out
/// otherwise; anything but `true` is no mention), and whether it was sent
/// quietly (`silent`, `true` or absent the same way; `quiet`, mod_apush's
/// flag for a chat on the quiet level, libtacky#57, counts as `silent`, so a
/// quiet chat's push makes no sound even from a server that sets only it),
/// and the server's time `t` (unix ms, 0 for none), and mod_apush's one wake
/// for the encrypted rooms on mentions only (`kind: "sealed"`, its `any` the
/// sender's word that somebody is mentioned: `true`, 1 or "1"). A summary that is not JSON says nothing (one message,
/// no sender); nothing else in it is read.
pub fn summary_of(json: &str) -> Summary {
    let v: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
    let text = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_owned();
    let count = v.get("count").and_then(|c| c.as_u64()).filter(|&c| c >= 1).map(|c| c.min(u32::MAX as u64) as u32).unwrap_or(1);
    Summary {
        sender: text("chat"), count, call: text("kind") == "call", name: text("name"), claimed: text("claimed"), nick: text("nick"), account: text("account"),
        mention: v.get("mention").and_then(|m| m.as_bool()) == Some(true),
        silent: ["silent", "quiet"].iter().any(|k| v.get(*k).and_then(|m| m.as_bool()) == Some(true)),
        id: text("id"),
        archive_id: text("archive_id"),
        read: text("kind") == "read" || v.get("count").and_then(|c| c.as_u64()) == Some(0),
        call_end: text("kind") == "callend",
        reason: text("reason"),
        subscribe: text("kind") == "subscribe",
        status: if text("kind") == "subscribe" { text("status") } else { String::new() },
        sealed: text("kind") == "sealed",
        unknown: !matches!(text("kind").as_str(), "message" | "call" | "callend" | "read" | "subscribe" | "wake" | "sealed"),
        any: text("kind") == "sealed" && v.get("any").is_some_and(|a| a.as_bool() == Some(true) || a.as_u64() == Some(1) || a.as_str() == Some("1")),
        // The server's unix ms; anything but a whole non-negative number reads as none.
        t: v.get("t").and_then(|t| t.as_u64()).unwrap_or(0),
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_that_do_not_decode_say_which() {
        let bad = |p256: &str, auth: &str, x: &str| Keys { p256_secret: p256.into(), auth: auth.into(), x25519_secret: x.into(), ..Default::default() };
        let good = Keys::fresh();
        let short = URL_SAFE_NO_PAD.encode([1u8, 2, 3]);
        assert!(bad("!!", &good.auth, &good.x25519_secret).p256().is_err());
        assert!(bad(&short, &good.auth, &good.x25519_secret).p256().is_err());
        assert!(bad(&good.p256_secret, "!!", &good.x25519_secret).auth().is_err());
        assert_eq!(bad(&good.p256_secret, &short, &good.x25519_secret).auth().unwrap_err(), "auth is not 16 bytes");
        assert!(bad(&good.p256_secret, &good.auth, "!!").x25519().is_err());
        assert_eq!(bad(&good.p256_secret, &good.auth, &short).x25519().err().unwrap(), "x25519 secret is not 32 bytes");
        // A push whose body is not apushd's JSON.
        let sealed = web_push_native::encrypt(b"<xml/>".to_vec(), &good.p256().unwrap().public_key(), web_push_native::Auth::from_slice(&good.auth().unwrap())).unwrap();
        assert!(decrypt_push(&sealed, &good).unwrap_err().starts_with("not an apushd body"));
    }

    #[test]
    fn an_envelope_too_short_or_of_another_version_is_refused() {
        assert_eq!(open_envelope("AQID", &recipient()).unwrap_err(), "not a v1 envelope");
        let mut v2 = STANDARD.decode(MESSAGE).unwrap();
        v2[0] = 2;
        assert_eq!(open_envelope(&STANDARD.encode(v2), &recipient()).unwrap_err(), "not a v1 envelope");
        assert_eq!(open_envelope("not base64!", &recipient()).unwrap_err(), "envelope is not base64");
    }

    /// The vectors ui/test/envelope.test.ts opens: sealed outside this code,
    /// with node:crypto following mod_apush.erl `seal/2` line by line, to the
    /// X25519 key with bytes 1..=32.
    const MESSAGE: &str = "AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoLMX8yI590gzTARBxQVA9FWSrKPlP9k3wjYbpB1goYtW5dUHni7uaWy0CGGouySZLKlpgMDUJsKvX4K6kGP2Jh/Cyoq7uauZ1Q5Q2SXmh60ttG30IxjlSLH2+ksum0XF9fW+Tu5daZZGSWRxDmbSwY0uYamZb2KG+l+HvXqn3gT04=";
    const CALL: &str = "AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoLGqFXeeX0f5NgMV4tUPj+JyrKPlP9k3wjYbpB1goYtWBZT2ahpaHVhAGIDIapHsac1cxALE1sBeD+Ia9AM31tuWPp7/iN88YGql7CT0lpz9ZrzkA71FOcCmPh/aL8XAscReio8sXrKTCeTlajLm1N/KoPzsisa2/gvi+E7HW+T24GuWwgQVC6bHHmCNh4wx8=";
    const ROOM: &str = "AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoL9QbLvovTBF8gMws6DxjpwirKPlP9k3wjYbpB1goYtW5dUHni7uaWy0CGGouySZLKlpgMDUJsKvX4K6kGP2Jh/Cyoq7uauZ1Q5Q2SWmxt2vdl0UI41F2AAjWlurm2F1wcGqOivpmsJyjRf1erIm1bheYH2MfnPm+v/SuC5DL9T1BF7mw1Dg+pKw==";

    fn recipient() -> x25519_dalek::StaticSecret {
        let mut raw = [0u8; 32];
        for (i, b) in raw.iter_mut().enumerate() {
            *b = i as u8 + 1;
        }
        x25519_dalek::StaticSecret::from(raw)
    }

    #[test]
    fn opens_mod_apush_envelopes() {
        let open = |e| summary_of(&open_envelope(e, &recipient()).unwrap());
        // the vectors name the account (mod_apush's `account`), as every summary does
        let acc = || "ann@another.im".to_owned();
        // mod_apush names the message: its id (here the vector's "m1"), and an archive id where there is one.
        assert_eq!(open(MESSAGE), Summary { sender: "pavel@another.im".into(), count: 3, name: "Pavel".into(), account: acc(), id: "m1".into(), ..Default::default() });
        assert_eq!(open(CALL), Summary { sender: "mira@example.org".into(), count: 1, call: true, name: "Mira".into(), account: acc(), id: "sid-1".into(), ..Default::default() });
        assert_eq!(open(ROOM), Summary { sender: "team@conf.another.im".into(), count: 1, name: "Team".into(), nick: "carol".into(), account: acc(), ..Default::default() });
    }

    #[test]
    fn reads_a_mention_only_when_it_is_true() {
        let room = r#"{"v":2,"kind":"message","account":"ann@example.org","chat":"team@conf.example.org","nick":"carol","count":2"#;
        assert!(summary_of(&format!("{room},\"mention\":true}}")).mention);
        assert!(!summary_of(&format!("{room}}}")).mention);
        // never sent as anything else; read as no mention if it were
        for other in ["false", "1", "\"true\"", "null"] {
            assert!(!summary_of(&format!("{room},\"mention\":{other}}}")).mention, "{other}");
        }
        assert_eq!(summary_of(&format!("{room},\"mention\":true}}")).count, 2);
    }

    #[test]
    fn reads_the_server_time_only_as_whole_ms() {
        let read = r#"{"v":2,"kind":"read","account":"ann@example.org","chat":"team@conf.example.org""#;
        assert_eq!(summary_of(&format!("{read},\"t\":1764979200123}}")).t, 1_764_979_200_123);
        // an older server sets none
        assert_eq!(summary_of(&format!("{read}}}")).t, 0);
        // nothing else is a time
        for other in ["\"1764979200123\"", "-5", "1.5", "null", "true"] {
            assert_eq!(summary_of(&format!("{read},\"t\":{other}}}")).t, 0, "{other}");
        }
        assert!(summary_of(&format!("{read},\"t\":7}}")).read);
    }

    #[test]
    fn reads_a_contact_request_and_its_line() {
        let s = summary_of(r#"{"v":2,"kind":"subscribe","account":"ann@example.org","chat":"reed@example.org","name":"Reed","status":"hi"}"#);
        assert!(s.subscribe && !s.call && !s.read);
        assert_eq!((s.sender.as_str(), s.name.as_str(), s.status.as_str(), s.count), ("reed@example.org", "Reed", "hi", 1));
        // a line on any other kind is not read
        assert_eq!(summary_of(r#"{"kind":"message","chat":"reed@example.org","status":"hi"}"#).status, "");
        // Nobody the roster names: the address as the name, their own word apart.
        let s = summary_of(r#"{"kind":"message","chat":"reed@example.org","name":"reed@example.org","claimed":"Reed"}"#);
        assert_eq!((s.name.as_str(), s.claimed.as_str()), ("reed@example.org", "Reed"));
    }

    #[test]
    fn reads_a_sealed_wake_and_the_senders_word_with_it() {
        let s = summary_of(r#"{"v":2,"kind":"sealed","account":"ann@x","t":5,"id":"m9","later":{"a":1}}"#);
        assert!(s.sealed && !s.any && s.sender.is_empty());
        assert_eq!((s.account.as_str(), s.id.as_str(), s.t), ("ann@x", "m9", 5));
        for any in ["true", "1", r#""1""#] {
            let s = summary_of(&format!(r#"{{"kind":"sealed","account":"ann@x","chat":"team@m","name":"Team","any":{any}}}"#));
            assert!(s.sealed && s.any, "{any}");
            assert_eq!((s.sender.as_str(), s.name.as_str()), ("team@m", "Team"));
        }
        for any in ["false", "0", r#""0""#, "null", "[]", r#""yes""#] {
            assert!(!summary_of(&format!(r#"{{"kind":"sealed","any":{any}}}"#)).any, "{any}");
        }
        // the keepalive's, a message's and garbage are none
        for json in [r#"{"kind":"wake","any":true}"#, r#"{"kind":"message","chat":"a@b","any":1}"#, "wake", "[]", ""] {
            let s = summary_of(json);
            assert!(!s.sealed && !s.any, "{json}");
            assert_eq!(s.unknown, !json.contains("wake\"") && !json.contains("message"), "{json}");
        }
    }

    #[test]
    fn reads_silent_only_when_it_is_true() {
        let chat = r#"{"v":2,"kind":"message","account":"ann@example.org","chat":"bob@example.org","count":1"#;
        assert!(summary_of(&format!("{chat},\"silent\":true}}")).silent);
        assert!(!summary_of(&format!("{chat}}}")).silent);
        for other in ["false", "1", "\"true\"", "null"] {
            assert!(!summary_of(&format!("{chat},\"silent\":{other}}}")).silent, "{other}");
        }
        // a room's mention sent quietly is both
        let room = r#"{"v":2,"kind":"message","chat":"team@conf.example.org","nick":"carol","mention":true,"silent":true}"#;
        let s = summary_of(room);
        assert!(s.mention && s.silent);
        // a quiet chat's push (libtacky#57) is silent by `quiet` alone too
        assert!(summary_of(&format!("{chat},\"quiet\":true}}")).silent);
        assert!(summary_of(&format!("{chat},\"quiet\":true,\"silent\":true}}")).silent);
        assert!(!summary_of(&format!("{chat},\"quiet\":\"true\"}}")).silent);
    }

    #[test]
    fn a_read_push_is_kind_read_or_a_count_of_zero_and_a_missing_count_is_one_message() {
        let read = summary_of(r#"{"v":2,"kind":"read","account":"ann@example.org","chat":"alice@example.org"}"#);
        assert!(read.read);
        assert_eq!(read.sender, "alice@example.org");
        assert!(summary_of(r#"{"v":2,"kind":"message","chat":"alice@example.org","count":0}"#).read);
        let one = summary_of(r#"{"v":2,"kind":"message","chat":"alice@example.org"}"#);
        assert!(!one.read);
        assert_eq!(one.count, 1);
        assert!(!summary_of(r#"{"v":2,"kind":"message","chat":"alice@example.org","count":3}"#).read);
        assert!(!summary_of(r#"{"v":2,"kind":"call","chat":"alice@example.org"}"#).read);
    }

    #[test]
    fn reads_the_message_ids() {
        let s = summary_of(r#"{"v":2,"kind":"message","chat":"bob@example.org","count":1,"id":"m1","archive_id":"A1"}"#);
        assert_eq!((s.id.as_str(), s.archive_id.as_str()), ("m1", "A1"));
        let none = summary_of(r#"{"v":2,"kind":"message","chat":"bob@example.org","id":7}"#);
        assert_eq!((none.id.as_str(), none.archive_id.as_str()), ("", ""));
    }

    #[test]
    fn refuses_a_tampered_envelope() {
        let mut raw = STANDARD.decode(MESSAGE).unwrap();
        *raw.last_mut().unwrap() ^= 1;
        assert!(open_envelope(&STANDARD.encode(raw), &recipient()).is_err());
    }

    #[test]
    fn a_summary_that_is_not_json_says_nothing() {
        // Of no kind known here: a wake with it is read for, as one that does not open.
        assert_eq!(summary_of("<x/>"), Summary { count: 1, unknown: true, ..Default::default() });
        assert_eq!(summary_of(r#"{"kind":"message","chat":"a@b","count":0}"#).count, 1);
        assert_eq!(summary_of(r#"{"v":2,"kind":"message","account":"ann@example.org","chat":"a@b"}"#).account, "ann@example.org");
    }

    #[test]
    fn a_call_end_names_its_call_and_why() {
        // mod_apush's callend push: the PC answered (elsewhere) or the caller gave up (retracted).
        let s = summary_of(r#"{"v":2,"kind":"callend","account":"ann@example.org","chat":"mira@example.org","id":"tk-1","reason":"elsewhere"}"#);
        assert!(s.call_end && !s.call && !s.read);
        assert_eq!((s.sender.as_str(), s.id.as_str(), s.reason.as_str()), ("mira@example.org", "tk-1", "elsewhere"));
        assert_eq!(summary_of(r#"{"kind":"callend","chat":"m@x","reason":"retracted"}"#).reason, "retracted");
        assert!(!summary_of(r#"{"kind":"call","chat":"m@x"}"#).call_end);
    }

    #[test]
    fn takes_the_web_push_layer_off_what_apushd_would_send() {
        let keys = Keys::fresh();
        let body = br#"{"v":2,"kind":"message","t":"T1","enc":"AQID"}"#.to_vec();
        let sealed = web_push_native::encrypt(
            body,
            &keys.p256().unwrap().public_key(),
            web_push_native::Auth::from_slice(&keys.auth().unwrap()),
        )
        .unwrap();
        let got = decrypt_push(&sealed, &keys).unwrap();
        assert_eq!(got, PushBody { kind: "message".into(), t: "T1".into(), enc: Some("AQID".into()) });
        // Another subscription's keys do not open it.
        assert!(decrypt_push(&sealed, &Keys::fresh()).is_err());
    }

    #[test]
    fn a_record_size_below_rfc_8188s_floor_is_refused_not_a_panic() {
        let keys = Keys::fresh();
        let sealed = web_push_native::encrypt(
            br#"{"v":2,"kind":"message","t":"T1"}"#.to_vec(),
            &keys.p256().unwrap().public_key(),
            web_push_native::Auth::from_slice(&keys.auth().unwrap()),
        )
        .unwrap();
        // The header: salt(16) || rs(4, big-endian) || idlen(1) || keyid.
        for rs in [0u32, 1, 17] {
            let mut bad = sealed.clone();
            bad[16..20].copy_from_slice(&rs.to_be_bytes());
            let e = decrypt_push(&bad, &keys).unwrap_err();
            assert!(e.contains("record size"), "{rs}: {e}");
        }
        // Too short for a header at all.
        assert!(decrypt_push(&sealed[..19], &keys).unwrap_err().contains("header"));
        // 18 is the floor: no longer refused for its size (the AEAD may still refuse it).
        let mut low = sealed.clone();
        low[16..20].copy_from_slice(&18u32.to_be_bytes());
        assert!(!decrypt_push(&low, &keys).err().unwrap_or_default().contains("record size"));
    }

    #[test]
    fn the_public_half_is_what_the_node_and_mod_apush_read() {
        let p = Keys::fresh().public().unwrap();
        assert_eq!(URL_SAFE_NO_PAD.decode(&p.p256dh).unwrap().len(), 65);
        assert_eq!(URL_SAFE_NO_PAD.decode(&p.auth).unwrap().len(), 16);
        assert_eq!(STANDARD.decode(&p.envelope_key).unwrap().len(), 32);
    }
}
