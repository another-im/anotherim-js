//! The page's commands for the store's presence key, K2 of the split-vault
//! design (2026-10-20); `src/presence_key.rs` has the rules and says why the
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
//! Under `--profile NAME` (profile.rs) every name above -- the entries, the
//! enclave key's label, the Hello credential -- is the profile's own,
//! `<name>.profile.NAME`, so two profiles never share or replace a K2; the
//! default profile's are the names above, unchanged.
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

#[cfg(not(target_os = "android"))]
struct Entry(keyring::Entry);

#[cfg(not(target_os = "android"))]
fn entry(name: &str) -> Result<Entry, PresenceError> {
    // The profile's own under `--profile NAME` (profile.rs), `name` itself otherwise.
    keyring::Entry::new(SERVICE, &crate::profile::scoped(name)).map(Entry).map_err(map_error)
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
        match self.0.get_secret() {
            Ok(bytes) => Ok(Some(bytes)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_error(e)),
        }
    }
    fn set(&self, bytes: &[u8]) -> Result<(), PresenceError> {
        self.0.set_secret(bytes).map_err(map_error)
    }
    fn delete(&self) -> Result<(), PresenceError> {
        match self.0.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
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
fn platform() -> Result<Box<dyn Presence>, PresenceError> {
    // No prompt in front of it: the page does not take it as the person's.
    Ok(Box::new(presence_key::Plain { kept: entry(PRESENCE_ENTRY)?, kind: presence_key::Kind::SecretService, gate: no_gate, prompts: false }))
}

// -- Windows -------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn platform() -> Result<Box<dyn Presence>, PresenceError> {
    use presence_key::Signer;
    let plain = entry(PRESENCE_ENTRY)?;
    let challenge = entry(CHALLENGE_ENTRY)?;
    // What holds a K2 already decides; with none, Hello where it is set up.
    let hello = if let Some(mut k2) = plain.get()? {
        // K2 itself, looked at only to know it is there.
        presence_key::wipe(&mut k2);
        false
    } else if challenge.get()?.is_some() {
        true
    } else {
        hello::Hello.supported().unwrap_or(false)
    };
    if hello {
        Ok(Box::new(presence_key::Signed { kept: challenge, signer: hello::Hello }))
    } else {
        Ok(Box::new(presence_key::Plain { kept: plain, kind: presence_key::Kind::SecretService, gate: no_gate, prompts: false }))
    }
}

#[cfg(target_os = "windows")]
mod hello {
    use crate::presence_key::{PresenceError, Signer};
    use windows::Security::Credentials::{KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus};
    use windows::Storage::Streams::{DataReader, DataWriter};
    use windows::core::HSTRING;

    /// The Hello credential's name: this app's own key pair, beside every
    /// other app's under the same Hello.
    const NAME: &str = "im.another.desktop.presence";

    /// [`NAME`], the profile's own under `--profile NAME` (profile.rs).
    fn name() -> HSTRING {
        HSTRING::from(crate::profile::scoped(NAME).as_str())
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
            Err(PresenceError::Unavailable("the Windows Hello key is gone".into()))
        } else if s == KeyCredentialStatus::SecurityDeviceLocked {
            Err(PresenceError::Failed("the security device is locked".into()))
        } else {
            Err(PresenceError::Failed(format!("Windows Hello answered {}", s.0)))
        }
    }

    pub struct Hello;

    impl Signer for Hello {
        fn supported(&self) -> Result<bool, PresenceError> {
            KeyCredentialManager::IsSupportedAsync().and_then(|op| op.get()).map_err(failed)
        }

        /// RSA-2048 PKCS#1 v1.5 over SHA-256, the credential's only kind:
        /// deterministic, so one challenge always signs to one K2. Only
        /// `create` makes the credential (Hello's own prompt too); a read
        /// that finds none answers `None` and makes nothing (the review of
        /// 2026-10-20, finding 6: a credential made by a read signs to
        /// another K2, which the store refuses as if it were a wrong key,
        /// when the truth is that the key is gone and the recovery key is
        /// the way in).
        fn sign(&self, challenge: &[u8], _reason: &str, create: bool) -> Result<Option<Vec<u8>>, PresenceError> {
            let name = name();
            let mut found = KeyCredentialManager::OpenAsync(&name).and_then(|op| op.get()).map_err(failed)?;
            if found.Status().map_err(failed)? == KeyCredentialStatus::NotFound {
                if !create {
                    return Ok(None);
                }
                found = KeyCredentialManager::RequestCreateAsync(&name, KeyCredentialCreationOption::FailIfExists)
                    .and_then(|op| op.get())
                    .map_err(failed)?;
            }
            status(found.Status().map_err(failed)?)?;
            let credential = found.Credential().map_err(failed)?;
            let writer = DataWriter::new().map_err(failed)?;
            writer.WriteBytes(challenge).map_err(failed)?;
            let data = writer.DetachBuffer().map_err(failed)?;
            let signed = credential.RequestSignAsync(&data).and_then(|op| op.get()).map_err(failed)?;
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
            let _ = KeyCredentialManager::DeleteAsync(&name()).and_then(|op| op.get());
            Ok(())
        }
    }
}

