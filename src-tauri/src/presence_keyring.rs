//! The page's commands for the store's presence key, K2 of the split
//! vault; `src/presence_key.rs` has the rules and says why the
//! key exists. This file is the platforms behind its seams:
//!
//! - macOS: a Secure Enclave P-256 key (security-framework 3.x) created with
//!   `PRIVATE_KEY_USAGE | USER_PRESENCE`, `AccessibleWhenUnlockedThisDeviceOnly`,
//!   in the data-protection keychain, found again by its label
//!   `im.another.desktop.presence` (GenerateKeyOptions takes a label but no
//!   application tag, so the label is the tag the design names). K2 is 32
//!   random bytes sealed to its public half with
//!   `ECIESEncryptionCofactorVariableIVX963SHA256AESGCM` and kept, sealed, in
//!   the credential store entry `message-store-presence-key` beside K1;
//!   `decrypt_data` is what puts up the system's Touch ID / password sheet.
//!   Only a Developer ID signed build may make an enclave key (an ad-hoc build
//!   gets errSecMissingEntitlement, -34018, docs/macos.md), so creating one
//!   that fails falls back, in order, to a data-protection keychain item with
//!   the same `USER_PRESENCE` access control (`keychain-acl`: the OS asks, no
//!   hardware holds the key) and to the plain entry handed out after a
//!   LocalAuthentication prompt (`secret-service`); both say `hardware:
//!   false`. Which one holds K2 is read off the entry itself: the versioned
//!   sealed blob, the marker `keychain-acl`, or the 32 bytes. The enclave's
//!   sheet shows the system's own words: the crate has no way to pass
//!   kSecUseOperationPrompt, so `reason` reaches only the fallbacks' prompts.
//! - Windows: Windows Hello's KeyCredentialManager credential
//!   `im.another.desktop.presence` signs the 32-byte challenge kept in
//!   `message-store-presence-challenge`; K2 = presence_key::derive_k2. Hello
//!   shows its own words too (the API takes no reason). Without Hello set up,
//!   K2 is the plain Credential Manager entry, `secret-service`, not hardware.
//! - Linux: 32 random bytes in Secret Service (`message-store-presence-key`),
//!   `secret-service`, `hardware: false`.
//! - Android keeps K2 in the Keystore behind BiometricPrompt
//!   (PresenceUnlock.kt): here the commands answer none.
//!
//! Every name above -- the entries, the enclave key's label, the Hello
//! credential -- is the store's own: `<name>.store.TAG`, TAG naming the data directory (profile.rs,
//! `store_scoped`), so two installs with stores of their own (the Flatpak
//! beside the AppImage, a profile, a directory given by hand) never share or
//! replace a K2; TAG is over the
//! directory normalised, with a config directory given by hand folded in.
//! The names from before -- [`Names::Rc1`], the ones 0.7.5-rc1 gave the
//! store (its directory as spelled), then [`Names::Legacy`], the names above
//! or `<name>.profile.NAME` under `--profile` -- are read in that order when
//! the store's own keep nothing, so a store split before still opens; they
//! are never written or removed again. `presence_key_create` hands back a K2 that is kept
//! rather than writing a new one over it, unless the page says it replaces
//! it (presence_key.rs, `create_kept`).
//!
//! Every command runs off the runtime's threads, as device_keyring.rs's do:
//! a prompt may wait for as long as the person takes.
//!
//! Not built or run on this side of the design: the macOS and Windows arms
//! were written against the crates' sources and documentation and checked by
//! cargo only where the toolchain exists (the Windows arm against
//! x86_64-pc-windows-gnu in the windows build image; the macOS arm by
//! reading). The first Developer ID build must be checked by hand: Preferences
//! should say `secure-enclave`.

use crate::presence_key::{self, KEY_LEN, Kept, Presence, PresenceError, Probe};
use base64::Engine;

#[cfg(not(target_os = "android"))]
const SERVICE: &str = "im.another.desktop";
/// K2 itself (Linux, the plain fallbacks), or its sealed blob (the enclave),
/// or the marker that the ACL'd keychain item holds it (macOS).
#[cfg(not(target_os = "android"))]
const PRESENCE_ENTRY: &str = "message-store-presence-key";
/// Windows Hello's challenge: no secret alone.
#[cfg(target_os = "windows")]
const CHALLENGE_ENTRY: &str = "message-store-presence-challenge";

/// Which names a K2 is kept under: the store's own, or, read only, the
/// ones 0.7.5-rc1 gave the store (its directory as spelled) and the ones
/// from before the scoping by store.
#[cfg(not(target_os = "android"))]
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Names {
    Own,
    Rc1,
    Legacy,
}

#[cfg(not(target_os = "android"))]
impl Names {
    fn of(self, base: &str) -> String {
        match self {
            Names::Own => crate::profile::store_scoped(base),
            Names::Rc1 => crate::profile::rc1_scoped(base),
            Names::Legacy => crate::profile::legacy_scoped(base),
        }
    }
}

/// A credential store entry and its name, read through this process's
/// cache (kept_cache.rs): its sealed blob or marker is asked of the
/// keychain once per process; K2 itself, where the entry is K2 (the plain
/// fallback), only its length is kept, and K2 is read again at each unlock.
#[cfg(not(target_os = "android"))]
struct Entry {
    entry: keyring::Entry,
    name: String,
}

#[cfg(not(target_os = "android"))]
fn entry(names: Names, name: &str) -> Result<Entry, PresenceError> {
    let name = names.of(name);
    keyring::Entry::new(SERVICE, &name).map(|entry| Entry { entry, name }).map_err(map_error)
}

/// The bytes an entry keeps that are K2 itself: never held in the cache.
#[cfg(not(target_os = "android"))]
fn secret(bytes: &[u8]) -> bool {
    bytes.len() == KEY_LEN
}

#[cfg(not(target_os = "android"))]
impl Entry {
    fn fetch(&self) -> Result<Option<Vec<u8>>, PresenceError> {
        crate::lock_log::note(&format!("keychain read {}", self.name));
        let got = match self.entry.get_secret() {
            Ok(bytes) => Ok(Some(bytes)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_error(e)),
        };
        if let Err(e) = &got {
            crate::lock_log::note(&format!("keychain read {} failed: {e}", self.name));
        }
        got
    }

