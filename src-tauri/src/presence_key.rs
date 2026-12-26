//! The message store's presence key on the desktop, K2 of the split
//! vault: 32 bytes that open the store's main tier (every
//! `<jid>.aps`, under DEK_main, keyring `data.keys`) and that the platform
//! hands out only with the person in front of it. K1, the device key of
//! `src/device_key.rs`, stays what it was -- released without anybody, so a
//! call can reach an app that started hidden in the tray -- and since the
//! split it opens the call tier alone (accounts.db, the credentials a call
//! signs in with). The page asks for K2 once per start, when the storage gate
//! takes the store from `call` to `unlocked`, and the platform's own prompt is
//! what makes that the person's act rather than the app's:
//!
//! - macOS: a Secure Enclave P-256 key whose private half needs the user's
//!   presence (Touch ID or the login password) for every use; K2 is 32
//!   random bytes sealed to its public half (ECIES) and kept, sealed, in the
//!   Keychain entry beside K1. Only a Developer ID signed build may make an
//!   enclave key; an ad-hoc build falls back to a Keychain item with the same
//!   access control (`keychain-acl`), and then to the plain entry behind the
//!   LocalAuthentication prompt -- both reported as not hardware-enforced.
//! - Windows: Windows Hello's own key (KeyCredentialManager, in the TPM where
//!   there is one) signs a random challenge kept beside K1; its signature is
//!   deterministic for that challenge (RSA PKCS#1 v1.5), and K2 is HKDF of it
//!   ([`derive_k2`]). The stored challenge alone yields nothing; the
//!   signature needs the person's Hello gesture. The technique KeePassXC and
//!   Bitwarden use for the same problem.
//! - Linux: no such hardware a Flatpak or an AppImage can reach. K2 is 32
//!   random bytes in Secret Service, and the page says, in Preferences and on
//!   the gate, that the lock is a screen lock and not hardware.
//!
//! Plain `std` behind [`Presence`] and the three seams below it ([`Kept`],
//! [`Sealer`], [`Signer`]), so the rules -- what is kept where, what a lost
//! key reads as, how K2 is derived -- are tested alone under `make
//! test-shell`; `src/presence_keyring.rs` is the platforms behind the seams
//! and the page's commands in front. HMAC-SHA256 and HKDF are written out
//! here rather than taken from the `hkdf`/`sha2` crates the shell already
//! links, because this file has to build with `rustc --test` and nothing
//! else, as every module in SHELL_TEST_MODULES does; the RFC 4231 and RFC
//! 5869 vectors below hold it to the standard, and presence_keyring.rs's
//! cargo test checks it against the `hkdf` crate.
//!
//! A lost K2 (a Hello reset, a removed Keychain item, a new Mac, a reset
//! login keyring) is a lost store: a store encrypted by
//! default has no passphrase and no recovery key, so nothing else opens its
//! messages, and the gate can only offer to start over. The page says so
//! where encryption is explained (Preferences, the gate); the sealed backup
//! is the way to keep the data elsewhere. What the code can do is never lose
//! the key itself: [`create_kept`] does not write over a K2 that is kept, and
//! [`read_scoped`] still finds one kept under the names from before the
//! scoping by store.
//!
//! K2 in memory: every copy this side makes -- the
//! fresh bytes, what a credential store or the enclave hands back, a Hello
//! signature -- is overwritten with [`wipe`] once it has been used, where the
//! code holds it by value. What cannot be wiped is said here rather than
//! pretended: the base64 `String` the command hands to the page goes through
//! serde and Tauri's IPC buffers, which this file does not own, and the page
//! keeps its copy in a JavaScript string until the collector takes it; a
//! `[u8; 32]` returned by value is copied by the compiler where it likes.
//! The wipes narrow the window, they do not close it.

/// The key's length: what `storage unlock -mainKey` and `split -mainKey` take.
pub const KEY_LEN: usize = 32;

/// HKDF's salt for the Windows derivation; the version is in it, so a later
/// derivation can never yield the same K2 from the same signature.
pub const SALT: &[u8] = b"another.im presence key v1";

/// The first byte of a sealed blob: the format's version.
pub const BLOB_VERSION: u8 = 1;

/// Where K2 lives on this computer, in the words the page shows
/// (`presence_key_probe`'s `kind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Sealed to a Secure Enclave key that needs Touch ID or the password.
    SecureEnclave,
    /// A Keychain item whose access control asks for the user's presence:
    /// the OS enforces it, but no hardware holds the key.
    KeychainAcl,
    /// Derived from a Windows Hello signature over a stored challenge.
    WindowsHello,
    /// Plain bytes in the system's credential store.
    SecretService,
    /// Nowhere: no credential store answered.
    None,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::SecureEnclave => "secure-enclave",
            Kind::KeychainAcl => "keychain-acl",
            Kind::WindowsHello => "windows-hello",
            Kind::SecretService => "secret-service",
            Kind::None => "none",
        }
    }
}

/// `presence_key_probe`'s answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Probe {
    /// A presence key can be made and kept here.
    pub available: bool,
    /// Hardware enforces the person's presence (the enclave, the TPM-held
    /// Hello key); false is what the page's honest note is for.
    pub hardware: bool,
    pub kind: Kind,
}

impl Probe {
    pub const NONE: Probe = Probe { available: false, hardware: false, kind: Kind::None };
}

/// What a Mac says before anything is kept: where `create` is
/// going to land. The enclave when this build may make a key there
/// (`enclave`, a Developer ID build); else the keychain's access control
/// when a data-protection item can be added at all (`acl`, asked only
/// then), which an ad-hoc build cannot either (-34018, no application
/// identifier); else the plain entry behind the system prompt. Before,
/// an ad-hoc build said "keychain-acl" until `create` and "secret-service"
/// after it.
pub fn unkept_mac_probe(enclave: bool, acl: impl FnOnce() -> bool) -> Probe {
    if enclave {
        Probe { available: true, hardware: true, kind: Kind::SecureEnclave }
    } else if acl() {
        Probe { available: true, hardware: false, kind: Kind::KeychainAcl }
    } else {
        Probe { available: true, hardware: false, kind: Kind::SecretService }
    }
}

/// Why a presence key was not handed out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PresenceError {
    /// The person backed out of the prompt: not an error to show, the gate's
    /// Unlock button asks again.
    Cancelled,
    /// Nothing to ask: no credential store, no enclave, no Hello -- or not
    /// now (a remote session, Hello's PIN being reset, the TPM locked out
    /// after too many tries): the gate says try again, never start over.
    Unavailable(String),
    /// The platform refused or failed.
    Failed(String),
    /// The key that held K2 is gone for good (the enclave key removed, the
    /// Hello key reset): a read answers `None` for it, which the gate
    /// words as a lost key.
    Gone(String),
}

impl std::fmt::Display for PresenceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            // The page tells a cancel from a failure by this word.
            PresenceError::Cancelled => write!(f, "cancelled"),
            PresenceError::Unavailable(why) => write!(f, "no presence key here: {why}"),
            PresenceError::Failed(why) => write!(f, "the presence key failed: {why}"),
            PresenceError::Gone(why) => write!(f, "the presence key is gone: {why}"),
        }
    }
}