// -- macOS ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
fn platform() -> Result<Box<dyn Presence>, PresenceError> {
    Ok(Box::new(mac::Mac))
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Entry, fresh, no_gate};
    use crate::presence_key::{self, KEY_LEN, Kept, Kind, Presence, PresenceError, Probe, Sealer, wipe};
    use security_framework::access_control::{ProtectionMode, SecAccessControl};
    use security_framework::item::{ItemClass, ItemSearchOptions, KeyClass, Location, Reference, SearchResult};
    use security_framework::key::{Algorithm, GenerateKeyOptions, KeyType, SecKey, Token};
    use security_framework::passwords::{
        AccessControlOptions, PasswordOptions, delete_generic_password_options, generic_password, set_generic_password_options,
    };

    /// The enclave key's label, and the ACL'd item's service.
    const LABEL: &str = "im.another.desktop.presence";

    /// [`LABEL`], the profile's own under `--profile NAME` (profile.rs).
    fn label() -> String {
        crate::profile::scoped(LABEL)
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
    /// out. Only the real cancel codes (the review of 2026-10-20, finding
    /// 13): errSecUserCanceled, and LAError's userCancel / systemCancel only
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

    fn enclave_keys() -> ItemSearchOptions {
        let mut o = ItemSearchOptions::new();
        o.class(ItemClass::key()).key_class(KeyClass::private()).label(&label()).ignore_legacy_keychains();
        o
    }

    /// The enclave as presence_key's [`Sealer`].
    pub struct Enclave;

    impl Enclave {
        fn key(&self) -> Result<SecKey, PresenceError> {
            let mut o = enclave_keys();
            o.load_refs(true);
            let found = o.search().map_err(|e| {
                if e.code() == ERR_SEC_ITEM_NOT_FOUND {
                    PresenceError::Unavailable("the Secure Enclave key is gone".into())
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
                .ok_or_else(|| PresenceError::Unavailable("the Secure Enclave key is gone".into()))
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
                .set_label(label())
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
            match enclave_keys().delete() {
                Ok(()) => Ok(()),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }
    }

    /// The data-protection keychain item whose access control asks for the
    /// user's presence: reading it is the prompt.
    pub struct AclItem;

    fn acl_options() -> PasswordOptions {
        let mut o = PasswordOptions::new_generic_password(&label(), super::PRESENCE_ENTRY);
        o.use_protected_keychain();
        o
    }

    impl Kept for AclItem {
        fn get(&self) -> Result<Option<Vec<u8>>, PresenceError> {
            match generic_password(acl_options()) {
                Ok(bytes) => Ok(Some(bytes)),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
                // Only the person's own cancel is one (finding 13); a failed
                // authentication is said.
                Err(e) if e.code() == ERR_SEC_USER_CANCELED => Err(PresenceError::Cancelled),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }

        fn set(&self, bytes: &[u8]) -> Result<(), PresenceError> {
            // An access control is set when the item is made, so it is made afresh.
            self.delete()?;
            let mut o = acl_options();
            o.set_access_control(access(AccessControlOptions::USER_PRESENCE)?);
            set_generic_password_options(bytes, o).map_err(|e| PresenceError::Unavailable(e.to_string()))
        }

        fn delete(&self) -> Result<(), PresenceError> {
            match delete_generic_password_options(acl_options()) {
                Ok(()) => Ok(()),
                Err(e) if e.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
                Err(e) => Err(PresenceError::Failed(e.to_string())),
            }
        }
    }

    /// LocalAuthentication's prompt with `reason`, for the plain fallback:
    /// Touch ID, else the login password (as src/system_lock.rs asks).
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
            context.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &NSString::from_str(reason), &reply)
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
    fn kept() -> Result<Entry, PresenceError> {
        super::entry(super::PRESENCE_ENTRY)
    }

    pub struct Mac;

    impl Mac {
        fn held(&self) -> Result<Held, PresenceError> {
            Ok(match kept()?.get()? {
                None => Held::Nothing,
                Some(b) if b == ACL_MARKER => Held::Acl,
                Some(mut b) if b.len() == KEY_LEN => {
                    // K2 itself: looked at for its length only.
                    wipe(&mut b);
                    Held::Plain
                }
                Some(_) => Held::Sealed,
            })
        }

        /// The fallback chain behind `create`, for the one fresh K2.
        fn create_from(&self, reason: &str, k: &[u8; KEY_LEN]) -> Result<[u8; KEY_LEN], PresenceError> {
            match (presence_key::Sealed { kept: kept()?, sealer: Enclave }).create_with(reason, k) {
                Ok(k) => {
                    let _ = AclItem.delete();
                    return Ok(k);
                }
                Err(PresenceError::Cancelled) => return Err(PresenceError::Cancelled),
                Err(e) => eprintln!("anotherim: no Secure Enclave key ({e}); trying the keychain's access control"),
            }
            let _ = Enclave.forget();
            match presence_key::create_plain(&AclItem, k) {
                Ok(k) => {
                    kept()?.set(ACL_MARKER)?;
                    return Ok(k);
                }
                Err(PresenceError::Cancelled) => return Err(PresenceError::Cancelled),
                Err(e) => eprintln!("anotherim: no keychain access control ({e}); keeping the key behind the system prompt"),
            }
            let _ = AclItem.delete();
            la_gate(reason)?;
            presence_key::create_plain(&kept()?, k)
        }
    }

    impl Presence for Mac {
        /// What is kept decides (the review of 2026-10-20, finding 10): the
        /// sealed blob is the enclave, the marker the keychain's access
        /// control, the bare 32 bytes the plain entry -- whatever a
        /// throwaway key would say today, since `create` may have fallen
        /// back on the day it ran. Only with nothing kept is the enclave
        /// asked with a throwaway key (`enclave_possible`): a signed build
        /// says `secure-enclave`, an ad-hoc one the keychain's access
        /// control, which is where `create` is expected to land; the page
        /// probes again after `create` and reads the kept kind then.
        fn probe(&self) -> Probe {
            match self.held() {
                Err(PresenceError::Unavailable(_)) => Probe::NONE,
                Ok(Held::Sealed) => Probe { available: true, hardware: true, kind: Kind::SecureEnclave },
                Ok(Held::Acl) => Probe { available: true, hardware: false, kind: Kind::KeychainAcl },
                Ok(Held::Plain) => Probe { available: true, hardware: false, kind: Kind::SecretService },
                Ok(Held::Nothing) if enclave_possible() => Probe { available: true, hardware: true, kind: Kind::SecureEnclave },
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

        fn read(&self, reason: &str) -> Result<Option<[u8; KEY_LEN]>, PresenceError> {
            match self.held()? {
                Held::Nothing => Ok(None),
                Held::Sealed => (presence_key::Sealed { kept: kept()?, sealer: Enclave }).read(reason),
                Held::Acl => (presence_key::Plain { kept: AclItem, kind: Kind::KeychainAcl, gate: no_gate, prompts: true }).read(reason),
                Held::Plain => (presence_key::Plain { kept: kept()?, kind: Kind::SecretService, gate: la_gate, prompts: true }).read(reason),
            }
        }

        fn delete(&self) -> Result<(), PresenceError> {
            let _ = AclItem.delete();
            let _ = Enclave.forget();
            kept()?.delete()
        }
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
fn platform() -> Result<Box<dyn Presence>, PresenceError> {
    Err(PresenceError::Unavailable("none on Android (PresenceUnlock.kt)".into()))
}

// -- the commands --------------------------------------------------------------------

/// Off the runtime's threads: a prompt waits for the person.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

fn presence() -> Result<Box<dyn Presence>, String> {
    #[cfg(not(target_os = "android"))]
    presence_key::set_fresh(fresh);
    platform().map_err(|e| e.to_string())
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[derive(serde::Serialize)]
pub struct ProbeReply {
    available: bool,
    hardware: bool,
    kind: &'static str,
}

impl From<Probe> for ProbeReply {
    fn from(p: Probe) -> Self {
        ProbeReply { available: p.available, hardware: p.hardware, kind: p.kind.as_str() }
    }
}

/// `{available, hardware, kind}`; none where nothing answers. Never prompts.
#[tauri::command]
pub async fn presence_key_probe() -> ProbeReply {
    blocking(|| Ok(presence().map(|p| p.probe()).unwrap_or(Probe::NONE)))
        .await
        .unwrap_or(Probe::NONE)
        .into()
}

/// K2 for the page, with whether a prompt stood in front of it (the review
/// of 2026-10-20, finding 4): the page lets the app lock take the answer as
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

/// A new K2 after the person's proof, kept (replacing any), `{key, prompted}`
/// with the key in base64 for `storage split -mainKey` / `set_device_key
/// -mainKey`. Exactly `cancelled` when the person backed out.
#[tauri::command]
pub async fn presence_key_create(reason: String) -> Result<KeyReply, String> {
    blocking(move || {
        let p = presence()?;
        p.create(&reason).map(|k| reply(k, p.prompts())).map_err(|e| e.to_string())
    })
    .await
}

/// The kept K2 after the person's proof, `{key, prompted}`, or null when
/// none is kept (a Hello key gone included: nothing is made on a read).
#[tauri::command]
pub async fn presence_key_read(reason: String) -> Result<Option<KeyReply>, String> {
    blocking(move || {
        let p = presence()?;
        p.read(&reason).map(|k| k.map(|k| reply(k, p.prompts()))).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn presence_key_delete() -> Result<(), String> {
    blocking(|| presence()?.delete().map_err(|e| e.to_string())).await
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
}