    /// What the entry keeps, K2 measured and wiped: no second read for the
    /// kind of key ([crate::kept_cache::Cache::shape]).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn shape(&self) -> Result<crate::kept_cache::Shape, PresenceError> {
        crate::kept_cache::global().shape(&self.name, secret, || self.fetch())
    }
}

#[cfg(not(target_os = "android"))]
fn map_error(e: keyring::Error) -> PresenceError {
    match e {
        keyring::Error::NoStorageAccess(err) | keyring::Error::PlatformFailure(err) => PresenceError::Unavailable(err.to_string()),
        other => PresenceError::Failed(other.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
impl Kept for Entry {
    fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
        crate::kept_cache::global().read(&self.name, secret, || self.fetch())
    }
    fn set(&self, bytes: &[u8]) -> Result<(), PresenceError> {
        crate::kept_cache::global().written(&self.name);
        crate::lock_log::note(&format!("keychain write {}", self.name));
        let set = crate::secret_bytes::set(&self.entry, bytes).map_err(map_error);
        if let Err(e) = &set {
            crate::lock_log::note(&format!("keychain write {} failed: {e}", self.name));
        }
        set
    }
    fn delete(&self) -> Result<(), PresenceError> {
        crate::kept_cache::global().written(&self.name);
        crate::lock_log::note(&format!("keychain remove {}", self.name));
        match self.entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {
                crate::kept_cache::global().removed(&self.name);
                Ok(())
            }
            Err(e) => Err(map_error(e)),
        }
    }
}

#[cfg(not(target_os = "android"))]
fn fresh() -> [u8; KEY_LEN] {
    let mut out = [0u8; KEY_LEN];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut out);
    out
}

#[cfg(not(target_os = "android"))]
fn no_gate(_: &str) -> Result<(), PresenceError> {
    Ok(())
}

// -- Linux (and any other unix desktop) ----------------------------------------------

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn platform(names: Names) -> Result<Box<dyn Presence>, PresenceError> {
    // No prompt in front of it: the page does not take it as the person's.
    Ok(Box::new(presence_key::Plain {
        kept: entry(names, PRESENCE_ENTRY)?,
        kind: presence_key::Kind::SecretService,
        gate: no_gate,
        prompts: false,
    }))
}

// -- Windows -------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn platform(names: Names) -> Result<Box<dyn Presence>, PresenceError> {
    platform_moving(names, false)
}

/// Windows' K2 as `platform`, or, `moving`, under Hello where it is set up
/// even when a plain one is kept (presence_key::windows_keep, B3-L2).
#[cfg(target_os = "windows")]
fn platform_moving(names: Names, moving: bool) -> Result<Box<dyn Presence>, PresenceError> {
    let plain = entry(names, PRESENCE_ENTRY)?;
    let challenge = entry(names, CHALLENGE_ENTRY)?;
    // What holds a K2 already decides; with none, Hello where it is set up,
    // asked again where its answer fails (presence_key::windows_keep).
    let plain_kept = plain.get()?.map(|mut k2| presence_key::wipe(&mut k2)).is_some();
    let challenge_kept = challenge.get()?.is_some();
    // Hello's answer is the process's (hello::supported_now keeps it once
    // it came); one that just failed for another of the names is not asked
    // again with pauses for this one (three names, three tries each, at
    // every command while Hello is flaky).
    let recent = hello::failed_recently();
    let keep = presence_key::windows_keep(
        plain_kept,
        challenge_kept,
        moving,
        &mut || if recent { Err(PresenceError::Unavailable("Windows Hello did not answer just now".into())) } else { hello::supported_now() },
        &|| {
            if !recent {
                std::thread::sleep(std::time::Duration::from_millis(300))
            }
        },
    );
    if keep.is_err() && !recent {
        hello::failed_now();
    }
    let keep = keep?;
    if keep == presence_key::WindowsKeep::Hello {
        Ok(Box::new(presence_key::Signed { kept: challenge, signer: hello::Hello(names) }))
    } else {
        Ok(Box::new(presence_key::Plain { kept: plain, kind: presence_key::Kind::SecretService, gate: no_gate, prompts: false }))
    }
}

#[cfg(target_os = "windows")]
pub(crate) use hello::{NAME as HELLO_NAME, forget_named as forget_hello};

#[cfg(target_os = "windows")]
mod hello {
    use super::Names;
    use crate::presence_key::{PresenceError, Signer};
    use windows::Security::Credentials::{KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus};
    use windows::Storage::Streams::{DataReader, DataWriter};
    use windows::core::HSTRING;

    /// The Hello credential's name: this app's own key pair, beside every
    /// other app's under the same Hello.
    pub const NAME: &str = "im.another.desktop.presence";

    /// The key pair called `name` deleted, for the uninstaller; none there is no error.
    pub fn forget_named(name: &str) {
        let _ = KeyCredentialManager::DeleteAsync(&HSTRING::from(name)).and_then(|op| op.join());
    }

    /// [`NAME`] under `names` (the store's own, or the one from before).
    fn name(names: Names) -> HSTRING {
        HSTRING::from(names.of(NAME).as_str())
    }

    fn failed(e: windows::core::Error) -> PresenceError {
        PresenceError::Failed(e.message().to_string())
    }

    fn status(s: KeyCredentialStatus) -> Result<(), PresenceError> {
        if s == KeyCredentialStatus::Success {
            Ok(())
        } else if s == KeyCredentialStatus::UserCanceled || s == KeyCredentialStatus::UserPrefersPassword {
            Err(PresenceError::Cancelled)
        } else if s == KeyCredentialStatus::NotFound {
            Err(PresenceError::Gone("the Windows Hello key is gone".into()))
        } else if s == KeyCredentialStatus::SecurityDeviceLocked {
            // Too many tries: the TPM's lockout passes; not a lost key.
            Err(PresenceError::Unavailable("the security device is locked".into()))
        } else {
            Err(PresenceError::Failed(format!("Windows Hello answered {}", s.0)))
        }
    }

    pub struct Hello(pub Names);

    /// `IsSupportedAsync`'s answer once it came: a fact of the process
    /// (whether Hello is set up for this user), asked again only while it
    /// fails (D-9).
    static SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

