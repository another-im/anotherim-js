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
//! Under `--profile NAME` (profile.rs) the entry is the profile's own,
//! `message-store-device-key.profile.NAME`; the default profile's is the
//! name above, so an existing install keeps its key.

use crate::device_key::{self, Vault, VaultError};
use base64::Engine;

#[cfg(not(target_os = "android"))]
struct Keyring(keyring::Entry);

#[cfg(not(target_os = "android"))]
fn keyring() -> Result<Keyring, VaultError> {
    keyring::Entry::new("im.another.desktop", &crate::profile::scoped("message-store-device-key")).map(Keyring).map_err(map_error)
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

/// A new key, kept (replacing any) and answered in base64 for `storage set_device_key`.
#[tauri::command]
pub async fn device_key_create() -> Result<String, String> {
    blocking(|| {
        let k = keyring().map_err(|e| e.to_string())?;
        let mut fresh = [0u8; device_key::KEY_LEN];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut fresh);
        device_key::create(&k, &fresh)?;
        Ok(b64(&fresh))
    })
    .await
}

/// The key kept, in base64, or null.
#[tauri::command]
pub async fn device_key_read() -> Result<Option<String>, String> {
    blocking(|| Ok(device_key::read(&keyring().map_err(|e| e.to_string())?)?.map(|k| b64(&k)))).await
}

#[tauri::command]
pub async fn device_key_delete() -> Result<(), String> {
    blocking(|| keyring().map_err(|e| e.to_string())?.delete().map_err(|e| e.to_string())).await
}
