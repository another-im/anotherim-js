//! The message store's device key on the desktop: 32 random bytes in the
//! platform's credential store, given to libtacky as the store's `device`
//! slot (`storage set_device_key`, `storage unlock -key`); libtacky keeps no
//! OS keyring of its own. Plain `std` behind [`Vault`], tested alone under
//! `make test-shell`; `src/device_keyring.rs` is the `keyring` crate behind
//! it and the page's commands in front.
//!
//! With the split vault this is K1, and on a split store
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

/// Keep `fresh` as the key, replacing any (only [`create_kept`] calls it,
/// after finding none), and read it back: a store that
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

/// The page's `device_key_create`: the
/// key this store's entry `own` keeps already, when it keeps one, else
/// `fresh`, kept and read back ([`create`]). A key is never written over
/// here; replacing a key is forgetting it first (`device_key_delete`, Start
/// over and a restored backup do), so a store that was keyed under it, and
/// the encryption a crash cut short, keep their key.
///
/// A kept entry that is no key (not 32 bytes: the empty item a Secret
/// Service leaves when it refused the write, issue #198) is written over
/// only when `plain`: the page says the store is still plaintext, so no
/// database is keyed under anything kept, and nothing [`create`] ever
/// handed on was other than 32 bytes. `healed` hears why. Otherwise it is
/// refused and left as it is.
pub fn create_kept(own: &dyn Vault, fresh: &[u8; KEY_LEN], plain: bool, healed: impl FnOnce(&str)) -> Result<Vec<u8>, String> {
    match read(own) {
        Ok(Some(kept)) => return Ok(kept),
        Ok(None) => {}
        Err(e) if plain && wrong_length(own) => healed(&format!("{e}; the store is plaintext, so a new key is written over it")),
        Err(e) => return Err(format!("{e}; it is not written over")),
    }
    create(own, fresh)?;
    Ok(fresh.to_vec())
}

/// Whether the entry keeps something that is not a key (as opposed to a
/// credential store that did not answer).
fn wrong_length(v: &dyn Vault) -> bool {
    matches!(v.get(), Ok(Some(bytes)) if bytes.len() != KEY_LEN)
}