    /// When a whole round of asking (presence_key::windows_keep's tries)
    /// last failed.
    static FAILED: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

    /// How long a failed round stands for the names asked right after it.
    const FAILED_STANDS: std::time::Duration = std::time::Duration::from_secs(2);

    /// Hello's answer, kept once it came.
    pub fn supported_now() -> Result<bool, PresenceError> {
        if let Some(yes) = SUPPORTED.get() {
            return Ok(*yes);
        }
        let yes = KeyCredentialManager::IsSupportedAsync().and_then(|op| op.join()).map_err(failed)?;
        Ok(*SUPPORTED.get_or_init(|| yes))
    }

    /// Whether a round of asking failed just now (within [`FAILED_STANDS`]).
    pub fn failed_recently() -> bool {
        FAILED.lock().ok().and_then(|at| *at).is_some_and(|at| at.elapsed() < FAILED_STANDS)
    }

    /// A round of asking failed.
    pub fn failed_now() {
        if let Ok(mut at) = FAILED.lock() {
            *at = Some(std::time::Instant::now());
        }
    }

    impl Signer for Hello {
        fn supported(&self) -> Result<bool, PresenceError> {
            supported_now()
        }

        /// RSA-2048 PKCS#1 v1.5 over SHA-256, the credential's only kind:
        /// deterministic, so one challenge always signs to one K2. Only
        /// `create` makes the credential (Hello's own prompt too); a read
        /// that finds none answers `None` and makes nothing (a credential made by a read signs to
        /// another K2, which the store refuses as if it were a wrong key,
        /// when the truth is that the key is gone).
        fn sign(&self, challenge: &[u8], _reason: &str, create: bool) -> Result<Option<Vec<u8>>, PresenceError> {
            let name = name(self.0);
            let mut found = KeyCredentialManager::OpenAsync(&name).and_then(|op| op.join()).map_err(failed)?;
            if found.Status().map_err(failed)? == KeyCredentialStatus::NotFound {
                if !create {
                    return Ok(None);
                }
                found = forward(|| KeyCredentialManager::RequestCreateAsync(&name, KeyCredentialCreationOption::FailIfExists).and_then(|op| op.join()))
                    .map_err(failed)?;
            }
            status(found.Status().map_err(failed)?)?;
            let credential = found.Credential().map_err(failed)?;
            let writer = DataWriter::new().map_err(failed)?;
            writer.WriteBytes(challenge).map_err(failed)?;
            let data = writer.DetachBuffer().map_err(failed)?;
            let signed = forward(|| credential.RequestSignAsync(&data).and_then(|op| op.join())).map_err(failed)?;
            let answered = signed.Status().map_err(failed)?;
            if answered == KeyCredentialStatus::NotFound && !create {
                return Ok(None);
            }
            status(answered)?;
            let out = signed.Result().map_err(failed)?;
            let mut bytes = vec![0u8; out.Length().map_err(failed)? as usize];
            DataReader::FromBuffer(&out).and_then(|r| r.ReadBytes(&mut bytes)).map_err(failed)?;
            Ok(Some(bytes))
        }

        fn forget(&self) -> Result<(), PresenceError> {
            // None there is not an error.
            let _ = KeyCredentialManager::DeleteAsync(&name(self.0)).and_then(|op| op.join());
            Ok(())
        }

        /// Hello keeps its keys in a TPM 2.0 where there is one and in
        /// software where there is none: asked of the TPM Base Services,
        /// once (presence_key::hello_in_hardware).
        fn hardware(&self) -> bool {
            static IN_HARDWARE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
            *IN_HARDWARE.get_or_init(|| {
                use windows::Win32::System::TpmBaseServices::{TPM_DEVICE_INFO, Tbsi_GetDeviceInfo};
                let mut info = TPM_DEVICE_INFO::default();
                // SAFETY: `info` is a TPM_DEVICE_INFO of the size told.
                let rc = unsafe { Tbsi_GetDeviceInfo(std::mem::size_of::<TPM_DEVICE_INFO>() as u32, (&mut info as *mut TPM_DEVICE_INFO).cast()) };
                crate::presence_key::hello_in_hardware(rc, info.tpmVersion, info.tpmInterfaceType)
            })
        }
    }

    /// The class of the window Windows Hello's dialog is drawn in.
    const DIALOG_CLASS: windows::core::PCWSTR = windows::core::w!("Credential Dialog Xaml Host");
    /// AllowSetForegroundWindow's "any process".
    const ASFW_ANY: u32 = u32::MAX;

