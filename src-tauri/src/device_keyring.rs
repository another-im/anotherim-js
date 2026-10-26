//! The page's commands for the store's device key (`src/device_key.rs` has
//! the rules) over the `keyring` crate: Secret Service on Linux (the Flatpak
//! through `--talk-name=org.freedesktop.secrets`), the Keychain on macOS, the
//! Credential Manager on Windows. Android keeps its key behind the Keystore
//! (DeviceUnlock.kt): there the commands answer none.
//!
//! The entry `message-store-device-key` is K1 of the split-vault design
//! (2026-10-20): on a split store it opens the call tier alone, and the
//! entries beside it -- `message-store-presence-key`, and on Windows
//! `message-store-presence-challenge` -- are the presence key's
//! (src/presence_keyring.rs), which opens the messages only with the person.
//! The entry is the store's own since the audit of 2026-10-26 (finding 1):
//! `message-store-device-key.store.TAG`, TAG naming the data directory
//! (profile.rs, `store_scoped`), so the Flatpak beside the AppImage, a
//! profile, a directory given by hand each keep their own. The name from
//! before (`message-store-device-key`, or `.profile.NAME` under `--profile`)
//! is read when the store's own entry keeps nothing, so a store encrypted
//! before still opens; it is never written or removed here again. And
//! `device_key_create` hands back a key the entry keeps already rather than
//! writing a new one over it (device_key.rs, `create_kept`).

use crate::device_key::{self, Vault, VaultError};
use base64::Engine;

#[cfg(not(target_os = "android"))]
struct Keyring(keyring::Entry);

#[cfg(not(target_os = "android"))]
const SERVICE: &str = "im.another.desktop";
#[cfg(not(target_os = "android"))]
const ENTRY: &str = "message-store-device-key";

/// This store's own entry.
#[cfg(not(target_os = "android"))]
fn keyring() -> Result<Keyring, VaultError> {
    keyring::Entry::new(SERVICE, &crate::profile::store_scoped(ENTRY)).map(Keyring).map_err(map_error)
}

/// The entry under the name from before the scoping by store: read only.
#[cfg(not(target_os = "android"))]
fn legacy() -> Result<Keyring, VaultError> {
    keyring::Entry::new(SERVICE, &crate::profile::legacy_scoped(ENTRY)).map(Keyring).map_err(map_error)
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
        match self.0.get_secret() {
            Ok(bytes) => Ok(Some(bytes)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_error(e)),
        }
    }
    fn set(&self, secret: &[u8]) -> Result<(), VaultError> {
        self.0.set_secret(secret).map_err(map_error)
    }
    fn delete(&self) -> Result<(), VaultError> {
        match self.0.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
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
fn legacy() -> Result<NoVault, VaultError> {
    keyring()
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
/// means to replace it.
#[tauri::command]
pub async fn device_key_create() -> Result<String, String> {
    blocking(|| {
        let k = keyring().map_err(|e| e.to_string())?;
        let mut fresh = [0u8; device_key::KEY_LEN];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut fresh);
        let key = device_key::create_kept(&k, &fresh)?;
        Ok(b64(&key))
    })
    .await
}

/// The key kept, in base64, or null: this store's own entry, else the one
/// under the name from before the scoping by store.
#[tauri::command]
pub async fn device_key_read() -> Result<Option<String>, String> {
    blocking(|| {
        let own = keyring().map_err(|e| e.to_string())?;
        let old = legacy().ok();
        Ok(device_key::read_scoped(&own, old.as_ref().map(|o| o as &dyn Vault))?.map(|k| b64(&k)))
    })
    .await
}

/// Forget this store's own key; the entry under the name from before is
/// left, as it may be another install's.
#[tauri::command]
pub async fn device_key_delete() -> Result<(), String> {
    blocking(|| keyring().map_err(|e| e.to_string())?.delete().map_err(|e| e.to_string())).await
}
