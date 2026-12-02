//! A key written to the credential store as bytes. The keyring crate (3.x)
//! gives every Secret Service item it writes the content type `text/plain`,
//! and a Secret Service that holds the type to its word refuses 32 random
//! bytes under it: KWallet's ksecretd answers InvalidArgs, "Secret value
//! contains invalid UTF-8 sequences but content_type declares text
//! encoding; use application/octet-stream for binary data" (issue #198),
//! and its failed CreateItem leaves an item that keeps 0 bytes. So on the
//! BSDs and Linux, where the entry is a Secret Service item, the shell
//! writes it itself, `application/octet-stream`, to the item the keyring
//! crate would have found or made (the same attributes, label and
//! collection); everywhere else, and for any other credential (the tests'
//! store in memory), through the crate. A read is the crate's: an item
//! kept by an earlier version under `text/plain` (gnome-keyring takes any
//! bytes under it) is the same bytes, and is never written again.

/// The content type of every secret the shell writes to Secret Service.
#[cfg(any(target_os = "linux", target_os = "freebsd", target_os = "openbsd"))]
pub const CONTENT_TYPE: &str = "application/octet-stream";

/// Keep `secret` in `entry`'s credential: an existing item gets the bytes
/// (and the content type), none makes one.
pub fn set(entry: &keyring::Entry, secret: &[u8]) -> keyring::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "freebsd", target_os = "openbsd"))]
    if let Some(cred) = entry.get_credential().downcast_ref::<keyring::secret_service::SsCredential>() {
        return secret_service_set(cred, secret);
    }
    entry.set_secret(secret)
}

/// What `SsCredential::set_secret` does, with [`CONTENT_TYPE`]: the one
/// item its search finds gets the secret; none found, one is made in the
/// collection its `target` names (`default`: the default collection).
#[cfg(any(target_os = "linux", target_os = "freebsd", target_os = "openbsd"))]
fn secret_service_set(cred: &keyring::secret_service::SsCredential, secret: &[u8]) -> keyring::Result<()> {
    use keyring::secret_service::{create_collection, decode_error, get_collection};
    use secret_service::EncryptionType;
    use secret_service::blocking::SecretService;
    match cred.map_matching_items(|item| item.set_secret(secret, CONTENT_TYPE).map_err(decode_error), true) {
        Err(keyring::Error::NoEntry) => {}
        other => return other.map(|_| ()),
    }
    let target = cred.attributes.get("target").ok_or_else(|| keyring::Error::Invalid("target".into(), "none to make the item in".into()))?;
    let ss = SecretService::connect(EncryptionType::Dh).map_err(|e| keyring::Error::PlatformFailure(Box::new(e)))?;
    let collection = get_collection(&ss, target).or_else(|_| create_collection(&ss, target))?;
    let attributes = cred.attributes.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    collection.create_item(&cred.label, attributes, secret, true, CONTENT_TYPE).map_err(decode_error)?;
    Ok(())
}

/// Against a real Secret Service on the session bus, with a default
/// collection the test may write to: `cargo test --features
/// desktop,fake-tacky --lib secret_bytes -- --ignored` under
/// `dbus-run-session`. `make test-secret-service` runs them against
/// KWallet's ksecretd and gnome-keyring in a container of their own
/// (tools/secret-service-test.sh); `SECRET_SERVICE_REFUSES_TEXT=1` says the
/// daemon is one that refuses bytes as text (ksecretd), which the tests then
/// see happen.
#[cfg(all(test, any(target_os = "linux", target_os = "freebsd", target_os = "openbsd")))]
mod tests {
    use super::*;
    use secret_service::EncryptionType;
    use secret_service::blocking::SecretService;

    const SERVICE: &str = "im.another.test";

    fn refuses_text() -> bool {
        std::env::var_os("SECRET_SERVICE_REFUSES_TEXT").is_some_and(|v| v == "1")
    }

    fn entry(what: &str) -> keyring::Entry {
        keyring::Entry::new(SERVICE, &format!("{what}.{}", std::process::id())).unwrap()
    }

    /// The content type the daemon gives back for the entry's one item
    /// (gnome-keyring keeps none and says text/plain for all).
    fn content_type_of(entry: &keyring::Entry) -> String {
        let cred = entry.get_credential().downcast_ref::<keyring::secret_service::SsCredential>().expect("a Secret Service entry");
        let (service, user) = (cred.attributes["service"].as_str(), cred.attributes["username"].as_str());
        let ss = SecretService::connect(EncryptionType::Dh).expect("a Secret Service on the bus");
        let found = ss.search_items([("service", service), ("username", user)].into()).expect("search");
        let items: Vec<_> = found.unlocked.iter().chain(found.locked.iter()).collect();
        assert_eq!(items.len(), 1, "one item for {user}");
        items[0].get_secret_content_type().expect("content type")
    }