    /// Run a Hello request whose dialog would otherwise open behind the
    /// app's window (a desktop app's KeyCredentialManager call names no
    /// window): for as long as it waits -- the Credential UI broker can
    /// take more than the five seconds this once looked for, after a
    /// resume -- the dialog's window is looked for and brought to the
    /// front, again if one of the app's own windows covers it, never over
    /// another program the person went to (presence_key::front_dialog), as
    /// KeePassXC and Bitwarden do.
    fn forward<T>(request: impl FnOnce() -> T) -> T {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicBool, Ordering};
        use windows::Win32::UI::WindowsAndMessaging::{
            AllowSetForegroundWindow, FindWindowW, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
        };
        // SAFETY: plain calls with no pointers of ours.
        let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
        let done = Arc::new(AtomicBool::new(false));
        let looking = done.clone();
        std::thread::spawn(move || {
            let mut fronted: Option<isize> = None;
            while !looking.load(Ordering::SeqCst) {
                // SAFETY: a constant class name, no window name.
                let dialog = unsafe { FindWindowW(DIALOG_CLASS, windows::core::PCWSTR::null()) }.ok().filter(|d| !d.is_invalid());
                // SAFETY: plain queries; the process id is written to a local.
                let ours_in_front = unsafe {
                    let front = GetForegroundWindow();
                    let mut pid = 0u32;
                    GetWindowThreadProcessId(front, Some(&mut pid));
                    !front.is_invalid() && pid == std::process::id()
                };
                if let Some(d) = dialog {
                    if crate::presence_key::front_dialog(Some(d.0 as isize), fronted, ours_in_front) {
                        // SAFETY: a window handle FindWindowW just gave.
                        let _ = unsafe { SetForegroundWindow(d) };
                        fronted = Some(d.0 as isize);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        });
        let out = request();
        done.store(true, Ordering::SeqCst);
        out
    }
}

// -- macOS ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
fn platform(names: Names) -> Result<Box<dyn Presence>, PresenceError> {
    Ok(Box::new(mac::Mac(names)))
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Entry, Names, fresh, no_gate};
    use crate::presence_key::{self, KEY_LEN, Kept, Kind, Presence, PresenceError, Probe, Sealer, wipe};
    use objc2::Message;
    use objc2::rc::Retained;
    use objc2_local_authentication::LAContext;
    use security_framework::access_control::{ProtectionMode, SecAccessControl};
    use security_framework::item::{ItemClass, ItemSearchOptions, KeyClass, Location, Reference, SearchResult};
    use security_framework::key::{Algorithm, GenerateKeyOptions, KeyType, SecKey, Token};
    use security_framework::passwords::{
        AccessControlOptions, PasswordOptions, delete_generic_password_options, generic_password, set_generic_password_options,
    };

    /// The enclave key's label, and the ACL'd item's service.
    const LABEL: &str = "im.another.desktop.presence";

    /// [`LABEL`] under `names` (the store's own, or the one from before).
    fn label(names: Names) -> String {
        names.of(LABEL)
    }
    /// What the credential store entry says when the ACL'd item holds K2.
    const ACL_MARKER: &[u8] = b"keychain-acl";
    const ALGORITHM: Algorithm = Algorithm::ECIESEncryptionCofactorVariableIVX963SHA256AESGCM;

    // OSStatus values the Security framework answers with.
    const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
    const ERR_SEC_USER_CANCELED: i32 = -128;

    /// LocalAuthentication's error domain (LAErrorDomain).
    const LA_DOMAIN: &str = "com.apple.LocalAuthentication";
    /// LAError.userCancel and .systemCancel.
    const LA_USER_CANCEL: isize = -2;
    const LA_SYSTEM_CANCEL: isize = -4;

    /// Whether a CFError from the enclave's key calls is the person backing
    /// out. Only the real cancel codes: errSecUserCanceled, and LAError's userCancel / systemCancel only
    /// when the error says it is LocalAuthentication's -- in the OSStatus
    /// domain -4 is errSecUnimplemented, a failure the person must hear
    /// about, not a cancel to swallow.
    fn cancelled(domain: &str, code: isize) -> bool {
        code == ERR_SEC_USER_CANCELED as isize || (domain == LA_DOMAIN && (code == LA_USER_CANCEL || code == LA_SYSTEM_CANCEL))
    }

    /// A CFError from the key calls, by its domain, code and words (taken
    /// apart at the call, so core-foundation need not be named here).
    fn cf_failed(domain: String, code: isize, description: String) -> PresenceError {
        if cancelled(&domain, code) { PresenceError::Cancelled } else { PresenceError::Failed(format!("{description} ({domain} {code})")) }
    }

    fn access(flags: AccessControlOptions) -> Result<SecAccessControl, PresenceError> {
        SecAccessControl::create_with_protection(Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly), flags.bits())
            .map_err(|e| PresenceError::Failed(e.to_string()))
    }

    fn enclave_keys(names: Names) -> ItemSearchOptions {
        let mut o = ItemSearchOptions::new();
        o.class(ItemClass::key()).key_class(KeyClass::private()).label(&label(names)).ignore_legacy_keychains();
        o
    }

    /// The enclave as presence_key's [`Sealer`], its key under `.0`'s names.
    pub struct Enclave(pub Names);

    impl Enclave {
        fn key(&self) -> Result<SecKey, PresenceError> {
            key_in(self.0, None)
        }
    }

    /// The enclave key under `names`, with `context` bound to it when one is
    /// given (`kSecUseAuthenticationContext`): the key's operations then use
    /// that context, already evaluated, instead of putting up a sheet
    /// (touch_reuse.rs).
    fn key_in(names: Names, context: Option<&LAContext>) -> Result<SecKey, PresenceError> {
        let mut o = enclave_keys(names);
        o.load_refs(true);
        if let Some(context) = context {
            // The crate's typed setter wants a core-foundation type; an
            // LAContext is an Objective-C object, handed over at +1 for
            // the create rule the setter wraps it under.
            #[allow(deprecated)]
            unsafe {
                o.authentication_context(Retained::into_raw(context.retain()).cast());
            }
        }
        let found = o.search().map_err(|e| {
            if e.code() == ERR_SEC_ITEM_NOT_FOUND {
                PresenceError::Gone("the Secure Enclave key is gone".into())
            } else {
                PresenceError::Failed(e.to_string())
            }
        })?;
        found
            .into_iter()
            .find_map(|r| match r {
                SearchResult::Ref(Reference::Key(k)) => Some(k),
                _ => None,
            })
            .ok_or_else(|| PresenceError::Gone("the Secure Enclave key is gone".into()))
    }

