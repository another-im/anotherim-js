//! What the credential store keeps, read once per process (else a Mac
//! asks for the keychain password again and again). On a Mac the `keyring` crate keeps its entries in the login
//! keychain, whose items carry an access list of the apps that may read them
//! unasked; every read by an app not on it puts up "another.im wants to
//! access key ... in your keychain", and "Allow" lets that one read through.
//! A start asked the same two entries eight times (`device_key_probe`, then
//! `device_key_read`, `presence_key_probe` twice over, `presence_key_read`
//! four times over). Here each entry is read once and kept for the process,
//! and a write or a removal through this process forgets what was kept, so
//! the next read is the keychain's again.
//!
//! What is kept: an entry's bytes when they are no secret worth a prompt of
//! their own -- K1 (device_key.rs: released without anybody by design, and
//! in libtacky's memory whenever the call tier is open), the presence key's
//! sealed blob and its marker (presence_keyring.rs) -- and that an entry is
//! absent (`KEEP_ABSENT`). An entry whose bytes are a secret (`secret`: the presence key
//! itself, in the plain fallback that hands it out only after the system's
//! prompt) keeps only its length, so the kind of key can be told without a
//! read and the key itself is read again at each unlock, never held here
//! across a lock. Failures are not kept: a "Deny", or a keychain still
//! locked, is asked again next time.
//!
//! Plain `std`, tested alone under `make test-shell`.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// What is known of one entry.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Seen {
    /// Nothing is kept under the name.
    Absent,
    /// These bytes, no secret.
    Kept(Vec<u8>),
    /// A secret of this many bytes, not held here.
    Secret(usize),
}

/// An entry's shape without its secret: what [`Cache::shape`] answers.
pub type Shape = Seen;

