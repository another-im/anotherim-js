//! The message store's device key on the desktop (the user, 2026-10-12): 32
//! random bytes kept in the platform's credential store -- Secret Service on
//! Linux (the Flatpak too, through `--talk-name=org.freedesktop.secrets`),
//! the Keychain on macOS, the Credential Manager on Windows -- and given to
//! libtacky as the store's `device` slot (`storage set_device_key`), so the
//! store opens at start without the recovery phrase (`storage unlock -key`).
//! libtacky keeps no OS keyring of its own: tacky-keyring is the `.keys`
//! file vault, and keeping these bytes is the host's
//! (/data/another-im/oauth-ejabberd-findings.md).
//!
//! Plain `std`, the credential store behind [`Vault`], so the rules are
//! tested alone under `make test-shell` with a vault in memory;
//! `src/device_keyring.rs` puts the `keyring` crate behind it and the page's
//! commands in front.

/// The key's length: what `storage set_device_key` and `unlock -key` take.
pub const KEY_LEN: usize = 32;

/// Why the credential store did not answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// No credential store to ask: no Secret Service on the bus, the
    /// sandbox not allowed to reach it, a locked or absent keychain.
    Unavailable(String),
    /// The store is there but refused this one request.
    Failed(String),
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VaultError::Unavailable(why) => write!(f, "no credential store: {why}"),
            VaultError::Failed(why) => write!(f, "the credential store refused: {why}"),
        }
    }
}

/// One secret in the platform's credential store.
pub trait Vault {
    /// The bytes kept, or `None` when there are none.
    fn get(&self) -> Result<Option<Vec<u8>>, VaultError>;
    fn set(&self, secret: &[u8]) -> Result<(), VaultError>;
    /// Remove it; nothing kept is not an error.
    fn delete(&self) -> Result<(), VaultError>;
}

/// Whether there is a credential store to keep a key in: a read that is
/// answered, with or without a key, says there is.
pub fn probe(v: &dyn Vault) -> bool {
    !matches!(v.get(), Err(VaultError::Unavailable(_)))
}

/// Keep `fresh` (32 random bytes the caller drew) as the key, replacing any,
/// and answer it in base64 for the page to hand libtacky. The key is read
/// back first: a store that took it and gives back something else would
/// leave a store nothing opens.
pub fn create(v: &dyn Vault, fresh: &[u8; KEY_LEN]) -> Result<String, String> {
    v.set(fresh).map_err(|e| e.to_string())?;
    match v.get().map_err(|e| e.to_string())? {
        Some(back) if back.as_slice() == fresh.as_slice() => Ok(base64(fresh)),
        Some(_) => Err("the credential store gave back another key than it was given".into()),
        None => Err("the credential store did not keep the key".into()),
    }
}

/// The key kept, in base64, or `None`. Anything but 32 bytes is refused
/// rather than handed on.
pub fn read(v: &dyn Vault) -> Result<Option<String>, String> {
    match v.get().map_err(|e| e.to_string())? {
        None => Ok(None),
        Some(bytes) if bytes.len() == KEY_LEN => Ok(Some(base64(&bytes))),
        Some(bytes) => Err(format!("the kept key is {} bytes, not {KEY_LEN}", bytes.len())),
    }
}

/// Forget the key.
pub fn delete(v: &dyn Vault) -> Result<(), String> {
    v.delete().map_err(|e| e.to_string())
}

/// Standard base64 with padding, what the wire's `base64` fields take.
pub fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(ABC[(n >> 18) as usize & 63] as char);
        out.push(ABC[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ABC[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ABC[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A credential store in memory; `down` makes it one that is not there.
    #[derive(Default)]
    struct Memory {
        kept: RefCell<Option<Vec<u8>>>,
        down: bool,
        mangle: bool,
    }

    impl Vault for Memory {
        fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
            if self.down {
                return Err(VaultError::Unavailable("no Secret Service".into()));
            }
            Ok(self.kept.borrow().clone())
        }
        fn set(&self, secret: &[u8]) -> Result<(), VaultError> {
            if self.down {
                return Err(VaultError::Unavailable("no Secret Service".into()));
            }
            let mut s = secret.to_vec();
            if self.mangle {
                s[0] ^= 1;
            }
            *self.kept.borrow_mut() = Some(s);
            Ok(())
        }
        fn delete(&self) -> Result<(), VaultError> {
            if self.down {
                return Err(VaultError::Unavailable("no Secret Service".into()));
            }
            *self.kept.borrow_mut() = None;
            Ok(())
        }
    }

    #[test]
    fn a_store_that_answers_is_there_with_or_without_a_key() {
        let m = Memory::default();
        assert!(probe(&m));
        create(&m, &[7; KEY_LEN]).unwrap();
        assert!(probe(&m));
        assert!(!probe(&Memory { down: true, ..Default::default() }));
    }

    #[test]
    fn a_key_is_kept_read_back_and_forgotten() {
        let m = Memory::default();
        assert_eq!(read(&m), Ok(None));
        let key = [0xab; KEY_LEN];
        let b64 = create(&m, &key).unwrap();
        assert_eq!(b64, base64(&key));
        assert_eq!(read(&m), Ok(Some(b64.clone())));
        // A new key replaces the old one.
        let other = create(&m, &[1; KEY_LEN]).unwrap();
        assert_ne!(other, b64);
        assert_eq!(read(&m), Ok(Some(other)));
        delete(&m).unwrap();
        assert_eq!(read(&m), Ok(None));
        // Forgetting nothing is fine.
        delete(&m).unwrap();
    }

    #[test]
    fn a_store_that_gives_back_another_key_is_refused() {
        let m = Memory { mangle: true, ..Default::default() };
        assert!(create(&m, &[3; KEY_LEN]).unwrap_err().contains("another key"));
    }

    #[test]
    fn a_kept_secret_of_the_wrong_length_is_not_handed_on() {
        let m = Memory::default();
        *m.kept.borrow_mut() = Some(vec![1, 2, 3]);
        assert!(read(&m).unwrap_err().contains("3 bytes"));
    }

    #[test]
    fn no_store_is_an_error_not_a_missing_key() {
        let m = Memory { down: true, ..Default::default() };
        assert!(read(&m).unwrap_err().contains("no credential store"));
        assert!(create(&m, &[0; KEY_LEN]).is_err());
    }

    #[test]
    fn base64_is_the_standard_padded_alphabet() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(&[0xff; 3]), "////");
        assert_eq!(base64(&[0; KEY_LEN]).len(), 44);
    }
}