    /// The enclave read through an evaluated context: [`Enclave`] for every
    /// other step.
    struct EnclaveIn<'a>(Names, &'a LAContext);

    impl Sealer for EnclaveIn<'_> {
        fn available(&self) -> bool {
            true
        }

        fn renew(&self) -> Result<(), PresenceError> {
            Enclave(self.0).renew()
        }

        fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, PresenceError> {
            Enclave(self.0).seal(plain)
        }

        fn open(&self, sealed: &[u8], _reason: &str) -> Result<Vec<u8>, PresenceError> {
            key_in(self.0, Some(self.1))?
                .decrypt_data(ALGORITHM, sealed)
                .map_err(|e| cf_failed(e.domain().to_string(), e.code(), e.description().to_string()))
        }

        fn forget(&self) -> Result<(), PresenceError> {
            Enclave(self.0).forget()
        }
    }

    impl Sealer for Enclave {
        /// Known only by trying to make a key (`renew`): an ad-hoc build is
        /// refused there, and the chain falls back.
        fn available(&self) -> bool {
            true
        }

        fn renew(&self) -> Result<(), PresenceError> {
            let _ = self.forget();
            let mut o = GenerateKeyOptions::default();
            o.set_key_type(KeyType::ec())
                .set_size_in_bits(256)
                .set_token(Token::SecureEnclave)
                .set_label(label(self.0))
                .set_location(Location::DataProtectionKeychain)
                .set_access_control(access(AccessControlOptions::PRIVATE_KEY_USAGE | AccessControlOptions::USER_PRESENCE)?);
            SecKey::new(&o).map(drop).map_err(|e| PresenceError::Unavailable(format!("{} ({})", e.description(), e.code())))
        }

        fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, PresenceError> {
            let public = self.key()?.public_key().ok_or_else(|| PresenceError::Failed("the enclave key has no public half".into()))?;
            public.encrypt_data(ALGORITHM, plain).map_err(|e| cf_failed(e.domain().to_string(), e.code(), e.description().to_string()))
        }

        fn open(&self, sealed: &[u8], _reason: &str) -> Result<Vec<u8>, PresenceError> {
            self.key()?.decrypt_data(ALGORITHM, sealed).map_err(|e| cf_failed(e.domain().to_string(), e.code(), e.description().to_string()))
        }

        fn forget(&self) -> Result<(), PresenceError> {
            match enclave_keys(self.0).delete() {
                Ok(()) => Ok(()),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }
    }

    /// The data-protection keychain item whose access control asks for the
    /// user's presence: reading it is the prompt.
    pub struct AclItem(pub Names);

    fn acl_options(names: Names) -> PasswordOptions {
        // The service is the label, the store's own; the account as it always was.
        let mut o = PasswordOptions::new_generic_password(&label(names), super::PRESENCE_ENTRY);
        o.use_protected_keychain();
        o
    }

    impl Kept for AclItem {
        fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
            match generic_password(acl_options(self.0)) {
                Ok(bytes) => Ok(Some(bytes)),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
                // Only the person's own cancel is one; a failed
                // authentication is said.
                Err(e) if e.code() == ERR_SEC_USER_CANCELED => Err(PresenceError::Cancelled),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }

        fn set(&self, bytes: &[u8]) -> Result<(), PresenceError> {
            // An access control is set when the item is made, so it is made afresh.
            self.delete()?;
            let mut o = acl_options(self.0);
            o.set_access_control(access(AccessControlOptions::USER_PRESENCE)?);
            set_generic_password_options(bytes, o).map_err(|e| PresenceError::Unavailable(e.to_string()))
        }

        fn delete(&self) -> Result<(), PresenceError> {
            match delete_generic_password_options(acl_options(self.0)) {
                Ok(()) => Ok(()),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }
    }

    /// The ACL'd item read through an evaluated context; written and removed
    /// as [`AclItem`].
    struct AclItemIn<'a>(Names, &'a LAContext);

    impl Kept for AclItemIn<'_> {
        fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
            let mut o = ItemSearchOptions::new();
            o.class(ItemClass::generic_password())
                .service(&label(self.0))
                .account(super::PRESENCE_ENTRY)
                .ignore_legacy_keychains()
                .load_data(true);
            #[allow(deprecated)]
            unsafe {
                o.authentication_context(Retained::into_raw(self.1.retain()).cast());
            }
            match o.search() {
                Ok(found) => Ok(found.into_iter().find_map(|r| match r {
                    SearchResult::Data(bytes) => Some(bytes),
                    _ => None,
                })),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }

        fn set(&self, bytes: &[u8]) -> Result<(), PresenceError> {
            AclItem(self.0).set(bytes)
        }

        fn delete(&self) -> Result<(), PresenceError> {
            AclItem(self.0).delete()
        }
    }

    /// The silent evaluation of touch_reuse.rs: a context that may reuse the
    /// Mac's own Touch ID unlock of the last [`crate::touch_reuse::REUSE_SECS`],
    /// evaluated with no interaction allowed, so it either succeeds by itself
    /// or is refused at once. The evaluated context when it succeeded; the
    /// outcome in lock.log either way.
    fn reused_unlock(reason: &str) -> Option<Retained<LAContext>> {
        use crate::touch_reuse;
        use block2::RcBlock;
        use objc2::runtime::Bool;
        use objc2_foundation::{NSError, NSString};
        use objc2_local_authentication::LAPolicy;
        use std::sync::mpsc;
        let context = unsafe { LAContext::new() };
        unsafe {
            context.setTouchIDAuthenticationAllowableReuseDuration(touch_reuse::reuse_window());
            context.setInteractionNotAllowed(true);
        }
        let (tx, rx) = mpsc::channel::<touch_reuse::Silent>();
        let reply = RcBlock::new(move |ok: Bool, error: *mut NSError| {
            let code = unsafe { error.as_ref() }.map(|e| e.code());
            let _ = tx.send(touch_reuse::classify(ok.as_bool(), code));
        });
        let reason = presence_key::la_reason(reason);
        unsafe {
            context.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthenticationWithBiometrics, &NSString::from_str(reason), &reply)
        };
        // With no interaction allowed the answer is immediate; the bound only
        // keeps a system that never answers from holding the read.
        let silent = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or(touch_reuse::Silent::Other(0));
        crate::lock_log::note(&touch_reuse::log_line(&silent));
        touch_reuse::reuses(&silent).then_some(context)
    }

    /// LocalAuthentication's prompt with `reason`, for the plain fallback:
    /// Touch ID, else the login password.
    fn la_gate(reason: &str) -> Result<(), PresenceError> {
        use block2::RcBlock;
        use objc2::runtime::Bool;
        use objc2_foundation::{NSError, NSString};
        use objc2_local_authentication::{LAContext, LAError, LAPolicy};
        use std::sync::mpsc;
        let context = unsafe { LAContext::new() };
        let (tx, rx) = mpsc::channel::<Result<(), PresenceError>>();
        let reply = RcBlock::new(move |ok: Bool, error: *mut NSError| {
            let answer = if ok.as_bool() {
                Ok(())
            } else if let Some(error) = unsafe { error.as_ref() } {
                // The LA domain is certain here: evaluatePolicy answers only LAErrors.
                let code = error.code();
                if code == LAError::UserCancel.0 || code == LAError::SystemCancel.0 {
                    Err(PresenceError::Cancelled)
                } else {
                    Err(PresenceError::Failed(error.localizedDescription().to_string()))
                }
            } else {
                Err(PresenceError::Failed("refused".into()))
            };
            let _ = tx.send(answer);
        });
        unsafe {
            context.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &NSString::from_str(presence_key::la_reason(reason)), &reply)
        };
        rx.recv().unwrap_or_else(|_| Err(PresenceError::Failed("no answer".into())))
    }

    /// Which way K2 is kept here, read off the credential store entry.
    enum Held {
        Nothing,
        Sealed,
        Acl,
        Plain,
    }

    /// The credential store entry beside K1: the sealed blob, the ACL
    /// marker, or K2 itself.
    fn kept(names: Names) -> Result<Entry, PresenceError> {
        super::entry(names, super::PRESENCE_ENTRY)
    }

    /// K2 on a Mac, under `.0`'s names.
    pub struct Mac(pub Names);

    impl Mac {
        /// Read once per process (kept_cache.rs): K2 itself is measured,
        /// never kept; the marker and the sealed blob are no secret.
        fn held(&self) -> Result<Held, PresenceError> {
            use crate::kept_cache::Seen;
            Ok(match kept(self.0)?.shape()? {
                Seen::Absent => Held::Nothing,
                Seen::Kept(b) if b == ACL_MARKER => Held::Acl,
                Seen::Secret(_) => Held::Plain,
                Seen::Kept(_) => Held::Sealed,
            })
        }

        /// The fallback chain behind `create`, for the one fresh K2.
        fn create_from(&self, reason: &str, k: &[u8; KEY_LEN]) -> Result<[u8; KEY_LEN], PresenceError> {
            match (presence_key::Sealed { kept: kept(self.0)?, sealer: Enclave(self.0) }).create_with(reason, k) {
                Ok(k) => {
                    let _ = AclItem(self.0).delete();
                    return Ok(k);
                }
                Err(PresenceError::Cancelled) => return Err(PresenceError::Cancelled),
                Err(e) => eprintln!("anotherim: no Secure Enclave key ({e}); trying the keychain's access control"),
            }
            let _ = Enclave(self.0).forget();
            match presence_key::create_plain(&AclItem(self.0), k) {
                Ok(k) => {
                    kept(self.0)?.set(ACL_MARKER)?;
                    return Ok(k);
                }
                Err(PresenceError::Cancelled) => return Err(PresenceError::Cancelled),
                Err(e) => eprintln!("anotherim: no keychain access control ({e}); keeping the key behind the system prompt"),
            }
            let _ = AclItem(self.0).delete();
            la_gate(reason)?;
            presence_key::create_plain(&kept(self.0)?, k)
        }
    }

    impl Presence for Mac {
        /// What is kept decides: the
        /// sealed blob is the enclave, the marker the keychain's access
        /// control, the bare 32 bytes the plain entry -- whatever a
        /// throwaway key would say today, since `create` may have fallen
        /// back on the day it ran. Only with nothing kept is the enclave
        /// asked with a throwaway key (`enclave_possible`) and, when it
        /// refuses, the data-protection keychain with a throwaway item
        /// (`acl_possible`): a signed build says `secure-enclave`, an ad-hoc
        /// one `secret-service`, which is where `create` lands there (both
        /// refuse it -34018); the page probes again after `create` and
        /// reads the kept kind then.
        fn probe(&self) -> Probe {
            match self.held() {
                Err(PresenceError::Unavailable(_)) => Probe::NONE,
                Ok(Held::Sealed) => Probe { available: true, hardware: true, kind: Kind::SecureEnclave },
                Ok(Held::Acl) => Probe { available: true, hardware: false, kind: Kind::KeychainAcl },
                Ok(Held::Plain) => Probe { available: true, hardware: false, kind: Kind::SecretService },
                Ok(Held::Nothing) => presence_key::unkept_mac_probe(enclave_possible(), acl_possible),
                _ => Probe { available: true, hardware: false, kind: Kind::KeychainAcl },
            }
        }

        /// Every way K2 is kept on a Mac puts a prompt up: the enclave's
        /// sheet, the item's access control, or LocalAuthentication.
        fn prompts(&self) -> bool {
            true
        }

        fn create(&self, reason: &str) -> Result<[u8; KEY_LEN], PresenceError> {
            let mut k = fresh();
            let made = self.create_from(reason, &k);
            wipe(&mut k);
            made
        }

        /// The Mac's own Touch ID unlock of the last 30 s is tried first
        /// (touch_reuse.rs): when it is reused, K2 is read through
        /// that context with no second prompt; when it is not, or the
        /// keychain refuses the context, the read asks as it always did.
        fn read(&self, reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError> {
            let held = self.held()?;
            if matches!(held, Held::Nothing) {
                return Ok(None);
            }
            if let Some(context) = reused_unlock(reason) {
                let quiet = match held {
                    Held::Nothing => Ok(None),
                    Held::Sealed => (presence_key::Sealed { kept: kept(self.0)?, sealer: EnclaveIn(self.0, &context) }).read(reason),
                    Held::Acl => (presence_key::Plain { kept: AclItemIn(self.0, &context), kind: Kind::KeychainAcl, gate: no_gate, prompts: true }).read(reason),
                    // The evaluated context is the person's Touch ID: the gate's prompt is that.
                    Held::Plain => (presence_key::Plain { kept: kept(self.0)?, kind: Kind::SecretService, gate: no_gate, prompts: true }).read(reason),
                };
                match quiet {
                    Ok(k) => return Ok(k),
                    Err(e) => crate::lock_log::note(&format!("presence key read: the keychain refused the reused unlock ({e}), asking")),
                }
            }
            match held {
                Held::Nothing => Ok(None),
                Held::Sealed => (presence_key::Sealed { kept: kept(self.0)?, sealer: Enclave(self.0) }).read(reason),
                Held::Acl => (presence_key::Plain { kept: AclItem(self.0), kind: Kind::KeychainAcl, gate: no_gate, prompts: true }).read(reason),
                Held::Plain => (presence_key::Plain { kept: kept(self.0)?, kind: Kind::SecretService, gate: la_gate, prompts: true }).read(reason),
            }
        }

        fn holds(&self) -> Result<bool, PresenceError> {
            Ok(!matches!(self.held()?, Held::Nothing))
        }

        fn delete(&self) -> Result<(), PresenceError> {
            let _ = AclItem(self.0).delete();
            let _ = Enclave(self.0).forget();
            kept(self.0)?.delete()
        }
    }

    /// Whether this build may add a data-protection keychain item, which
    /// the keychain's access control fallback is: a throwaway one, with no
    /// access control (no prompt), added and removed, asked once per run.
    fn acl_possible() -> bool {
        static ANSWER: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ANSWER.get_or_init(|| {
            let account = format!("probe-{}", std::process::id());
            let options = || {
                let mut o = PasswordOptions::new_generic_password("im.another.desktop.probe", &account);
                o.use_protected_keychain();
                o
            };
            let added = set_generic_password_options(b"probe", options()).is_ok();
            if added {
                let _ = delete_generic_password_options(options());
            }
            added
        })
    }

    /// Whether this build may make an enclave key: a throwaway one, not
    /// kept and needing no presence, asked for once per run.
    fn enclave_possible() -> bool {
        static ANSWER: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ANSWER.get_or_init(|| {
            let mut o = GenerateKeyOptions::default();
            o.set_key_type(KeyType::ec()).set_size_in_bits(256).set_token(Token::SecureEnclave);
            SecKey::new(&o).is_ok()
        })
    }
}