/// Overwrite bytes before they are dropped (as presence_key.rs `wipe`).
fn wipe(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        // SAFETY: `b` is a valid, aligned, exclusive reference into `bytes`.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// Whether an entry found absent is kept so. Not on Linux and the BSDs: a
/// Secret Service whose database is locked may answer "nothing there" as
/// well (KeePassXC), and once it is unlocked "Try again" must find the key.
/// No prompt is saved there either.
const KEEP_ABSENT: bool = !cfg!(all(unix, not(target_os = "macos"), not(target_os = "android")));

/// The entries seen by this process, by name.
pub struct Cache {
    /// `KEEP_ABSENT`, or as a test wants it.
    keep_absent: bool,
    seen: Mutex<HashMap<String, Seen>>,
    /// Reads that went to the credential store (the tests, the lock log).
    fetches: std::sync::atomic::AtomicU64,
}

impl Cache {
    pub fn new() -> Self {
        Self::keeping_absent(KEEP_ABSENT)
    }

    fn keeping_absent(keep_absent: bool) -> Self {
        Cache { keep_absent, seen: Mutex::default(), fetches: Default::default() }
    }

    fn known(&self, name: &str) -> Option<Seen> {
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).get(name).cloned()
    }

    fn note(&self, name: &str, seen: Seen) {
        if seen == Seen::Absent && !self.keep_absent {
            self.written(name);
            return;
        }
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).insert(name.to_owned(), seen);
    }

    fn fetch<E>(&self, fetch: impl FnOnce() -> Result<Option<Vec<u8>>, E>) -> Result<Option<Vec<u8>>, E> {
        self.fetches.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        fetch()
    }

    /// How many reads went to the credential store.
    pub fn fetches(&self) -> u64 {
        self.fetches.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The entry `name`: what is kept for it, else `fetch`ed and kept as
    /// [`Seen`] says (`secret` says which bytes are a secret). A secret is
    /// fetched at every call.
    pub fn read<E>(&self, name: &str, secret: impl Fn(&[u8]) -> bool, fetch: impl FnOnce() -> Result<Option<Vec<u8>>, E>) -> Result<Option<Vec<u8>>, E> {
        match self.known(name) {
            Some(Seen::Absent) => return Ok(None),
            Some(Seen::Kept(bytes)) => return Ok(Some(bytes)),
            Some(Seen::Secret(_)) | None => {}
        }
        let got = self.fetch(fetch)?;
        self.note(name, match &got {
            None => Seen::Absent,
            Some(b) if secret(b) => Seen::Secret(b.len()),
            Some(b) => Seen::Kept(b.clone()),
        });
        Ok(got)
    }

    /// The entry's shape: its bytes where they are no secret, else only its
    /// length; fetched once, a secret wiped as soon as it is measured.
    pub fn shape<E>(&self, name: &str, secret: impl Fn(&[u8]) -> bool, fetch: impl FnOnce() -> Result<Option<Vec<u8>>, E>) -> Result<Shape, E> {
        if let Some(seen) = self.known(name) {
            return Ok(seen);
        }
        let seen = match self.fetch(fetch)? {
            None => Seen::Absent,
            Some(mut b) if secret(&b) => {
                let n = b.len();
                wipe(&mut b);
                Seen::Secret(n)
            }
            Some(b) => Seen::Kept(b),
        };
        self.note(name, seen.clone());
        Ok(seen)
    }

    /// `name` was written through this process: forgotten, so the read back
    /// that checks the write is the credential store's own.
    pub fn written(&self, name: &str) {
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).remove(name);
    }

    /// `name` was removed through this process.
    pub fn removed(&self, name: &str) {
        self.note(name, Seen::Absent);
    }

    /// Everything forgotten, as in a new process (the tests).
    pub fn forget_all(&self) {
        self.seen.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// This process's cache: one per process, as the entries are.
pub fn global() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(Cache::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A credential store in memory that counts its reads.
    #[derive(Default)]
    struct Store {
        kept: RefCell<HashMap<String, Vec<u8>>>,
        reads: RefCell<u32>,
        deny: RefCell<bool>,
    }

    impl Store {
        fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
            *self.reads.borrow_mut() += 1;
            if *self.deny.borrow() {
                return Err("denied".into());
            }
            Ok(self.kept.borrow().get(name).cloned())
        }
    }

    fn never(_: &[u8]) -> bool {
        false
    }

    fn k2(b: &[u8]) -> bool {
        b.len() == 32
    }

    #[test]
    fn a_start_reads_each_entry_once() {
        // probe, read, probe again after a reload of the page: one keychain read.
        let (cache, store) = (Cache::keeping_absent(true), Store::default());
        store.kept.borrow_mut().insert("k1".into(), vec![1; 32]);
        for _ in 0..5 {
            assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(Some(vec![1; 32])));
        }
        assert_eq!(*store.reads.borrow(), 1);
        assert_eq!(cache.fetches(), 1);
        // Absent is kept too: the names from before are asked once.
        for _ in 0..3 {
            assert_eq!(cache.read("old", never, || store.get("old")), Ok(None));
        }
        assert_eq!(*store.reads.borrow(), 2);
    }

    #[test]
    fn a_locked_store_that_says_nothing_is_there_is_asked_again() {
        // KeePassXC locked: an empty answer, then the key once unlocked.
        let (cache, store) = (Cache::keeping_absent(false), Store::default());
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(None));
        assert_eq!(cache.shape("k2", k2, || store.get("k2")), Ok(Seen::Absent));
        store.kept.borrow_mut().insert("k1".into(), vec![1; 32]);
        store.kept.borrow_mut().insert("k2".into(), vec![7; 32]);
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(Some(vec![1; 32])));
        assert_eq!(cache.shape("k2", k2, || store.get("k2")), Ok(Seen::Secret(32)));
        assert_eq!(KEEP_ABSENT, cfg!(any(windows, target_os = "macos", target_os = "android")));
        // Found, it is read once as ever; removed here, it is gone.
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(Some(vec![1; 32])));
        assert_eq!(*store.reads.borrow(), 4);
        store.kept.borrow_mut().remove("k1");
        cache.removed("k1");
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(None));
    }

    #[test]
    fn a_refusal_is_asked_again() {
        let (cache, store) = (Cache::keeping_absent(true), Store::default());
        store.kept.borrow_mut().insert("k1".into(), vec![1; 32]);
        *store.deny.borrow_mut() = true;
        assert!(cache.read("k1", never, || store.get("k1")).is_err());
        *store.deny.borrow_mut() = false;
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(Some(vec![1; 32])));
        assert_eq!(*store.reads.borrow(), 2);
    }

    #[test]
    fn a_secret_is_never_held_only_its_length() {
        let (cache, store) = (Cache::keeping_absent(true), Store::default());
        store.kept.borrow_mut().insert("k2".into(), vec![7; 32]);
        // The kind of key is told from the length, once.
        assert_eq!(cache.shape("k2", k2, || store.get("k2")), Ok(Seen::Secret(32)));
        assert_eq!(cache.shape("k2", k2, || store.get("k2")), Ok(Seen::Secret(32)));
        assert_eq!(*store.reads.borrow(), 1);
        // The key itself is the store's at every unlock.
        assert_eq!(cache.read("k2", k2, || store.get("k2")), Ok(Some(vec![7; 32])));
        assert_eq!(cache.read("k2", k2, || store.get("k2")), Ok(Some(vec![7; 32])));
        assert_eq!(*store.reads.borrow(), 3);
        assert!(!format!("{:?}", cache.known("k2")).contains('7'));
        // A sealed blob or a marker is no secret: held.
        store.kept.borrow_mut().insert("blob".into(), b"keychain-acl".to_vec());
        assert_eq!(cache.shape("blob", k2, || store.get("blob")), Ok(Seen::Kept(b"keychain-acl".to_vec())));
        assert_eq!(cache.read("blob", k2, || store.get("blob")), Ok(Some(b"keychain-acl".to_vec())));
        assert_eq!(*store.reads.borrow(), 4);
    }

    #[test]
    fn a_write_or_a_removal_through_the_process_is_not_missed() {
        let (cache, store) = (Cache::keeping_absent(true), Store::default());
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(None));
        // device_key::create: set, then the read back is the store's own.
        store.kept.borrow_mut().insert("k1".into(), vec![2; 32]);
        cache.written("k1");
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(Some(vec![2; 32])));
        assert_eq!(*store.reads.borrow(), 2);
        store.kept.borrow_mut().remove("k1");
        cache.removed("k1");
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(None));
        assert_eq!(cache.shape("k1", never, || store.get("k1")), Ok(Seen::Absent));
        assert_eq!(*store.reads.borrow(), 2);
        // A new process asks again.
        cache.forget_all();
        assert_eq!(cache.read("k1", never, || store.get("k1")), Ok(None));
        assert_eq!(*store.reads.borrow(), 3);
    }

    #[test]
    fn the_process_has_one_cache() {
        assert!(std::ptr::eq(global(), global()));
    }
}
