//! The page's commands for the store's device key (`src/device_key.rs` has
//! the rules) over the `keyring` crate: Secret Service on Linux (the Flatpak
//! through `--talk-name=org.freedesktop.secrets`), the Keychain on macOS, the
//! Credential Manager on Windows. Android keeps its key behind the Keystore
//! (DeviceUnlock.kt): there the commands answer none.
//!
//! The entry `message-store-device-key` is K1 of the split vault: on a
//! split store it opens the call tier alone, and the
//! entries beside it -- `message-store-presence-key`, and on Windows
//! `message-store-presence-challenge` -- are the presence key's
//! (src/presence_keyring.rs), which opens the messages only with the person.
//! The entry is the store's own: `message-store-device-key.store.TAG`, TAG naming the data directory
//! (profile.rs, `store_scoped`), so the Flatpak beside the AppImage, a
//! profile, a directory given by hand each keep their own. TAG is over
//! the directory normalised, with a config
//! directory given by hand folded in. The names from before -- the one
//! 0.7.5-rc1 gave the store (its directory as spelled), then
//! `message-store-device-key`, or `.profile.NAME` under `--profile` -- are
//! read in that order when the store's own entry keeps nothing, so a store
//! encrypted before still opens; they are never written or removed here. And
//! `device_key_create` hands back a key the entry keeps already rather than
//! writing a new one over it (device_key.rs, `create_kept`).

use crate::device_key::{self, Vault, VaultError};
use base64::Engine;

/// An entry and its name, read through this process's cache
/// (kept_cache.rs): K1 is asked of the keychain once per process, not at
/// every probe and read.
#[cfg(not(target_os = "android"))]
struct Keyring {
    entry: keyring::Entry,
    name: String,
}

#[cfg(not(target_os = "android"))]
impl Keyring {
    fn named(name: String) -> Result<Self, VaultError> {
        keyring::Entry::new(SERVICE, &name).map(|entry| Keyring { entry, name }).map_err(map_error)
    }
}

#[cfg(not(target_os = "android"))]
pub(crate) const SERVICE: &str = "im.another.desktop";
#[cfg(not(target_os = "android"))]
const ENTRY: &str = "message-store-device-key";

/// This store's own entry.
#[cfg(not(target_os = "android"))]
fn keyring() -> Result<Keyring, VaultError> {
    Keyring::named(crate::profile::store_scoped(ENTRY))
}

/// The entries under the names from before, read only, in the order they
/// are tried: the one 0.7.5-rc1 gave the store (profile.rs, `rc1_scoped`),
/// then the one from before the scoping by store.
#[cfg(not(target_os = "android"))]
fn older() -> Vec<Keyring> {
    [crate::profile::rc1_scoped(ENTRY), crate::profile::legacy_scoped(ENTRY)]
        .iter()
        .filter_map(|name| Keyring::named(name.clone()).ok())
        .collect()
}

#[cfg(not(target_os = "android"))]
fn map_error(e: keyring::Error) -> VaultError {
    match e {
        keyring::Error::NoStorageAccess(err) | keyring::Error::PlatformFailure(err) => VaultError::Unavailable(err.to_string()),
        other => VaultError::Failed(other.to_string()),
    }
}

#[cfg(not(target_os = "android"))]
impl Vault for Keyring {
    fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
        let got = crate::kept_cache::global().read(&self.name, |_| false, || {
            crate::lock_log::note(&format!("keychain read {}", self.name));
            match self.entry.get_secret() {
                Ok(bytes) => Ok(Some(bytes)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(map_error(e)),
            }
        });
        if let Err(e) = &got {
            crate::lock_log::note(&format!("keychain read {} failed: {e}", self.name));
        }
        got
    }
    fn set(&self, secret: &[u8]) -> Result<(), VaultError> {
        crate::kept_cache::global().written(&self.name);
        crate::lock_log::note(&format!("keychain write {}", self.name));
        let set = crate::secret_bytes::set(&self.entry, secret).map_err(map_error);
        if let Err(e) = &set {
            crate::lock_log::note(&format!("keychain write {} failed: {e}", self.name));
        }
        set
    }
    fn delete(&self) -> Result<(), VaultError> {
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

/// Android keeps the device key on its own side (DeviceUnlock.kt); here there is none.
#[cfg(target_os = "android")]
enum NoVault {}

#[cfg(target_os = "android")]
impl Vault for NoVault {
    fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
        match *self {}
    }
    fn set(&self, _: &[u8]) -> Result<(), VaultError> {
        match *self {}
    }
    fn delete(&self) -> Result<(), VaultError> {
        match *self {}
    }
}

#[cfg(target_os = "android")]
fn keyring() -> Result<NoVault, VaultError> {
    Err(VaultError::Unavailable("none on Android".into()))
}

#[cfg(target_os = "android")]
fn older() -> Vec<NoVault> {
    Vec::new()
}

/// Off the runtime's threads: Secret Service is D-Bus round trips, and an unlock prompt may wait.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[tauri::command]
pub async fn device_key_probe() -> bool {
    blocking(|| Ok(keyring().map(|k| device_key::probe(&k)).unwrap_or(false))).await.unwrap_or(false)
}

/// This store's key in base64 for `storage set_device_key`: the one its
/// entry keeps, else a new one, kept. Never written over a kept one
/// (`device_key::create_kept`); the page forgets the old key first where it
/// means to replace it. `plain`: the page is about to encrypt a plaintext
/// store, so an entry that is no key (the empty item a Secret Service left
/// when it refused an earlier write) may be written over.
#[tauri::command]
pub async fn device_key_create(plain: Option<bool>) -> Result<String, String> {
    blocking(move || {
        let k = keyring().map_err(|e| e.to_string())?;
        let mut fresh = [0u8; device_key::KEY_LEN];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut fresh);
        let key = device_key::create_kept(&k, &fresh, plain.unwrap_or(false), |why| crate::lock_log::note(&format!("device key create: {why}")));
        if let Err(e) = &key {
            crate::lock_log::note(&format!("device key create failed: {e}"));
        }
        Ok(b64(&key?))
    })
    .await
}

/// The key kept, in base64, or null: this store's own entry, else the one
/// under the name 0.7.5-rc1 gave it, else the one from before the scoping
/// by store.
#[tauri::command]
pub async fn device_key_read() -> Result<Option<String>, String> {
    blocking(|| {
        let own = keyring().map_err(|e| e.to_string())?;
        let old = older();
        let old: Vec<&dyn Vault> = old.iter().map(|o| o as &dyn Vault).collect();
        Ok(device_key::read_scoped(&own, &old)?.map(|k| b64(&k)))
    })
    .await
}

/// Forget this store's own key; the entries under the names from before are
/// left, as they may be another install's (rc1's name included: another
/// spelling of a directory is no proof it is this store's).
#[tauri::command]
pub async fn device_key_delete() -> Result<(), String> {
    blocking(|| keyring().map_err(|e| e.to_string())?.delete().map_err(|e| e.to_string())).await
}
