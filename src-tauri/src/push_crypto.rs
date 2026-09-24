//! The part of the UnifiedPush connector that is only bytes: the keys, the
//! RFC 8291 layer, mod_fpush's envelope and the notice's words. No Tauri in
//! here, so its tests run without the app (and without libtacky.a).

// Android has no D-Bus connector and shows no notices itself, so the code
// behind them is unused there and says so once rather than per item.
#![cfg_attr(target_os = "android", allow(dead_code))]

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
    /// X25519 secret for mod_fpush's envelope, base64url.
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
    /// fpush-webpush and mod_fpush read.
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
    /// `fpushEncryptionPublicKey`: raw X25519, standard base64.
    pub envelope_key: String,
}

/// What fpush-webpush sends (another-fpush README, "What the service worker
/// receives").
#[derive(Deserialize, Default, Debug, PartialEq)]
pub struct PushBody {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub t: String,
    #[serde(default)]
    pub enc: Option<String>,
}

/// The notice a push becomes: (title, body), as `push/notice.ts` words it.
pub fn notice(body: &PushBody, acc: &str, summary: Option<(String, String)>) -> (String, String) {
    let (sender, text) = summary.unwrap_or_default();
    let who = sender.split('@').next().filter(|s| !s.is_empty()).unwrap_or(&sender).to_owned();
    if body.kind == "voip" {
        let title = if who.is_empty() { "Incoming call".to_owned() } else { format!("Call from {who}") };
        return (title, "Open another.im to answer.".to_owned());
    }
    let title = if who.is_empty() { "another.im".to_owned() } else { who };
    let text = if text.is_empty() { "New message".to_owned() } else { text };
    let text = if sender.is_empty() && !acc.is_empty() { format!("{text} ({acc})") } else { text };
    (title, text)
}

/// Take the RFC 8291 layer off.
pub fn decrypt_push(bytes: &[u8], keys: &Keys) -> Result<PushBody, String> {
    let auth = keys.auth()?;
    let plain = web_push_native::decrypt(bytes.to_vec(), &keys.p256()?, web_push_native::Auth::from_slice(&auth))
        .map_err(|e| format!("not a push for this subscription: {e}"))?;
    serde_json::from_slice(&plain).map_err(|e| format!("not an fpush body: {e}"))
}

/// Open mod_fpush's envelope v1 (mod_fpush_crypto.erl): version(1) ||
/// ephemeral X25519 public(32) || nonce(12) || tag(16) || ciphertext, keyed by
/// HKDF-SHA256(salt 32 zero bytes, info = AAD) into AES-256-GCM with AAD
/// `anotherim-fpush-encrypted-v1`. The plaintext is the summary form's XML.
pub fn open_envelope(b64: &str, secret: &x25519_dalek::StaticSecret) -> Result<String, String> {
    use aes_gcm::aead::{Aead, KeyInit, Payload};
    const AAD: &[u8] = b"anotherim-fpush-encrypted-v1";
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

/// `last-message-sender` and `last-message-body` from the summary XML.
pub fn summary_fields(xml: &str) -> (String, String) {
    let field = |var: &str| -> String {
        for quote in ['\'', '"'] {
            let needle = format!("var={quote}{var}{quote}");
            if let Some(at) = xml.find(&needle) {
                let rest = &xml[at..];
                if let (Some(a), Some(b)) = (rest.find("<value>"), rest.find("</value>")) {
                    if a < b {
                        return unescape(&rest[a + 7..b]);
                    }
                }
            }
        }
        String::new()
    };
    (field("last-message-sender"), field("last-message-body"))
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}


fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vector ui/test/envelope.test.ts opens: sealed outside this code,
    /// following mod_fpush_crypto.erl, to the X25519 key with bytes 1..=32.
    const ENVELOPE: &str = "AVhpr/RQVJcyy6rtXl35swptoxyw5XQrrVrUoado8aZ7ZGVmZ2hpamtsbW5vS8kVuyfPQPnFFkFcMQRNjQvFZrr8DQ2m9ErsrTxC5IMI5t2PJMqsAEBs7lgF1VVxWJExyPVVACkTG63xedcrmw5CORLzs8RABG0yjDOdjQp/VXdi0WQM8kaa4vmxszhYXbKdZoVattEodO+tGc6pEk07mXD1mPzb3g70qx/Gpbobq7mP4NwzuyxMfDACcgFfn4B4+rPVv4fVK9VAkTCHBRfPuXW6CATHrethU2i9Vx0DHOfR5hkP3rAcn4HekMwa0wjl8Wtg6agUMm0c9HRKg5TIb2ctpijwwDYchOoOIruU/L+85Ml7sF2VOU57YLNeqy4IhjNAYTGohnl7QKEQ7znQZnsxxch1sU0a4z9QupiIzFWT5QeHDPqjltuAUw==";

    fn recipient() -> x25519_dalek::StaticSecret {
        let mut raw = [0u8; 32];
        for (i, b) in raw.iter_mut().enumerate() {
            *b = i as u8 + 1;
        }
        x25519_dalek::StaticSecret::from(raw)
    }

    #[test]
    fn opens_mod_fpush_envelope() {
        let xml = open_envelope(ENVELOPE, &recipient()).unwrap();
        assert_eq!(summary_fields(&xml), ("pavel@another.im".to_owned(), "Tea & cake at 5?".to_owned()));
    }

    #[test]
    fn refuses_a_tampered_envelope() {
        let mut raw = STANDARD.decode(ENVELOPE).unwrap();
        *raw.last_mut().unwrap() ^= 1;
        assert!(open_envelope(&STANDARD.encode(raw), &recipient()).is_err());
    }

    #[test]
    fn takes_the_web_push_layer_off_what_fpush_would_send() {
        let keys = Keys::fresh();
        let body = br#"{"v":1,"kind":"alert","t":"T1","enc":"AQID"}"#.to_vec();
        let sealed = web_push_native::encrypt(
            body,
            &keys.p256().unwrap().public_key(),
            web_push_native::Auth::from_slice(&keys.auth().unwrap()),
        )
        .unwrap();
        let got = decrypt_push(&sealed, &keys).unwrap();
        assert_eq!(got, PushBody { kind: "alert".into(), t: "T1".into(), enc: Some("AQID".into()) });
        // Another subscription's keys do not open it.
        assert!(decrypt_push(&sealed, &Keys::fresh()).is_err());
    }

    #[test]
    fn the_public_half_is_what_the_node_and_mod_fpush_read() {
        let p = Keys::fresh().public().unwrap();
        assert_eq!(URL_SAFE_NO_PAD.decode(&p.p256dh).unwrap().len(), 65);
        assert_eq!(URL_SAFE_NO_PAD.decode(&p.auth).unwrap().len(), 16);
        assert_eq!(STANDARD.decode(&p.envelope_key).unwrap().len(), 32);
    }

    #[test]
    fn words_the_notice_as_the_service_worker_does() {
        let alert = PushBody { kind: "alert".into(), ..Default::default() };
        assert_eq!(
            notice(&alert, "ann@another.im", Some(("pavel@another.im".into(), "Tea?".into()))),
            ("pavel".into(), "Tea?".into())
        );
        assert_eq!(notice(&alert, "ann@another.im", None), ("another.im".into(), "New message (ann@another.im)".into()));
        let call = PushBody { kind: "voip".into(), ..Default::default() };
        assert_eq!(notice(&call, "", Some(("mira@example.org".into(), String::new()))).0, "Call from mira");
    }
}
