//! The message store's device key on the desktop: 32 random bytes in the
//! platform's credential store, given to libtacky as the store's `device`
//! slot (`storage set_device_key`, `storage unlock -key`); libtacky keeps no
//! OS keyring of its own. Plain `std` behind [`Vault`], tested alone under
//! `make test-shell`; `src/device_keyring.rs` is the `keyring` crate behind
//! it and the page's commands in front.
//!
//! Since the split-vault design (2026-10-20) this is K1, and on a split store
//! it opens the call tier only: accounts.db, the credentials an incoming call
//! signs in with, so an app started hidden in the tray can still ring. It is
//! released without anybody on purpose. The messages (every `<jid>.aps`,
//! under the main tier's own key) open with K2, the presence key of
//! `src/presence_key.rs`, which the platform hands out only after Touch ID,
//! Windows Hello or the system's prompt. On an unsplit store (an install
//! from before, the web build) this key still opens everything, as before.

/// The key's length: what `storage set_device_key` and `unlock -key` take.
pub const KEY_LEN: usize = 32;

/// Why the credential store did not answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// No credential store: no Secret Service on the bus, the sandbox not let
    /// through, no keychain.
    Unavailable(String),
    /// The store is there but refused this request.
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
    fn get(&self) -> Result<Option<Vec<u8>>, VaultError>;
    fn set(&self, secret: &[u8]) -> Result<(), VaultError>;
    /// Nothing kept is not an error.
    fn delete(&self) -> Result<(), VaultError>;
}

/// Whether there is a credential store: a read answered, key or none.
pub fn probe(v: &dyn Vault) -> bool {
    !matches!(v.get(), Err(VaultError::Unavailable(_)))
}

/// Keep `fresh` as the key, replacing any, and read it back: a store that
/// gives back something else would leave a store nothing opens.
pub fn create(v: &dyn Vault, fresh: &[u8; KEY_LEN]) -> Result<(), String> {
    v.set(fresh).map_err(|e| e.to_string())?;
    match v.get().map_err(|e| e.to_string())? {
        Some(back) if back.as_slice() == fresh.as_slice() => Ok(()),
        Some(_) => Err("the credential store gave back another key than it was given".into()),
        None => Err("the credential store did not keep the key".into()),
    }
}

/// The key kept, or `None`; anything but 32 bytes is refused, not handed on.
pub fn read(v: &dyn Vault) -> Result<Option<Vec<u8>>, String> {
    match v.get().map_err(|e| e.to_string())? {
        Some(bytes) if bytes.len() != KEY_LEN => Err(format!("the kept key is {} bytes, not {KEY_LEN}", bytes.len())),
        kept => Ok(kept),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn a_store_that_keeps_but_cannot_read_back_is_refused() {
        struct WriteOnly;
        impl Vault for WriteOnly {
            fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
                Err(VaultError::Failed("locked again".into()))
            }
            fn set(&self, _: &[u8]) -> Result<(), VaultError> {
                Ok(())
            }
            fn delete(&self) -> Result<(), VaultError> {
                Ok(())
            }
        }
        assert!(create(&WriteOnly, &[1; KEY_LEN]).unwrap_err().contains("locked again"));
        assert_eq!(WriteOnly.delete(), Ok(()));
    }

    #[test]
    fn a_credential_store_that_keeps_nothing_is_refused() {
        struct Forgetful;
        impl Vault for Forgetful {
            fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
                Ok(None)
            }
            fn set(&self, _: &[u8]) -> Result<(), VaultError> {
                Ok(())
            }
            fn delete(&self) -> Result<(), VaultError> {
                Ok(())
            }
        }
        assert_eq!(create(&Forgetful, &[1; KEY_LEN]), Err("the credential store did not keep the key".into()));
        assert_eq!(Forgetful.delete(), Ok(()));
    }

    /// A credential store in memory; `down`: none; `mangle`: gives back another key.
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
    fn a_key_is_kept_read_back_and_replaced() {
        let m = Memory::default();
        assert_eq!(read(&m), Ok(None));
        create(&m, &[0xab; KEY_LEN]).unwrap();
        assert_eq!(read(&m), Ok(Some(vec![0xab; KEY_LEN])));
        create(&m, &[1; KEY_LEN]).unwrap();
        assert_eq!(read(&m), Ok(Some(vec![1; KEY_LEN])));
        m.delete().unwrap();
        assert_eq!(read(&m), Ok(None));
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
}