// -- Android: none here --------------------------------------------------------------

#[cfg(target_os = "android")]
fn presence() -> Result<Scoped, String> {
    Err(PresenceError::Unavailable("none on Android (PresenceUnlock.kt)".into()).to_string())
}

// -- the commands --------------------------------------------------------------------

/// Off the runtime's threads: a prompt waits for the person.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// This store's K2 under its own names, and the ones under the names from
/// before (rc1's, then the ones from before the scoping by store, in the
/// order they are tried), those that can be asked at all.
struct Scoped {
    own: Box<dyn Presence>,
    older: Vec<Box<dyn Presence>>,
}

impl Scoped {
    fn older(&self) -> Vec<&dyn Presence> {
        self.older.iter().map(|o| o.as_ref()).collect()
    }
}

#[cfg(not(target_os = "android"))]
fn presence() -> Result<Scoped, String> {
    presence_key::set_fresh(fresh);
    let own = platform(Names::Own).map_err(|e| e.to_string())?;
    Ok(Scoped { own, older: [Names::Rc1, Names::Legacy].into_iter().filter_map(|n| platform(n).ok()).collect() })
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[derive(serde::Serialize)]
pub struct ProbeReply {
    available: bool,
    hardware: bool,
    kind: &'static str,
    /// Windows: this store's K2 is the plain entry, kept when Hello was
    /// not set up, and Hello is set up now: the page moves it under Hello
    /// (`presence_key_create` with `moving`, then `presence_key_moved`).
    /// Left out when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    movable: bool,
}

impl From<Probe> for ProbeReply {
    fn from(p: Probe) -> Self {
        ProbeReply { available: p.available, hardware: p.hardware, kind: p.kind.as_str(), movable: false }
    }
}

/// Whether this store's K2 is the plain entry while Hello is set up now
/// (`ProbeReply::movable`). Never prompts.
#[cfg(target_os = "windows")]
fn movable() -> bool {
    let plain_kept = entry(Names::Own, PRESENCE_ENTRY).ok().and_then(|e| e.get().ok().flatten()).map(|mut k| presence_key::wipe(&mut k)).is_some();
    plain_kept && !hello::failed_recently() && hello::supported_now() == Ok(true)
}

#[cfg(not(target_os = "windows"))]
fn movable() -> bool {
    false
}

/// `{available, hardware, kind, movable}`; none where nothing answers. Never prompts.
#[tauri::command]
pub async fn presence_key_probe() -> ProbeReply {
    let (p, movable) = blocking(|| Ok((presence().map(|p| presence_key::probe_scoped(p.own.as_ref(), &p.older())).unwrap_or(Probe::NONE), movable())))
        .await
        .unwrap_or((Probe::NONE, false));
    crate::lock_log::note(&format!("presence key probe: available {}, {}{}", p.available, p.kind.as_str(), if movable { ", movable under Hello" } else { "" }));
    ProbeReply { movable, ..p.into() }
}

/// A presence key command's end in the lock's log (lock_log.rs): never the key.
fn noted<T>(what: &str, out: &Result<Option<T>, String>) {
    let said = match out {
        Ok(Some(_)) => "opened".to_owned(),
        Ok(None) => "none kept".to_owned(),
        Err(e) => format!("failed: {e}"),
    };
    crate::lock_log::note(&format!("presence key {what}: {said}"));
}

/// K2 for the page, with whether a prompt stood in front of it: the page lets the app lock take the answer as
/// the person's own only when `prompted` is true -- the enclave, the
/// keychain's access control, the LocalAuthentication gate, Windows Hello --
/// and never for the plain entry Linux and a Windows without Hello keep,
/// which nobody was asked for.
#[derive(serde::Serialize)]
pub struct KeyReply {
    key: String,
    prompted: bool,
}

/// The base64 the page gets, and the bytes wiped behind it. The `String`
/// itself cannot be: serde and the IPC copy it on their way (see
/// presence_key.rs on what is and is not zeroised).
fn reply(mut k: [u8; KEY_LEN], prompted: bool) -> KeyReply {
    let key = b64(&k);
    presence_key::wipe(&mut k);
    KeyReply { key, prompted }
}

/// This store's K2 after the person's proof, `{key, prompted}` with the key
/// in base64 for `storage split -mainKey` / `set_device_key -mainKey`: the
/// one kept, else a new one (presence_key.rs, `create_kept`); `replace`
/// true makes a new one over a kept one (the gate's repair after the old one
/// was gone or refused). Exactly `cancelled` when the person backed out.
///
/// `moving` (Windows, `ProbeReply::movable`): a new K2 under Hello beside
/// the plain one, which stays the one read until `presence_key_moved`.
#[tauri::command]
pub async fn presence_key_create(reason: String, replace: Option<bool>, moving: Option<bool>) -> Result<KeyReply, String> {
    let moving = moving.unwrap_or(false);
    crate::lock_log::note(&format!("presence key create (replace {}{})", replace.unwrap_or(false), if moving { ", moving under Hello" } else { "" }));
    let out = blocking(move || {
        let p = if moving { moving_presence()? } else { presence()?.own };
        presence_key::create_kept(p.as_ref(), &reason, replace.unwrap_or(false) || moving).map(|k| reply(k, p.prompts())).map_err(|e| e.to_string())
    })
    .await;
    noted("create", &out.as_ref().map(Some).map_err(|e| e.clone()));
    out
}

/// What `presence_key_read` answers, exactly, for a prompt the gate put up
/// by itself while the shell knows the screen locked or the computer
/// asleep or just woken (device_lock.rs): a prompt there could only fail
/// behind the lock screen (Win+L pressed as the gate drew). The gate holds
/// it to the unlock.
pub const SCREEN_LOCKED: &str = "screen-locked";

/// The kept K2 after the person's proof, `{key, prompted}`, or null when
/// none is kept (a Hello key gone included: nothing is made on a read).
/// `auto`: the gate's own prompt, not a tap, refused with [SCREEN_LOCKED]
/// while the screen is locked (a tap cannot come from behind the lock).
#[tauri::command]
pub async fn presence_key_read(reason: String, auto: Option<bool>) -> Result<Option<KeyReply>, String> {
    if auto.unwrap_or(false) && crate::device_lock::screen_locked() {
        crate::lock_log::note("presence key read: held, the screen is locked");
        return Err(SCREEN_LOCKED.into());
    }
    crate::lock_log::note(&format!("presence key read ({})", if auto.unwrap_or(false) { "the gate's own" } else { "a tap" }));
    let out = blocking(move || {
        let p = presence()?;
        let older = p.older();
        let prompts = if p.own.holds().unwrap_or(true) { p.own.prompts() } else { presence_key::held(&older).map_or(p.own.prompts(), |l| l.prompts()) };
        presence_key::read_scoped(p.own.as_ref(), &older, &reason).map(|k| k.map(|k| reply(k, prompts))).map_err(|e| e.to_string())
    })
    .await;
    noted("read", &out);
    out
}

/// Windows' K2 under Hello for a move (`presence_key_create` with
/// `moving`); refused where the plain entry is not movable.
#[cfg(target_os = "windows")]
fn moving_presence() -> Result<Box<dyn Presence>, String> {
    presence_key::set_fresh(fresh);
    if !movable() {
        return Err("nothing to move under Windows Hello".into());
    }
    platform_moving(Names::Own, true).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "windows"))]