/// Overwrite secret bytes before they are dropped, in a way the optimiser
/// may not elide (volatile writes, then a fence). Plain `std`, as the rest of
/// this file; the `zeroize` crate does the same.
pub fn wipe(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        // SAFETY: `b` is a valid, aligned, exclusive reference into `bytes`.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// The page's four commands, whatever the platform.
pub trait Presence {
    fn probe(&self) -> Probe;
    /// Whether handing K2 out (or making it) puts the platform's prompt in
    /// front of the person: the enclave, the Keychain's access control, the
    /// LocalAuthentication gate, Windows Hello. False for the plain entry
    /// with no gate (Linux, Windows without Hello), where nobody is asked and
    /// the page must not let the app lock take the answer as the person's.
    fn prompts(&self) -> bool;
    /// A new K2 (replacing any), kept, and answered after the person's proof.
    fn create(&self, reason: &str) -> Result<[u8; KEY_LEN], PresenceError>;
    /// The kept K2 after the person's proof, or `None` when none is kept.
    fn read(&self, reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError>;
    /// Whether anything is kept for K2 (the entry, the sealed blob, the
    /// challenge, the marker), asked without a prompt.
    fn holds(&self) -> Result<bool, PresenceError>;
    /// Forget K2; nothing kept is not an error.
    fn delete(&self) -> Result<(), PresenceError>;
}

// -- the seams the platforms fill ----------------------------------------------------

/// One secret in the platform's credential store (the entry beside K1).
pub trait Kept {
    fn get(&self) -> Result<Option<Vec<u8>>, PresenceError>;
    fn set(&self, bytes: &[u8]) -> Result<(), PresenceError>;
    /// Nothing kept is not an error.
    fn delete(&self) -> Result<(), PresenceError>;
}

/// A key that seals to itself and opens only with the person (the enclave).
pub trait Sealer {
    fn available(&self) -> bool;
    /// A new sealing key, replacing any: a new K2 is never sealed to a key a
    /// stale copy of the old blob still opens with.
    fn renew(&self) -> Result<(), PresenceError>;
    fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, PresenceError>;
    /// Prompts.
    fn open(&self, sealed: &[u8], reason: &str) -> Result<Vec<u8>, PresenceError>;
    fn forget(&self) -> Result<(), PresenceError>;
}

/// A key that signs deterministically only with the person (Windows Hello).
pub trait Signer {
    /// `Err` when it could not be asked, `Ok(false)` when Hello is not set up.
    fn supported(&self) -> Result<bool, PresenceError>;
    /// Prompts. `create`: make the signing key when there is none (only
    /// [`Presence::create`] passes true); otherwise a missing key answers
    /// `Ok(None)` and nothing is made -- a read that made a new Hello key
    /// would sign to another K2 and read as a refused key rather than a
    /// lost one.
    fn sign(&self, challenge: &[u8], reason: &str, create: bool) -> Result<Option<Vec<u8>>, PresenceError>;
    fn forget(&self) -> Result<(), PresenceError>;
    /// Whether hardware holds the signing key: Hello's keys are the TPM's
    /// where the computer has one, software where it has none.
    fn hardware(&self) -> bool;
}

/// 32 bytes from the OS's CSPRNG, given by the caller so the tests can name them.
pub type Fresh<'a> = &'a dyn Fn() -> [u8; KEY_LEN];

fn exactly(bytes: &[u8]) -> Result<[u8; KEY_LEN], PresenceError> {
    bytes
        .try_into()
        .map_err(|_| PresenceError::Failed(format!("the kept presence key is {} bytes, not {KEY_LEN}", bytes.len())))
}

// -- the sealed blob -----------------------------------------------------------------

/// What is kept for a sealing platform: `v1 | iv | ct`. The enclave's ECIES
/// output carries its own ephemeral public key, from which its IV is
/// derived, so there the `iv | ct` part is that output as a whole; the
/// version byte is ours and says how to read the rest.
pub fn seal_blob(sealed: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + sealed.len());
    out.push(BLOB_VERSION);
    out.extend_from_slice(sealed);
    out
}

/// The `iv | ct` part of a kept blob; another version, or nothing after the
/// byte, is refused rather than handed to the enclave.
pub fn open_blob(blob: &[u8]) -> Result<&[u8], PresenceError> {
    match blob.split_first() {
        Some((&BLOB_VERSION, rest)) if !rest.is_empty() => Ok(rest),
        Some((&BLOB_VERSION, _)) => Err(PresenceError::Failed("the sealed presence key is empty".into())),
        Some((v, _)) => Err(PresenceError::Failed(format!("the sealed presence key is version {v}, not {BLOB_VERSION}"))),
        None => Err(PresenceError::Failed("the sealed presence key is empty".into())),
    }
}

// -- the three ways to keep K2 -------------------------------------------------------

/// K2 as plain bytes in the credential store, behind an optional prompt
/// (`gate`): Linux (no gate), the ACL'd Keychain item (the item's own
/// access control prompts; no gate), and macOS's last fallback (the plain
/// entry behind LocalAuthentication).
pub struct Plain<K, G> {
    pub kept: K,
    pub kind: Kind,
    pub gate: G,
    /// Whether reading it prompts: the gate does, or the item's own access
    /// control does (the ACL'd Keychain item, whose gate is a no-op). False
    /// for Linux's and Windows's plain entry.
    pub prompts: bool,
}

impl<K: Kept, G: Fn(&str) -> Result<(), PresenceError>> Presence for Plain<K, G> {
    fn probe(&self) -> Probe {
        match self.kept.get() {
            Err(PresenceError::Unavailable(_)) => Probe::NONE,
            _ => Probe { available: true, hardware: false, kind: self.kind },
        }
    }

    fn prompts(&self) -> bool {
        self.prompts
    }

    fn create(&self, reason: &str) -> Result<[u8; KEY_LEN], PresenceError> {
        (self.gate)(reason)?;
        let mut fresh = crate_fresh();
        let made = create_plain(&self.kept, &fresh);
        wipe(&mut fresh);
        made
    }

    fn read(&self, reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError> {
        // Read once: on the ACL'd
        // Keychain item every read is a Touch ID prompt, and reading it once
        // to see whether it is there and again after the gate asked twice.
        // Asked only when there is something to hand out: no prompt for a
        // key that is not there.
        let Some(mut bytes) = self.kept.get()? else { return Ok(None) };
        let gated = (self.gate)(reason);
        let key = gated.and_then(|()| exactly(&bytes));
        wipe(&mut bytes);
        key.map(Some)
    }

    fn holds(&self) -> Result<bool, PresenceError> {
        Ok(self.kept.get()?.map(|mut b| wipe(&mut b)).is_some())
    }

    fn delete(&self) -> Result<(), PresenceError> {
        self.kept.delete()
    }
}

/// Keep `fresh` and read it back, as device_key::create does for K1: a store
/// that gives back something else would leave a main tier nothing opens.
pub fn create_plain(kept: &dyn Kept, fresh: &[u8; KEY_LEN]) -> Result<[u8; KEY_LEN], PresenceError> {
    kept.set(fresh)?;
    match kept.get()? {
        Some(mut back) => {
            let same = back.as_slice() == fresh.as_slice();
            wipe(&mut back);
            if same {
                Ok(*fresh)
            } else {
                Err(PresenceError::Failed("the credential store gave back another presence key than it was given".into()))
            }
        }
        None => Err(PresenceError::Failed("the credential store did not keep the presence key".into())),
    }
}

/// K2 sealed by a [`Sealer`] and kept, sealed, in the credential store: the
/// Secure Enclave. Creating it opens the new blob once, which is both the
/// person's proof and the check that what was kept opens.
pub struct Sealed<K, S> {
    pub kept: K,
    pub sealer: S,
}

impl<K: Kept, S: Sealer> Sealed<K, S> {
    pub fn create_with(&self, reason: &str, fresh: &[u8; KEY_LEN]) -> Result<[u8; KEY_LEN], PresenceError> {
        if !self.sealer.available() {
            return Err(PresenceError::Unavailable("no Secure Enclave".into()));
        }
        self.sealer.renew()?;
        let blob = seal_blob(&self.sealer.seal(fresh)?);
        self.kept.set(&blob)?;
        let mut back = self.sealer.open(open_blob(&self.kept.get()?.unwrap_or_default())?, reason)?;
        let same = back.as_slice() == fresh.as_slice();
        wipe(&mut back);
        if !same {
            return Err(PresenceError::Failed("the sealed presence key did not open to itself".into()));
        }
        Ok(*fresh)
    }
}

impl<K: Kept, S: Sealer> Presence for Sealed<K, S> {
    fn probe(&self) -> Probe {
        if !self.sealer.available() || matches!(self.kept.get(), Err(PresenceError::Unavailable(_))) {
            return Probe::NONE;
        }
        Probe { available: true, hardware: true, kind: Kind::SecureEnclave }
    }

    fn prompts(&self) -> bool {
        true
    }

    fn create(&self, reason: &str) -> Result<[u8; KEY_LEN], PresenceError> {
        let mut fresh = crate_fresh();
        let made = self.create_with(reason, &fresh);
        wipe(&mut fresh);
        made
    }

    fn read(&self, reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError> {
        let Some(blob) = self.kept.get()? else { return Ok(None) };
        let mut opened = match self.sealer.open(open_blob(&blob)?, reason) {
            // The sealing key removed under its blob: a lost key, not a failure.
            Err(PresenceError::Gone(_)) => return Ok(None),
            other => other?,
        };
        let key = exactly(&opened);
        wipe(&mut opened);
        key.map(Some)
    }

    fn holds(&self) -> Result<bool, PresenceError> {
        Ok(self.kept.get()?.is_some())
    }

    fn delete(&self) -> Result<(), PresenceError> {
        self.kept.delete()?;
        self.sealer.forget()
    }
}

/// K2 derived from a [`Signer`]'s signature over a challenge kept in the
/// credential store: Windows Hello. A new K2 is a new challenge; the Hello
/// key stays (it is the person's, and other apps' keys are its siblings).
pub struct Signed<K, S> {
    pub kept: K,
    pub signer: S,
}

impl<K: Kept, S: Signer> Signed<K, S> {
    pub fn create_with(&self, reason: &str, challenge: &[u8; KEY_LEN]) -> Result<[u8; KEY_LEN], PresenceError> {
        if !self.signer.supported()? {
            return Err(PresenceError::Unavailable("Windows Hello is not set up".into()));
        }
        // Signed before the challenge is kept, so a cancel leaves the old
        // challenge, and the K2 the store's main slot was made with, as it was.
        let mut signature = self
            .signer
            .sign(challenge, reason, true)?
            .ok_or_else(|| PresenceError::Failed("Windows Hello made no key".into()))?;
        let kept = create_plain(&self.kept, challenge);
        let k2 = derive_k2(&signature, challenge);
        wipe(&mut signature);
        kept.map(|_| k2)
    }
}

impl<K: Kept, S: Signer> Presence for Signed<K, S> {
    fn probe(&self) -> Probe {
        let kept = match self.kept.get() {
            Err(PresenceError::Unavailable(_)) => return Probe::NONE,
            Ok(kept) => kept.is_some(),
            Err(_) => false,
        };
        // A challenge kept is a store split with Hello: Hello not answering
        // now (a remote session, its PIN being reset) is no reason for the
        // gate to read the key as gone and offer to start over; the Unlock
        // stays, and a read says what is wrong.
        match self.signer.supported() {
            Ok(true) => Probe { available: true, hardware: self.signer.hardware(), kind: Kind::WindowsHello },
            _ if kept => Probe { available: true, hardware: self.signer.hardware(), kind: Kind::WindowsHello },
            _ => Probe::NONE,
        }
    }

    fn prompts(&self) -> bool {
        true
    }

    fn create(&self, reason: &str) -> Result<[u8; KEY_LEN], PresenceError> {
        self.create_with(reason, &crate_fresh())
    }

    /// A challenge with no Hello key to sign it (Hello reset, the key
    /// removed) is no K2: `None`, so the gate says the key is gone (and asks
    /// for the passphrase where the messages still have one, which makes it
    /// again; a store with none can only start over).
    fn read(&self, reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError> {
        let Some(challenge) = self.kept.get()? else { return Ok(None) };
        let challenge = exactly(&challenge)?;
        let mut signature = match self.signer.sign(&challenge, reason, false) {
            Ok(Some(signature)) => signature,
            Ok(None) | Err(PresenceError::Gone(_)) => return Ok(None),
            Err(e) => return Err(e),
        };
        let k2 = derive_k2(&signature, &challenge);
        wipe(&mut signature);
        Ok(Some(k2))
    }

    fn holds(&self) -> Result<bool, PresenceError> {
        Ok(self.kept.get()?.is_some())
    }

    fn delete(&self) -> Result<(), PresenceError> {
        self.kept.delete()?;
        self.signer.forget()
    }
}

// -- one store's K2 ------------------------------

/// The page's `presence_key_create`: with `replace` false, the K2 this
/// store keeps already when it keeps one (read after the person's proof, as
/// a new one would be made after it), else a new one. Never written over a
/// kept K2 unless the page says it replaces it (the gate's repair after the
/// old one was gone or refused, `healPresence`): a store split before, and
/// a split a crash cut short, keep their key. A kept K2 that reads as gone
/// (a Hello key removed under its challenge) is made anew; one that fails
/// to read is refused, not replaced.
pub fn create_kept(own: &dyn Presence, reason: &str, replace: bool) -> Result<[u8; KEY_LEN], PresenceError> {
    if !replace && own.holds()? {
        if let Some(k) = own.read(reason)? {
            return Ok(k);
        }
    }
    own.create(reason)
}

/// The page's `presence_key_read`: this store's own K2 when anything is
/// kept for it, else the one kept under the names from before the scoping
/// by store (`older`, in order: the names 0.7.5-rc1 gave the store, then
/// the ones from before the scoping by store), which a store split before
/// was keyed under.
pub fn read_scoped(own: &dyn Presence, older: &[&dyn Presence], reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError> {
    if own.holds()? {
        return own.read(reason);
    }
    match held(older) {
        Some(old) => old.read(reason),
        None => Ok(None),
    }
}

/// The first of `older` that keeps a K2.
pub fn held<'a>(older: &[&'a dyn Presence]) -> Option<&'a dyn Presence> {
    older.iter().copied().find(|o| o.holds().unwrap_or(false))
}

/// The page's `presence_key_probe`: what this store keeps decides, else
/// what is kept under the old names, else what a new one would be.
pub fn probe_scoped(own: &dyn Presence, older: &[&dyn Presence]) -> Probe {
    if own.holds().unwrap_or(true) {
        return own.probe();
    }
    held(older).map_or_else(|| own.probe(), |old| old.probe())
}

/// Whether Windows Hello's keys are in hardware, from what the TPM Base
/// Services say (`Tbsi_GetDeviceInfo`'s result, the TPM's version and its
/// interface): Hello keeps its key pairs in a TPM 2.0 where there is one,
/// and in software where there is none (Microsoft's Passport key storage
/// provider falls back), so the Preferences' "hardware" is said only for
/// a real TPM 2.0 -- not for TPM 1.2, not for an emulator, not when the
/// call failed.
pub fn hello_in_hardware(rc: u32, tpm_version: u32, interface: u32) -> bool {
    const TBS_SUCCESS: u32 = 0;
    const TPM_VERSION_20: u32 = 2;
    const TPM_IFTYPE_EMULATOR: u32 = 4;
    rc == TBS_SUCCESS && tpm_version == TPM_VERSION_20 && interface != TPM_IFTYPE_EMULATOR
}

/// Whether to bring Windows Hello's dialog to the front now, while its
/// request waits (presence_keyring.rs `forward`): a dialog there that was
/// not brought forward yet (the second of enrolment's two is a new one),
/// or the one brought forward that one of the app's own windows has since
/// covered. Never when another program is in front: the person went there.
pub fn front_dialog(dialog: Option<isize>, fronted: Option<isize>, ours_in_front: bool) -> bool {
    match dialog {
        Some(d) => Some(d) != fronted || ours_in_front,
        None => false,
    }
}

/// The reason LocalAuthentication's prompt shows: `reason`, or a default
/// for an empty or blank one, which `evaluatePolicy` refuses outright --
/// with an Objective-C exception that would unwind through Rust frames and
/// abort (B3-L4: the page may send `""`).
pub fn la_reason(reason: &str) -> &str {
    if reason.trim().is_empty() { "open your messages" } else { reason }
}

/// How Windows keeps a store's K2 (presence_keyring.rs `platform`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsKeep {
    /// The plain Credential Manager entry: Hello not set up.
    Plain,
    /// Windows Hello's signature over the kept challenge.
    Hello,
}

/// How many times Hello's `IsSupportedAsync` is asked before the shell
/// gives up for now ([windows_keep]).
pub const HELLO_TRIES: u32 = 3;

/// What already holds a K2 decides; with none, Hello where it is set up.
/// Hello's own answer is asked up to [HELLO_TRIES] times, `pause` between
/// (an error there is often passing: a remote session starting, the
/// service waking), and one that never comes is an error, not "no Hello":
/// falling back to the plain entry then would keep the store's K2 there,
/// unprompted, for good. A plain K2 kept already stays plain for reading;
/// `moving` (B3-L2: a K2 made because Hello was not set up when the store
/// was split, made again now that it is) asks Hello as for none, so the new
/// K2 goes under Hello while the plain one stays the one read until the
/// store has taken the new one (presence_keyring.rs `presence_key_moved`).
pub fn windows_keep(
    plain_kept: bool,
    challenge_kept: bool,
    moving: bool,
    supported: &mut dyn FnMut() -> Result<bool, PresenceError>,
    pause: &dyn Fn(),
) -> Result<WindowsKeep, PresenceError> {
    if plain_kept && !moving {
        return Ok(WindowsKeep::Plain);
    }
    if challenge_kept && !plain_kept {
        return Ok(WindowsKeep::Hello);
    }
    let mut last = PresenceError::Unavailable("Windows Hello did not answer".into());
    for i in 0..HELLO_TRIES {
        if i > 0 {
            pause();
        }
        match supported() {
            Ok(true) => return Ok(WindowsKeep::Hello),
            Ok(false) => return Ok(WindowsKeep::Plain),
            Err(e) => last = e,
        }
    }
    Err(PresenceError::Unavailable(format!("Windows Hello did not say whether it is set up: {last}")))
}

/// The CSPRNG the platform arms give: set once by presence_keyring.rs; the
/// tests call the `create_with` forms with named bytes instead.
#[cfg(not(test))]
static FRESH: std::sync::OnceLock<fn() -> [u8; KEY_LEN]> = std::sync::OnceLock::new();

// Each test's own: this module's tests name fixed bytes in the process where
// the app's (app_tests.rs) have presence_keyring.rs name the real source.
#[cfg(test)]
thread_local! {
    static FRESH: std::cell::Cell<Option<fn() -> [u8; KEY_LEN]>> = const { std::cell::Cell::new(None) };
}

/// Name the CSPRNG `create` draws K2 from (presence_keyring.rs, at first use).
pub fn set_fresh(f: fn() -> [u8; KEY_LEN]) {
    #[cfg(not(test))]
    let _ = FRESH.set(f);
    #[cfg(test)]
    FRESH.set(Some(f));
}

fn crate_fresh() -> [u8; KEY_LEN] {
    #[cfg(not(test))]
    let f = FRESH.get().copied();
    #[cfg(test)]
    let f = FRESH.get();
    (f.expect("presence_key: no CSPRNG named (set_fresh)"))()
}

// -- K2 from a Windows Hello signature -----------------------------------------------

/// `K2 = HKDF-SHA256(ikm = signature, salt = SALT, info = challenge, L = 32)`.
pub fn derive_k2(signature: &[u8], challenge: &[u8]) -> [u8; KEY_LEN] {
    let mut out = [0u8; KEY_LEN];
    hkdf_sha256(SALT, signature, challenge, &mut out);
    out
}

/// RFC 5869 extract-then-expand; `out` at most 255 * 32 bytes.
pub fn hkdf_sha256(salt: &[u8], ikm: &[u8], info: &[u8], out: &mut [u8]) {
    assert!(out.len() <= 255 * 32, "HKDF output too long");
    let prk = hmac_sha256(salt, ikm);
    let mut t: Vec<u8> = Vec::new();
    let mut done = 0;
    let mut n = 1u8;
    while done < out.len() {
        let mut msg = t.clone();
        msg.extend_from_slice(info);
        msg.push(n);
        let block = hmac_sha256(&prk, &msg);
        let take = (out.len() - done).min(32);
        out[done..done + take].copy_from_slice(&block[..take]);
        done += take;
        t = block.to_vec();
        n = n.wrapping_add(1);
    }
}

/// RFC 2104 over SHA-256.
pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&sha256(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend(k.iter().map(|b| b ^ 0x36));
    inner.extend_from_slice(msg);
    let mut outer = Vec::with_capacity(96);
    outer.extend(k.iter().map(|b| b ^ 0x5c));
    outer.extend_from_slice(&sha256(&inner));
    sha256(&outer)
}

/// FIPS 180-4 SHA-256.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
        0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
        0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
        0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
        0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
        0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *x = x.wrapping_add(y);
        }
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// The kept bytes in memory, for the tests here and for anything that wants
/// a presence key without a platform. `down`: no credential store.
#[derive(Default)]
pub struct Memory {
    pub kept: std::cell::RefCell<Option<Vec<u8>>>,
    pub down: bool,
}