    /// A key no UTF-8 decoder takes.
    fn binary_key() -> Vec<u8> {
        let key: Vec<u8> = (0..32u8).map(|i| 0xff - i * 3).collect();
        assert!(std::str::from_utf8(&key).is_err());
        key
    }

    #[test]
    #[ignore = "needs a Secret Service on the session bus: make test-secret-service"]
    fn random_bytes_are_kept_as_bytes_and_read_back() {
        let entry = entry("binary-key");
        let key = binary_key();
        set(&entry, &key).expect("kept as application/octet-stream");
        assert_eq!(entry.get_secret().unwrap(), key);
        if refuses_text() {
            assert_eq!(content_type_of(&entry), CONTENT_TYPE);
        }
        // Written again: the same item, the new bytes.
        let other = [0xfeu8; 32];
        set(&entry, &other).unwrap();
        assert_eq!(entry.get_secret().unwrap(), other);
        content_type_of(&entry);
        entry.delete_credential().unwrap();
        assert!(matches!(entry.get_secret(), Err(keyring::Error::NoEntry)));
    }

    /// Issue #198 as it happened: the crate's text write refused, an item of
    /// 0 bytes left behind, and the write as bytes over it kept.
    #[test]
    #[ignore = "needs a Secret Service on the session bus: make test-secret-service"]
    fn the_empty_item_a_refused_text_write_left_is_written_over_as_bytes() {
        let entry = entry("empty-key");
        let key = binary_key();
        if refuses_text() {
            let refused = entry.set_secret(&key).expect_err("ksecretd refuses bytes as text/plain").to_string();
            assert!(refused.contains("UTF-8"), "{refused}");
        } else {
            // What it leaves, made by hand: an empty text secret is UTF-8.
            entry.set_secret(b"").unwrap();
        }
        assert_eq!(entry.get_secret().unwrap(), Vec::<u8>::new(), "the item a failed write leaves keeps 0 bytes");
        set(&entry, &key).unwrap();
        assert_eq!(entry.get_secret().unwrap(), key);
        content_type_of(&entry);
        entry.delete_credential().unwrap();
    }

    /// What every version before wrote, through the crate as text/plain:
    /// where the daemon took it (gnome-keyring), it still reads as it was
    /// kept, and is written over as bytes when it is written at all.
    #[test]
    #[ignore = "needs a Secret Service on the session bus: make test-secret-service"]
    fn a_key_kept_as_text_by_an_earlier_version_still_reads() {
        if refuses_text() {
            return;
        }
        let entry = entry("text-key");
        let key = binary_key();
        entry.set_secret(&key).expect("this daemon takes bytes as text");
        assert_eq!(content_type_of(&entry), "text/plain");
        assert_eq!(entry.get_secret().unwrap(), key);
        set(&entry, &[0x11; 32]).unwrap();
        assert_eq!(entry.get_secret().unwrap(), [0x11; 32]);
        entry.delete_credential().unwrap();
    }

    /// Issue #198 from the start to the healed key, through the page's
    /// commands: the device key's entry as the first start left it (an
    /// empty item), refused while the store may be keyed under it, and
    /// written over when the page says the store is plaintext.
    #[test]
    #[ignore = "needs a Secret Service on the session bus: make test-secret-service"]
    fn the_device_key_heals_on_a_plaintext_store() {
        use crate::device_keyring::{device_key_create, device_key_delete, device_key_read};
        use tauri::async_runtime::block_on;
        let name = crate::profile::store_scoped("message-store-device-key");
        let raw = keyring::Entry::new("im.another.desktop", &name).unwrap();
        if refuses_text() {
            // What 0.9.0-rc6 did at its first start.
            assert!(raw.set_secret(&binary_key()).is_err());
        } else {
            raw.set_secret(b"").unwrap();
        }
        assert_eq!(raw.get_secret().unwrap(), Vec::<u8>::new());
        crate::kept_cache::global().forget_all();
        let later = block_on(device_key_create(None)).expect_err("an empty item is no key");
        assert!(later.contains("0 bytes") && later.contains("not written over"), "{later}");
        assert!(block_on(device_key_create(Some(false))).is_err());
        let key = block_on(device_key_create(Some(true))).expect("healed on a plaintext store");
        assert_eq!(block_on(device_key_read()).unwrap(), Some(key.clone()));
        crate::kept_cache::global().forget_all();
        assert_eq!(block_on(device_key_read()).unwrap(), Some(key.clone()), "kept, not only cached");
        assert_eq!(raw.get_secret().unwrap().len(), crate::device_key::KEY_LEN);
        if refuses_text() {
            assert_eq!(content_type_of(&raw), CONTENT_TYPE);
        }
        assert_eq!(block_on(device_key_create(Some(true))).unwrap(), key, "a key is never written over");
        block_on(device_key_delete()).unwrap();
        assert_eq!(block_on(device_key_read()).unwrap(), None);
    }
}