fn moving_presence() -> Result<Box<dyn Presence>, String> {
    Err("nothing to move under Windows Hello".into())
}

/// The store took the K2 `presence_key_create` made `moving` (`key`, in
/// base64): the plain entry goes, so Hello's is the one read from now on.
/// Should the plain entry not go, it is written with `key`, so what is read
/// still opens the store (plain, as before the move). Nothing elsewhere.
#[tauri::command]
pub async fn presence_key_moved(key: String) -> Result<(), String> {
    crate::lock_log::note("presence key moved under Windows Hello");
    blocking(move || moved(&key)).await
}

#[cfg(target_os = "windows")]
fn moved(key: &str) -> Result<(), String> {
    let plain = entry(Names::Own, PRESENCE_ENTRY).map_err(|e| e.to_string())?;
    if plain.delete().is_ok() {
        return Ok(());
    }
    let mut k2 = base64::engine::general_purpose::STANDARD.decode(key).map_err(|e| e.to_string())?;
    let kept = plain.set(&k2).map_err(|e| e.to_string());
    presence_key::wipe(&mut k2);
    kept
}

#[cfg(not(target_os = "windows"))]
fn moved(_key: &str) -> Result<(), String> {
    Ok(())
}

/// Forget this store's own K2; the ones under the names from before (rc1's
/// too) are left, as they may be another install's.
#[tauri::command]
pub async fn presence_key_delete() -> Result<(), String> {
    crate::lock_log::note("presence key delete");
    blocking(|| presence()?.own.delete().map_err(|e| e.to_string())).await
}