impl Kept for Memory {
    fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
        if self.down {
            return Err(PresenceError::Unavailable("no Secret Service".into()));
        }
        Ok(self.kept.borrow().clone())
    }
    fn set(&self, bytes: &[u8]) -> Result<(), PresenceError> {
        if self.down {
            return Err(PresenceError::Unavailable("no Secret Service".into()));
        }
        *self.kept.borrow_mut() = Some(bytes.to_vec());
        Ok(())
    }
    fn delete(&self) -> Result<(), PresenceError> {
        *self.kept.borrow_mut() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_is_hardware_only_on_a_real_tpm_2() {
        assert!(hello_in_hardware(0, 2, 3), "TPM 2.0, hardware interface");
        assert!(hello_in_hardware(0, 2, 2), "TPM 2.0, another real interface");
        assert!(!hello_in_hardware(0, 2, 4), "an emulator");
        assert!(!hello_in_hardware(0, 1, 1), "TPM 1.2");
        assert!(!hello_in_hardware(0x8028_400F, 0, 0), "TBS_E_TPM_NOT_FOUND");
    }

    #[test]
    fn hellos_dialog_is_kept_in_front_until_it_answers_but_never_taken_from_another_program() {
        assert!(!front_dialog(None, None, true), "no dialog yet");
        assert!(front_dialog(Some(7), None, false), "a dialog not brought forward yet");
        assert!(!front_dialog(Some(7), Some(7), false), "in front, or the person went elsewhere");
        assert!(front_dialog(Some(7), Some(7), true), "one of the app's windows covered it");
        assert!(front_dialog(Some(9), Some(7), false), "enrolment's second dialog");
    }
    use std::cell::{Cell, RefCell};

    /// A credential store that takes a key and keeps nothing.
    struct Forgetful;

    impl Kept for Forgetful {
        fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
            Ok(None)
        }
        fn set(&self, _: &[u8]) -> Result<(), PresenceError> {
            Ok(())
        }
        fn delete(&self) -> Result<(), PresenceError> {
            Ok(())
        }
    }

    #[test]
    fn a_mac_with_nothing_kept_says_where_create_will_land() {
        let asked = std::cell::Cell::new(false);
        let p = unkept_mac_probe(true, || {
            asked.set(true);
            true
        });
        assert_eq!((p.kind, p.hardware), (Kind::SecureEnclave, true));
        assert!(!asked.get(), "the keychain is not asked when the enclave answers");
        assert_eq!(unkept_mac_probe(false, || true).kind, Kind::KeychainAcl);
        let adhoc = unkept_mac_probe(false, || false);
        assert_eq!((adhoc.kind, adhoc.hardware, adhoc.available), (Kind::SecretService, false, true));
    }

    #[test]
    fn a_credential_store_that_keeps_nothing_is_refused_and_one_that_is_down_takes_nothing() {
        let e = create_plain(&Forgetful, &[3; KEY_LEN]).unwrap_err();
        assert!(e.to_string().contains("did not keep"), "{e}");
        assert_eq!(Forgetful.delete(), Ok(()));
        let down = Memory { down: true, ..Default::default() };
        assert!(matches!(down.set(&[1; KEY_LEN]), Err(PresenceError::Unavailable(_))));
    }

    #[test]
    fn the_enclave_makes_a_fresh_key_and_refuses_one_that_does_not_open_to_itself() {
        set_fresh(|| [5; KEY_LEN]);
        let s = Sealed { kept: Memory::default(), sealer: Enclave::default() };
        let k = s.create("Protect").unwrap();
        assert_eq!(s.read("Unlock"), Ok(Some(k)));
        let liar = Sealed { kept: Memory::default(), sealer: Enclave { lie: true, ..Default::default() } };
        assert!(liar.create("Protect").unwrap_err().to_string().contains("did not open to itself"));
        liar.delete().unwrap();
    }

    #[test]
    fn hello_makes_a_fresh_challenge_forgets_it_and_is_none_when_the_store_is_down() {
        set_fresh(|| [5; KEY_LEN]);
        let h = hello(true);
        let k = h.create("Protect").unwrap();
        let challenge = h.kept.get().unwrap().unwrap();
        assert_eq!(k, derive_k2(&sha256(&challenge).repeat(8), &challenge));
        h.delete().unwrap();
        assert_eq!(h.kept.get(), Ok(None));
        assert_eq!(h.read("Unlock"), Ok(None));
        let down = Signed { kept: Memory { down: true, ..Default::default() }, signer: hello(true).signer };
        assert_eq!(down.probe(), Probe::NONE);
        // The test stores' other halves.
        let counted = Counted(Memory::default(), Cell::new(0));
        counted.set(&[1; KEY_LEN]).unwrap();
        assert_eq!(counted.get(), Ok(Some(vec![1; KEY_LEN])));
        counted.delete().unwrap();
        assert_eq!((counted.get(), counted.1.get()), (Ok(None), 2));
    }

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn sha256_and_hmac_meet_their_standards() {
        assert_eq!(sha256(b"abc").to_vec(), hex("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
        assert_eq!(sha256(b"").to_vec(), hex("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"));
        // Two blocks of padding.
        assert_eq!(
            sha256(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq").to_vec(),
            hex("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
        );
        // RFC 4231 test cases 1 and 6 (a key longer than the block).
        assert_eq!(
            hmac_sha256(&[0x0b; 20], b"Hi There").to_vec(),
            hex("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7")
        );
        assert_eq!(
            hmac_sha256(&[0xaa; 131], b"Test Using Larger Than Block-Size Key - Hash Key First").to_vec(),
            hex("60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54")
        );
    }

    #[test]
    fn hkdf_meets_rfc_5869() {
        // Test case 1.
        let mut okm = [0u8; 42];
        hkdf_sha256(&hex("000102030405060708090a0b0c"), &[0x0b; 22], &hex("f0f1f2f3f4f5f6f7f8f9"), &mut okm);
        assert_eq!(
            okm.to_vec(),
            hex("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865")
        );
        // Test case 3: no salt, no info.
        let mut okm = [0u8; 42];
        hkdf_sha256(&[], &[0x0b; 22], &[], &mut okm);
        assert_eq!(
            okm.to_vec(),
            hex("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8")
        );
    }

    #[test]
    fn the_windows_k2_is_stable_for_one_signature_and_changes_with_either_input() {
        let sig = [7u8; 256];
        let challenge = [9u8; KEY_LEN];
        let k2 = derive_k2(&sig, &challenge);
        assert_eq!(k2, derive_k2(&sig, &challenge));
        let mut expect = [0u8; KEY_LEN];
        hkdf_sha256(b"another.im presence key v1", &sig, &challenge, &mut expect);
        assert_eq!(k2, expect);
        assert_ne!(k2, derive_k2(&[8u8; 256], &challenge));
        assert_ne!(k2, derive_k2(&sig, &[1u8; KEY_LEN]));
    }

    #[test]
    fn a_blob_carries_its_version_and_another_is_refused() {
        let blob = seal_blob(b"sealed");
        assert_eq!(blob[0], 1);
        assert_eq!(open_blob(&blob).unwrap(), b"sealed");
        assert!(matches!(open_blob(&[2, 1, 2]), Err(PresenceError::Failed(why)) if why.contains("version 2")));
        assert!(open_blob(&[1]).is_err());
        assert!(open_blob(&[]).is_err());
    }

    #[test]
    fn kinds_have_the_pages_words() {
        let words: Vec<_> = [Kind::SecureEnclave, Kind::KeychainAcl, Kind::WindowsHello, Kind::SecretService, Kind::None]
            .iter()
            .map(|k| k.as_str())
            .collect();
        assert_eq!(words, ["secure-enclave", "keychain-acl", "windows-hello", "secret-service", "none"]);
        assert_eq!(PresenceError::Cancelled.to_string(), "cancelled");
    }

    // -- Plain: Linux, and macOS's fallbacks -----------------------------------------

    fn no_gate(_: &str) -> Result<(), PresenceError> {
        Ok(())
    }

    #[test]
    fn plain_keeps_reads_and_forgets_without_a_prompt_and_says_it_is_not_hardware() {
        set_fresh(|| [5; KEY_LEN]);
        let p = Plain { kept: Memory::default(), kind: Kind::SecretService, gate: no_gate, prompts: false };
        assert_eq!(p.probe(), Probe { available: true, hardware: false, kind: Kind::SecretService });
        assert_eq!(p.read("r"), Ok(None));
        let k = create_plain(&p.kept, &[0xab; KEY_LEN]).unwrap();
        assert_eq!(p.read("r"), Ok(Some(k)));
        p.delete().unwrap();
        assert_eq!(p.read("r"), Ok(None));
        let down = Plain { kept: Memory { down: true, ..Default::default() }, kind: Kind::SecretService, gate: no_gate, prompts: false };
        assert_eq!(down.probe(), Probe::NONE);
        assert!(matches!(down.read("r"), Err(PresenceError::Unavailable(_))));
    }

    #[test]
    fn plain_behind_a_gate_asks_only_when_there_is_a_key_and_a_cancel_hands_nothing_out() {
        set_fresh(|| [5; KEY_LEN]);
        let asked = RefCell::new(Vec::<String>::new());
        let answer = Cell::new(true);
        let gate = |reason: &str| {
            asked.borrow_mut().push(reason.to_string());
            if answer.get() { Ok(()) } else { Err(PresenceError::Cancelled) }
        };
        let p = Plain { kept: Memory::default(), kind: Kind::KeychainAcl, gate, prompts: true };
        assert_eq!(p.read("Unlock"), Ok(None));
        assert!(asked.borrow().is_empty());
        let k = p.create("Protect").unwrap();
        assert_eq!(k, [5; KEY_LEN]);
        answer.set(false);
        assert_eq!(p.read("Unlock"), Err(PresenceError::Cancelled));
        answer.set(true);
        assert_eq!(p.read("Unlock"), Ok(Some(k)));
        assert_eq!(*asked.borrow(), ["Protect", "Unlock", "Unlock"]);
    }

    #[test]
    fn a_credential_store_that_gives_back_another_key_is_refused() {
        struct Mangle(Memory);
        impl Kept for Mangle {
            fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
                Ok(self.0.get()?.map(|mut v| {
                    v[0] ^= 1;
                    v
                }))
            }
            fn set(&self, b: &[u8]) -> Result<(), PresenceError> {
                self.0.set(b)
            }
            fn delete(&self) -> Result<(), PresenceError> {
                self.0.delete()
            }
        }
        let mangle = Mangle(Memory::default());
        let e = create_plain(&mangle, &[3; KEY_LEN]).unwrap_err();
        assert!(e.to_string().contains("another presence key"));
        mangle.delete().unwrap();
        assert_eq!(mangle.0.get(), Ok(None));
    }

    #[test]
    fn a_kept_key_of_the_wrong_length_is_not_handed_on() {
        let p = Plain { kept: Memory::default(), kind: Kind::SecretService, gate: no_gate, prompts: false };
        p.kept.set(&[1, 2, 3]).unwrap();
        assert!(p.read("r").unwrap_err().to_string().contains("3 bytes"));
    }

    // -- Sealed: the Secure Enclave ---------------------------------------------------

    /// An "enclave" that XORs with its key; `open` counts the prompts and
    /// answers `cancel` when told.
    #[derive(Default)]
    struct Enclave {
        key: Cell<u8>,
        absent: bool,
        prompts: Cell<u32>,
        cancel: Cell<bool>,
        /// Opens to something else than it sealed.
        lie: bool,
        /// The sealing key removed under its blob.
        gone: Cell<bool>,
    }

    impl Sealer for Enclave {
        fn available(&self) -> bool {
            !self.absent
        }
        fn renew(&self) -> Result<(), PresenceError> {
            self.key.set(self.key.get().wrapping_add(0x11));
            Ok(())
        }
        fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, PresenceError> {
            Ok(plain.iter().map(|b| b ^ self.key.get()).collect())
        }
        fn open(&self, sealed: &[u8], _reason: &str) -> Result<Vec<u8>, PresenceError> {
            self.prompts.set(self.prompts.get() + 1);
            if self.cancel.get() {
                return Err(PresenceError::Cancelled);
            }
            if self.gone.get() {
                return Err(PresenceError::Gone("the Secure Enclave key is gone".into()));
            }
            let lie = u8::from(self.lie);
            Ok(sealed.iter().map(|b| b ^ self.key.get() ^ lie).collect())
        }
        fn forget(&self) -> Result<(), PresenceError> {
            self.key.set(0);
            Ok(())
        }
    }

    #[test]
    fn the_enclave_seals_a_new_key_to_a_new_enclave_key_and_opens_it_once_to_check() {
        let s = Sealed { kept: Memory::default(), sealer: Enclave::default() };
        assert_eq!(s.probe(), Probe { available: true, hardware: true, kind: Kind::SecureEnclave });
        assert_eq!(s.read("r"), Ok(None));
        let k = s.create_with("Protect", &[0x42; KEY_LEN]).unwrap();
        assert_eq!(s.sealer.prompts.get(), 1);
        // What is kept is the versioned blob, not the key.
        let kept = s.kept.get().unwrap().unwrap();
        assert_eq!(kept[0], BLOB_VERSION);
        assert_ne!(&kept[1..], &k[..]);
        assert_eq!(s.read("Unlock"), Ok(Some(k)));
        assert_eq!(s.sealer.prompts.get(), 2);
        s.sealer.cancel.set(true);
        assert_eq!(s.read("Unlock"), Err(PresenceError::Cancelled));
        s.delete().unwrap();
        assert_eq!(s.read("Unlock"), Ok(None));
    }

    #[test]
    fn no_enclave_is_unavailable_not_a_failure() {
        let s = Sealed { kept: Memory::default(), sealer: Enclave { absent: true, ..Default::default() } };
        assert_eq!(s.probe(), Probe::NONE);
        assert!(matches!(s.create_with("r", &[1; KEY_LEN]), Err(PresenceError::Unavailable(_))));
    }

    // -- Signed: Windows Hello ---------------------------------------------------------

    struct Hello {
        set_up: bool,
        /// What IsSupportedAsync answers instead of `set_up`, while set.
        answer: RefCell<Option<Result<bool, PresenceError>>>,
        /// Hello's keys in a TPM.
        tpm: bool,
        /// What a sign answers instead, while set (Hello down, a lockout).
        refuse: RefCell<Option<PresenceError>>,
        cancel: Cell<bool>,
        /// No Hello key (a reset): made again only when `create` asks.
        gone: Cell<bool>,
        signed: RefCell<Vec<Vec<u8>>>,
    }

    impl Signer for Hello {
        fn supported(&self) -> Result<bool, PresenceError> {
            self.answer.borrow().clone().unwrap_or(Ok(self.set_up))
        }
        fn sign(&self, challenge: &[u8], _reason: &str, create: bool) -> Result<Option<Vec<u8>>, PresenceError> {
            if self.cancel.get() {
                return Err(PresenceError::Cancelled);
            }
            if let Some(e) = self.refuse.borrow().clone() {
                return Err(e);
            }
            if self.gone.get() {
                if !create {
                    return Ok(None);
                }
                self.gone.set(false);
            }
            self.signed.borrow_mut().push(challenge.to_vec());
            // Deterministic, as RSA PKCS#1 v1.5 is.
            Ok(Some(sha256(challenge).repeat(8)))
        }
        fn forget(&self) -> Result<(), PresenceError> {
            Ok(())
        }
        fn hardware(&self) -> bool {
            self.tpm
        }
    }

    fn hello(set_up: bool) -> Signed<Memory, Hello> {
        Signed {
            kept: Memory::default(),
            signer: Hello {
                set_up,
                answer: RefCell::new(None),
                tpm: true,
                refuse: RefCell::new(None),
                cancel: Cell::new(false),
                gone: Cell::new(false),
                signed: RefCell::new(vec![]),
            },
        }
    }

    #[test]
    fn hello_derives_the_same_k2_each_time_from_the_kept_challenge() {
        let h = hello(true);
        assert_eq!(h.probe(), Probe { available: true, hardware: true, kind: Kind::WindowsHello });
        assert_eq!(h.read("r"), Ok(None));
        let k = h.create_with("Protect", &[0x24; KEY_LEN]).unwrap();
        assert_eq!(k, derive_k2(&sha256(&[0x24; KEY_LEN]).repeat(8), &[0x24; KEY_LEN]));
        assert_eq!(h.kept.get().unwrap(), Some(vec![0x24; KEY_LEN]));
        assert_eq!(h.read("Unlock"), Ok(Some(k)));
        assert_eq!(h.read("Unlock"), Ok(Some(k)));
        assert_eq!(h.signer.signed.borrow().len(), 3);
    }

    #[test]
    fn a_cancelled_hello_create_keeps_the_old_challenge() {
        let h = hello(true);
        let old = h.create_with("Protect", &[1; KEY_LEN]).unwrap();
        h.signer.cancel.set(true);
        assert_eq!(h.create_with("Protect", &[2; KEY_LEN]), Err(PresenceError::Cancelled));
        h.signer.cancel.set(false);
        assert_eq!(h.read("Unlock"), Ok(Some(old)));
    }

    #[test]
    fn a_hello_key_gone_reads_as_no_key_and_is_made_again_only_by_create() {
        let h = hello(true);
        h.create_with("Protect", &[3; KEY_LEN]).unwrap();
        h.signer.gone.set(true);
        // The read neither makes a Hello key nor signs: the gate hears "gone".
        assert_eq!(h.read("Unlock"), Ok(None));
        assert!(h.signer.gone.get());
        assert_eq!(h.signer.signed.borrow().len(), 1);
        // The re-creation after a passphrase unlock does make one.
        let k = h.create_with("Protect", &[4; KEY_LEN]).unwrap();
        assert!(!h.signer.gone.get());
        assert_eq!(h.read("Unlock"), Ok(Some(k)));
        assert!(h.prompts());
    }

    // -- one store's K2 ---------------------------

    fn linux() -> Plain<Memory, fn(&str) -> Result<(), PresenceError>> {
        Plain { kept: Memory::default(), kind: Kind::SecretService, gate: no_gate, prompts: false }
    }

    #[test]
    fn a_kept_k2_is_handed_back_and_written_over_only_when_replaced() {
        set_fresh(|| [5; KEY_LEN]);
        let p = linux();
        assert_eq!(create_kept(&p, "r", false), Ok([5; KEY_LEN]));
        // A K2 kept (a split before, a split a crash cut short): handed back, not replaced.
        p.kept.set(&[7; KEY_LEN]).unwrap();
        assert_eq!(create_kept(&p, "r", false), Ok([7; KEY_LEN]));
        assert_eq!(p.kept.get().unwrap(), Some(vec![7; KEY_LEN]));
        // The gate's repair says it replaces it.
        assert_eq!(create_kept(&p, "r", true), Ok([5; KEY_LEN]));
        // Something kept that is no K2: refused, left as it was.
        p.kept.set(&[1; 3]).unwrap();
        assert!(create_kept(&p, "r", false).is_err());
        assert_eq!(p.kept.get().unwrap(), Some(vec![1; 3]));
    }

    #[test]
    fn a_kept_k2_that_cannot_be_read_now_is_not_replaced() {
        let h = hello(true);
        let k = h.create_with("Protect", &[8; KEY_LEN]).unwrap();
        h.signer.cancel.set(true);
        assert_eq!(create_kept(&h, "r", false), Err(PresenceError::Cancelled));
        h.signer.cancel.set(false);
        assert_eq!(h.read("r"), Ok(Some(k)));
        assert_eq!(create_kept(&h, "r", false), Ok(k));
        // A Hello key gone under its challenge is no K2: made anew.
        h.signer.gone.set(true);
        set_fresh(|| [5; KEY_LEN]);
        let again = create_kept(&h, "r", false).unwrap();
        assert_ne!(again, k);
        assert_eq!(h.read("r"), Ok(Some(again)));
    }

    #[test]
    fn two_stores_side_by_side_keep_their_k2() {
        set_fresh(|| [5; KEY_LEN]);
        let (appimage, flatpak) = (linux(), linux());
        appimage.kept.set(&[0xa; KEY_LEN]).unwrap();
        // The second install's first start: its own entry, the first one's untouched.
        assert_eq!(create_kept(&flatpak, "r", false), Ok([5; KEY_LEN]));
        assert_eq!(read_scoped(&appimage, &[], "r"), Ok(Some([0xa; KEY_LEN])));
        assert_eq!(read_scoped(&flatpak, &[], "r"), Ok(Some([5; KEY_LEN])));
    }

    #[test]
    fn a_store_split_under_the_old_names_still_opens() {
        set_fresh(|| [5; KEY_LEN]);
        let (own, legacy) = (linux(), linux());
        legacy.kept.set(&[0x1e; KEY_LEN]).unwrap();
        assert_eq!(read_scoped(&own, &[&legacy], "r"), Ok(Some([0x1e; KEY_LEN])));
        assert_eq!(probe_scoped(&own, &[&legacy]), legacy.probe());
        // Its own K2, once made, is the one read; the old entry stays as it was.
        create_kept(&own, "r", false).unwrap();
        assert_eq!(read_scoped(&own, &[&legacy], "r"), Ok(Some([5; KEY_LEN])));
        assert_eq!(legacy.kept.get().unwrap(), Some(vec![0x1e; KEY_LEN]));
        // Neither keeps one: none, and no old K2 for a store that has its own challenge.
        assert_eq!(read_scoped(&linux(), &[&linux()], "r"), Ok(None));
        let h = hello(true);
        h.create_with("Protect", &[3; KEY_LEN]).unwrap();
        h.signer.gone.set(true);
        assert_eq!(read_scoped(&h, &[&legacy], "r"), Ok(None));
    }

    #[test]
    fn a_store_split_by_rc1_still_opens_before_the_oldest_names() {
        // rc1's spelling-based names, after the
        // store's own and before the ones from before the scoping.
        set_fresh(|| [5; KEY_LEN]);
        let (own, rc1, legacy) = (linux(), linux(), linux());
        legacy.kept.set(&[0x1e; KEY_LEN]).unwrap();
        assert_eq!(read_scoped(&own, &[&rc1, &legacy], "r"), Ok(Some([0x1e; KEY_LEN])));
        rc1.kept.set(&[0xc1; KEY_LEN]).unwrap();
        assert_eq!(read_scoped(&own, &[&rc1, &legacy], "r"), Ok(Some([0xc1; KEY_LEN])));
        assert_eq!(probe_scoped(&own, &[&rc1, &legacy]), rc1.probe());
        create_kept(&own, "r", false).unwrap();
        assert_eq!(read_scoped(&own, &[&rc1, &legacy], "r"), Ok(Some([5; KEY_LEN])));
        assert_eq!(rc1.kept.get().unwrap(), Some(vec![0xc1; KEY_LEN]));
        assert_eq!(legacy.kept.get().unwrap(), Some(vec![0x1e; KEY_LEN]));
    }

    #[test]
    fn plain_reads_its_entry_once_per_read_and_says_whether_it_prompts() {
        let acl = Plain { kept: Counted(Memory::default(), Cell::new(0)), kind: Kind::KeychainAcl, gate: no_gate, prompts: true };
        acl.kept.0.set(&[9; KEY_LEN]).unwrap();
        assert_eq!(acl.read("Unlock"), Ok(Some([9; KEY_LEN])));
        // One read of the ACL'd item is one Touch ID prompt, not two.
        assert_eq!(acl.kept.1.get(), 1);
        assert!(acl.prompts());
        let linux = Plain { kept: Memory::default(), kind: Kind::SecretService, gate: no_gate, prompts: false };
        assert!(!linux.prompts());
        let s = Sealed { kept: Memory::default(), sealer: Enclave::default() };
        assert!(s.prompts());
    }

    /// A store that counts its reads.
    struct Counted(Memory, Cell<u32>);

    impl Kept for Counted {
        fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
            self.1.set(self.1.get() + 1);
            self.0.get()
        }
        fn set(&self, b: &[u8]) -> Result<(), PresenceError> {
            self.0.set(b)
        }
        fn delete(&self) -> Result<(), PresenceError> {
            self.0.delete()
        }
    }

    #[test]
    fn wipe_zeroes_the_bytes() {
        let mut k = vec![0xa5u8; KEY_LEN];
        wipe(&mut k);
        assert!(k.iter().all(|&b| b == 0));
    }

    #[test]
    fn hello_not_set_up_is_unavailable() {
        let h = hello(false);
        assert_eq!(h.probe(), Probe::NONE);
        assert!(matches!(h.create_with("r", &[1; KEY_LEN]), Err(PresenceError::Unavailable(_))));
    }

    #[test]
    fn an_enclave_key_removed_under_its_blob_reads_as_gone() {
        let s = Sealed { kept: Memory::default(), sealer: Enclave::default() };
        s.create_with("Protect", &[5; KEY_LEN]).unwrap();
        s.sealer.gone.set(true);
        assert_eq!(s.read("Unlock"), Ok(None), "the gate words it as a lost key");
    }

    #[test]
    fn hello_down_for_now_keeps_the_unlock_and_says_so_rather_than_gone() {
        // A remote session, the PIN being reset, the TPM locked out.
        let h = hello(true);
        let k = h.create_with("Protect", &[6; KEY_LEN]).unwrap();
        *h.signer.answer.borrow_mut() = Some(Ok(false));
        assert_eq!(h.probe(), Probe { available: true, hardware: true, kind: Kind::WindowsHello }, "a challenge kept keeps the Unlock");
        *h.signer.answer.borrow_mut() = Some(Err(PresenceError::Failed("IsSupportedAsync".into())));
        assert!(h.probe().available);
        *h.signer.refuse.borrow_mut() = Some(PresenceError::Unavailable("the security device is locked".into()));
        assert!(matches!(h.read("Unlock"), Err(PresenceError::Unavailable(_))), "not None: not gone");
        *h.signer.refuse.borrow_mut() = Some(PresenceError::Gone("the Windows Hello key is gone".into()));
        assert_eq!(h.read("Unlock"), Ok(None));
        *h.signer.refuse.borrow_mut() = None;
        *h.signer.answer.borrow_mut() = None;
        assert_eq!(h.read("Unlock"), Ok(Some(k)));
        // With nothing kept, Hello not answering is no presence key here.
        let fresh = hello(true);
        *fresh.signer.answer.borrow_mut() = Some(Err(PresenceError::Failed("IsSupportedAsync".into())));
        assert_eq!(fresh.probe(), Probe::NONE);
    }

    #[test]
    fn hello_without_a_tpm_is_not_hardware() {
        let mut h = hello(true);
        h.signer.tpm = false;
        assert_eq!(h.probe(), Probe { available: true, hardware: false, kind: Kind::WindowsHello });
    }

    #[test]
    fn windows_keeps_what_holds_a_k2_and_asks_hello_again_before_it_gives_up() {
        let no_pause = || ();
        let mut never = || -> Result<bool, PresenceError> { panic!("not asked") };
        assert_eq!(windows_keep(true, false, false, &mut never, &no_pause), Ok(WindowsKeep::Plain));
        assert_eq!(windows_keep(false, true, false, &mut never, &no_pause), Ok(WindowsKeep::Hello));
        assert_eq!(windows_keep(false, false, false, &mut || Ok(true), &no_pause), Ok(WindowsKeep::Hello));
        assert_eq!(windows_keep(false, false, false, &mut || Ok(false), &no_pause), Ok(WindowsKeep::Plain));
        // B3-L2: a plain K2 is read as it is, but moved under Hello once Hello is set up.
        assert_eq!(windows_keep(true, false, true, &mut || Ok(true), &no_pause), Ok(WindowsKeep::Hello));
        assert_eq!(windows_keep(true, true, true, &mut || Ok(true), &no_pause), Ok(WindowsKeep::Hello));
        assert_eq!(windows_keep(true, false, true, &mut || Ok(false), &no_pause), Ok(WindowsKeep::Plain));
        // A challenge left by a move the store never took: the plain K2 is still the one read.
        assert_eq!(windows_keep(true, true, false, &mut never, &no_pause), Ok(WindowsKeep::Plain));
        // A passing error: asked again, after a pause.
        let (asked, paused) = (Cell::new(0), Cell::new(0));
        let mut flaky = || {
            asked.set(asked.get() + 1);
            if asked.get() < 3 { Err(PresenceError::Failed("not yet".into())) } else { Ok(true) }
        };
        assert_eq!(windows_keep(false, false, false, &mut flaky, &|| paused.set(paused.get() + 1)), Ok(WindowsKeep::Hello));
        assert_eq!((asked.get(), paused.get()), (3, 2));
        // Never answered: an error, not the plain entry for good.
        let mut down = || -> Result<bool, PresenceError> { Err(PresenceError::Failed("down".into())) };
        assert!(matches!(windows_keep(false, false, false, &mut down, &no_pause), Err(PresenceError::Unavailable(_))));
    }

    #[test]
    fn a_blank_reason_never_reaches_local_authentication() {
        assert_eq!(la_reason(""), "open your messages");
        assert_eq!(la_reason("  \n"), "open your messages");
        assert_eq!(la_reason("Unlock another.im"), "Unlock another.im");
    }
}
