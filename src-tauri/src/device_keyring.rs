//! The page's commands for the store's device key (`src/device_key.rs` has
//! the rules): the `keyring` crate's credential store behind
//! `device_key::Vault` -- Secret Service on Linux (in the Flatpak through
//! `--talk-name=org.freedesktop.secrets`, flatpak/im.another.desktop.yml),
//! the Keychain on macOS, the Credential Manager on Windows.
//!
//! - `device_key_probe` answers whether there is a credential store at all,
//!   which decides whether the first start offers to encrypt the store;
//! - `device_key_create` draws 32 random bytes, keeps them (replacing any)
//!   and answers them in base64 for `storage set_device_key`;
//! - `device_key_read` answers the key kept, or null, for `storage unlock
//!   -key` before the passphrase is asked for;
//! - `device_key_delete` forgets it.
//!
//! Android has no such store here (its key is DeviceUnlock.kt's, behind the
//! Keystore): the commands answer "none" there.

use crate::device_key::{self, Vault, VaultError};

#[cfg(not(target_os = "android"))]
const SERVICE: &str = "im.another.desktop";
#[cfg(not(target_os = "android"))]
const USER: &str = "message-store-device-key";

#[cfg(not(target_os = "android"))]
struct Keyring(keyring::Entry);

#[cfg(not(target_os = "android"))]
fn keyring() -> Result<Keyring, VaultError> {
    keyring::Entry::new(SERVICE, USER).map(Keyring).map_err(map_error)
}

#[cfg(not(target_os = "android"))]
fn map_error(e: keyring::Error) -> VaultError {
    match e {
        keyring::Error::NoStorageAccess(err) => VaultError::Unavailable(err.to_string()),
        keyring::Error::PlatformFailure(err) => VaultError::Unavailable(err.to_string()),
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

/// Android: no credential store of the shell's.
#[cfg(target_os = "android")]
struct Keyring;

#[cfg(target_os = "android")]
fn keyring() -> Result<Keyring, VaultError> {
    Err(VaultError::Unavailable("no credential store on Android (DeviceUnlock.kt keeps its key)".into()))
}

#[cfg(target_os = "android")]
impl Vault for Keyring {
    fn get(&self) -> Result<Option<Vec<u8>>, VaultError> {
        Err(VaultError::Unavailable("none".into()))
    }
    fn set(&self, _: &[u8]) -> Result<(), VaultError> {
        Err(VaultError::Unavailable("none".into()))
    }
    fn delete(&self) -> Result<(), VaultError> {
        Ok(())
    }
}

/// The credential store is asked off the runtime's threads: Secret Service
/// is D-Bus round trips, and an unlock prompt may sit there a while.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn device_key_probe() -> bool {
    blocking(|| keyring().map(|k| device_key::probe(&k)).unwrap_or(false)).await.unwrap_or(false)
}

#[tauri::command]
pub async fn device_key_create() -> Result<String, String> {
    blocking(|| {
        let k = keyring().map_err(|e| e.to_string())?;
        let mut fresh = [0u8; device_key::KEY_LEN];
        fill_random(&mut fresh);
        device_key::create(&k, &fresh)
    })
    .await?
}

#[tauri::command]
pub async fn device_key_read() -> Result<Option<String>, String> {
    blocking(|| device_key::read(&keyring().map_err(|e| e.to_string())?)).await?
}

#[tauri::command]
pub async fn device_key_delete() -> Result<(), String> {
    blocking(|| device_key::delete(&keyring().map_err(|e| e.to_string())?)).await?
}

fn fill_random(buf: &mut [u8]) {
    use rand::RngCore;
    rand::rngs::OsRng.fill_bytes(buf);
}