#[cfg(test)]
mod tests {
    /// presence_key.rs writes HKDF out so it builds alone; here it meets the
    /// crate the rest of the shell uses.
    #[test]
    fn the_plain_hkdf_agrees_with_the_hkdf_crate() {
        let sig = [0x5au8; 256];
        let challenge = [0x17u8; 32];
        let mut expect = [0u8; 32];
        hkdf::Hkdf::<sha2::Sha256>::new(Some(crate::presence_key::SALT), &sig).expand(&challenge, &mut expect).unwrap();
        assert_eq!(crate::presence_key::derive_k2(&sig, &challenge), expect);
    }

    /// On a Mac with a default keychain: a start as the page makes it -- the device key's probe and
    /// read, the presence key's probe, its read, and the probe again of a
    /// page reloaded -- asks the keychain three times over two entries,
    /// where it asked eight times. K2 kept as an ad hoc build keeps it,
    /// the plain entry behind LocalAuthentication, whose prompt cannot be
    /// answered over ssh: the read stops there, after its one keychain read.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "needs a default keychain the test may write to; cargo test -- --ignored"]
    fn a_start_on_a_mac_asks_the_keychain_once_per_entry() {
        use crate::presence_key::Kept;
        use tauri::async_runtime::block_on;
        let cache = crate::kept_cache::global();
        block_on(crate::device_keyring::device_key_create(None)).expect("K1 kept");
        super::entry(super::Names::Own, super::PRESENCE_ENTRY).unwrap().set(&[7u8; 32]).expect("K2 kept");
        cache.forget_all();
        let before = cache.fetches();
        assert!(block_on(crate::device_keyring::device_key_probe()));
        assert!(block_on(crate::device_keyring::device_key_read()).unwrap().is_some());
        let probe = block_on(super::presence_key_probe());
        assert!(probe.available);
        assert_eq!(probe.kind, "secret-service");
        let read = block_on(super::presence_key_read("test".into(), None));
        eprintln!("the read over ssh: {:?}", read.as_ref().map(|r| r.is_some()));
        let _ = block_on(super::presence_key_probe());
        let _ = block_on(crate::device_keyring::device_key_read());
        assert_eq!(cache.fetches() - before, 3, "K1 once, the K2 entry for its kind once, K2 itself at the read");
        block_on(crate::device_keyring::device_key_delete()).unwrap();
        block_on(super::presence_key_delete()).unwrap();
        assert!(block_on(crate::device_keyring::device_key_read()).unwrap().is_none());
    }
}