/// The page's `device_key_read`: the key of this store's own entry, else
/// the first one kept under the names from before (`older`, in order: the
/// name 0.7.5-rc1 gave the store, then the one from before the scoping by
/// store), which a store encrypted before was keyed under.
pub fn read_scoped(own: &dyn Vault, older: &[&dyn Vault]) -> Result<Option<Vec<u8>>, String> {
    if let Some(k) = read(own)? {
        return Ok(Some(k));
    }
    for old in older {
        if let Some(k) = read(*old)? {
            return Ok(Some(k));
        }
    }
    Ok(None)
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
    fn a_kept_key_is_handed_back_never_written_over() {
        let m = Memory::default();
        assert_eq!(create_kept(&m, &[5; KEY_LEN], false, |_| {}), Ok(vec![5; KEY_LEN]));
        // Asked again (a second start, an encryption cut short): the same key, not a new one.
        assert_eq!(create_kept(&m, &[6; KEY_LEN], false, |_| {}), Ok(vec![5; KEY_LEN]));
        assert_eq!(read(&m), Ok(Some(vec![5; KEY_LEN])));
        // Replacing is forgetting first.
        m.delete().unwrap();
        assert_eq!(create_kept(&m, &[6; KEY_LEN], false, |_| {}), Ok(vec![6; KEY_LEN]));
        // Something kept that is no key: refused, and left as it is.
        *m.kept.borrow_mut() = Some(vec![9; 3]);
        assert!(create_kept(&m, &[7; KEY_LEN], false, |_| {}).unwrap_err().contains("not written over"));
        assert_eq!(*m.kept.borrow(), Some(vec![9; 3]));
        assert!(create_kept(&Memory { down: true, ..Default::default() }, &[1; KEY_LEN], true, |_| {}).is_err());
    }

    #[test]
    fn an_entry_that_is_no_key_is_written_over_only_on_a_plaintext_store() {
        // What ksecretd leaves after refusing the key as text (issue #198):
        // an item of 0 bytes; or anything else that is not 32 bytes.
        for left in [vec![], vec![9; 3], vec![1; KEY_LEN + 1]] {
            let m = Memory::default();
            *m.kept.borrow_mut() = Some(left.clone());
            let mut heard = String::new();
            // A store that may be keyed under it: refused, and left as it is.
            assert!(create_kept(&m, &[7; KEY_LEN], false, |w| heard = w.into()).unwrap_err().contains("not written over"));
            assert_eq!(*m.kept.borrow(), Some(left.clone()));
            assert!(heard.is_empty());
            // A plaintext store: a new key over it, kept and read back.
            assert_eq!(create_kept(&m, &[7; KEY_LEN], true, |w| heard = w.into()), Ok(vec![7; KEY_LEN]));
            assert_eq!(read(&m), Ok(Some(vec![7; KEY_LEN])));
            assert!(heard.contains(&format!("is {} bytes", left.len())) && heard.contains("plaintext"), "{heard}");
            // The next start: that key handed back, never another.
            assert_eq!(create_kept(&m, &[8; KEY_LEN], true, |_| panic!("nothing to heal")), Ok(vec![7; KEY_LEN]));
            assert_eq!(create_kept(&m, &[8; KEY_LEN], false, |_| panic!("nothing to heal")), Ok(vec![7; KEY_LEN]));
        }
    }

    #[test]
    fn a_key_or_a_store_that_does_not_answer_is_never_healed() {
        // A real key on a plaintext store (an encryption a crash cut short): handed back.
        let m = Memory::default();
        *m.kept.borrow_mut() = Some(vec![4; KEY_LEN]);
        assert_eq!(create_kept(&m, &[5; KEY_LEN], true, |_| panic!("a key is no reason")), Ok(vec![4; KEY_LEN]));
        assert_eq!(*m.kept.borrow(), Some(vec![4; KEY_LEN]));
        // No credential store: an error, nothing written.
        let down = Memory { down: true, ..Default::default() };
        assert!(create_kept(&down, &[5; KEY_LEN], true, |_| panic!("not a wrong length")).unwrap_err().contains("no credential store"));
        // The empty item, and the write over it refused again: an error, the item left.
        struct Refusing(RefCell<Vec<u8>>);
        impl Vault for Refusing {
            fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
                Ok(Some(self.0.borrow().clone()))
            }
            fn set(&self, _: &[u8]) -> Result<(), VaultError> {
                Err(VaultError::Failed("InvalidArgs".into()))
            }
            fn delete(&self) -> Result<(), VaultError> {
                Ok(())
            }
        }
        let r = Refusing(RefCell::new(Vec::new()));
        assert!(create_kept(&r, &[5; KEY_LEN], true, |_| {}).unwrap_err().contains("InvalidArgs"));
        assert!(r.0.borrow().is_empty());
        assert_eq!(r.delete(), Ok(()));
    }

    #[test]
    fn two_stores_side_by_side_keep_their_keys() {
        // The AppImage's store and the Flatpak's, one Secret Service: each its own entry.
        let (appimage, flatpak) = (Memory::default(), Memory::default());
        let a = create_kept(&appimage, &[0xa; KEY_LEN], true, |_| {}).unwrap();
        let f = create_kept(&flatpak, &[0xf; KEY_LEN], true, |_| {}).unwrap();
        assert_ne!(a, f);
        assert_eq!(read_scoped(&appimage, &[]), Ok(Some(a)));
        assert_eq!(read_scoped(&flatpak, &[]), Ok(Some(f)));
    }

    #[test]
    fn a_store_keyed_under_the_old_name_still_opens() {
        let (own, legacy) = (Memory::default(), Memory::default());
        *legacy.kept.borrow_mut() = Some(vec![0x1e; KEY_LEN]);
        assert_eq!(read_scoped(&own, &[&legacy]), Ok(Some(vec![0x1e; KEY_LEN])));
        // A second install beside it makes its own key under its own name; the old entry is left alone.
        let other = Memory::default();
        assert_eq!(create_kept(&other, &[2; KEY_LEN], true, |_| {}), Ok(vec![2; KEY_LEN]));
        assert_eq!(read_scoped(&own, &[&legacy]), Ok(Some(vec![0x1e; KEY_LEN])));
        assert_eq!(*legacy.kept.borrow(), Some(vec![0x1e; KEY_LEN]));
        // The store's own entry, once there (a new key after Start over), wins.
        create_kept(&own, &[3; KEY_LEN], true, |_| {}).unwrap();
        assert_eq!(read_scoped(&own, &[&legacy]), Ok(Some(vec![3; KEY_LEN])));
        // Neither: none.
        assert_eq!(read_scoped(&Memory::default(), &[&Memory::default(), &Memory::default()]), Ok(None));
    }

    #[test]
    fn a_store_keyed_by_rc1_still_opens_before_the_oldest_name() {
        // rc1's spelling-based name is read after
        // the store's own and before the names from before the scoping.
        let (own, rc1, legacy) = (Memory::default(), Memory::default(), Memory::default());
        *legacy.kept.borrow_mut() = Some(vec![0x1e; KEY_LEN]);
        assert_eq!(read_scoped(&own, &[&rc1, &legacy]), Ok(Some(vec![0x1e; KEY_LEN])));
        *rc1.kept.borrow_mut() = Some(vec![0xc1; KEY_LEN]);
        assert_eq!(read_scoped(&own, &[&rc1, &legacy]), Ok(Some(vec![0xc1; KEY_LEN])));
        create_kept(&own, &[3; KEY_LEN], true, |_| {}).unwrap();
        assert_eq!(read_scoped(&own, &[&rc1, &legacy]), Ok(Some(vec![3; KEY_LEN])));
        // Neither older one is written by any of it.
        assert_eq!(*rc1.kept.borrow(), Some(vec![0xc1; KEY_LEN]));
        assert_eq!(*legacy.kept.borrow(), Some(vec![0x1e; KEY_LEN]));
    }

    #[test]
    fn no_store_is_an_error_not_a_missing_key() {
        let m = Memory { down: true, ..Default::default() };
        assert!(read(&m).unwrap_err().contains("no credential store"));
        assert!(create(&m, &[0; KEY_LEN]).is_err());
    }
}
