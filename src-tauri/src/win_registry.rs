//! The few HKEY_CURRENT_USER calls the Windows shell makes: the portable
//! copy's AppUserModelId (aumid_windows.rs), the autostart's `Run` value
//! (background.rs), the `xmpp:` scheme (url_scheme.rs; the handler another
//! program set read from HKEY_CLASSES_ROOT) and the taskbar's
//! light or dark theme (tray.rs). Per-user keys
//! only, so nothing here needs an administrator. A value name of "" is a
//! key's default value.
//!
//! Compiled for x86_64-pc-windows-gnu only; what is written, and when, is
//! decided by the plain-std modules beside it, tested under `make test-shell`.

use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, REG_EXPAND_SZ, REG_ROUTINE_FLAGS, REG_SZ, REG_VALUE_TYPE, RRF_RT_ANY, RRF_RT_REG_BINARY, RRF_RT_REG_DWORD,
    RRF_RT_REG_SZ, RegDeleteKeyValueW, RegDeleteTreeW, RegGetValueW, RegSetKeyValueW,
};
use windows::core::PCWSTR;

/// `s` as a NUL-terminated UTF-16 string, the registry's REG_SZ bytes.
pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The bytes of HKCU\`key`'s value `name` of the type `flags` asks for, or
/// None when it is not there (or of another type).
fn get(key: &str, name: &str, flags: REG_ROUTINE_FLAGS) -> Option<Vec<u8>> {
    get_typed(HKEY_CURRENT_USER, key, name, flags).map(|(bytes, _)| bytes)
}

/// The bytes and the type of `root`\`key`'s value `name` of the types
/// `flags` asks for, or None when it is not there (or of another type).
fn get_typed(root: HKEY, key: &str, name: &str, flags: REG_ROUTINE_FLAGS) -> Option<(Vec<u8>, REG_VALUE_TYPE)> {
    let key_w = wide(key);
    let name_w = wide(name);
    let mut bytes = 0u32;
    // SAFETY: NUL-terminated strings that outlive the call; a size query.
    let rc = unsafe { RegGetValueW(root, PCWSTR(key_w.as_ptr()), PCWSTR(name_w.as_ptr()), flags, None, None, Some(&mut bytes)) };
    if rc != ERROR_SUCCESS {
        return None;
    }
    let mut buf = vec![0u8; bytes as usize];
    let mut kind = REG_VALUE_TYPE::default();
    // SAFETY: `buf` holds `bytes` bytes, which the call is told.
    let rc = unsafe {
        RegGetValueW(
            root,
            PCWSTR(key_w.as_ptr()),
            PCWSTR(name_w.as_ptr()),
            flags,
            Some(&mut kind),
            Some(buf.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if rc != ERROR_SUCCESS {
        return None;
    }
    buf.truncate(bytes as usize);
    Some((buf, kind))
}

/// UTF-16 little-endian bytes up to their NUL as a string.
fn text(bytes: &[u8]) -> Option<String> {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
    String::from_utf16(&units[..len]).ok()
}

/// A string value under HKEY_CLASSES_ROOT\`key` (the per-user classes
/// over the machine's, as Windows itself resolves a scheme), REG_SZ or
/// REG_EXPAND_SZ, with its `%NAME%`s expanded: what another program's
/// installer wrote for a class, in whichever of the two it chose (the
/// shell audit of 2026-11-03, D-5). RRF_RT_ANY, since a REG_EXPAND_SZ
/// filter without RRF_NOEXPAND is refused; Windows expands it, and
/// url_scheme::expand covers one that comes back as written.
pub fn read_class_str(key: &str, name: &str) -> Option<String> {
    let (bytes, kind) = get_typed(HKEY_CLASSES_ROOT, key, name, RRF_RT_ANY)?;
    if kind != REG_SZ && kind != REG_EXPAND_SZ {
        return None;
    }
    let s = text(&bytes)?;
    Some(if kind == REG_EXPAND_SZ { crate::url_scheme::expand(&s, |v| std::env::var(v).ok()) } else { s })
}

/// A REG_SZ value under HKCU\`key`, or None when it is not there.
pub fn read_sz(key: &str, name: &str) -> Option<String> {
    text(&get(key, name, RRF_RT_REG_SZ)?)
}

/// A REG_DWORD value under HKCU\`key`, or None when it is not there.
pub fn read_dword(key: &str, name: &str) -> Option<u32> {
    let bytes = get(key, name, RRF_RT_REG_DWORD)?;
    Some(u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?))
}

/// A REG_BINARY value under HKCU\`key`, or None when it is not there.
pub fn read_binary(key: &str, name: &str) -> Option<Vec<u8>> {
    get(key, name, RRF_RT_REG_BINARY)
}

fn said(rc: WIN32_ERROR, what: &str, key: &str, name: &str) -> Result<(), String> {
    if rc == ERROR_SUCCESS { Ok(()) } else { Err(format!("{what} HKCU\\{key} {name:?}: {rc:?}")) }
}

/// Write the REG_SZ value `name` under HKCU\`key`, the key made if missing.
pub fn set_sz(key: &str, name: &str, value: &str) -> Result<(), String> {
    let key_w = wide(key);
    let name_w = wide(name);
    let data = wide(value);
    // SAFETY: NUL-terminated strings; `data` is `data.len() * 2` bytes.
    let rc = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key_w.as_ptr()),
            PCWSTR(name_w.as_ptr()),
            REG_SZ.0,
            Some(data.as_ptr().cast()),
            (data.len() * 2) as u32,
        )
    };
    said(rc, "cannot write", key, name)
}

/// Remove the value `name` under HKCU\`key`; one already gone is no error.
pub fn delete_value(key: &str, name: &str) -> Result<(), String> {
    let key_w = wide(key);
    let name_w = wide(name);
    // SAFETY: NUL-terminated strings that outlive the call.
    let rc = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(key_w.as_ptr()), PCWSTR(name_w.as_ptr())) };
    if rc == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    said(rc, "cannot remove", key, name)
}

/// Remove HKCU\`key` with everything under it; one already gone is no error.
pub fn delete_tree(key: &str) -> Result<(), String> {
    // Never empty: that would empty HKCU itself.
    if key.is_empty() {
        return Err("no key named".into());
    }
    let key_w = wide(key);
    // SAFETY: a NUL-terminated subkey of HKCU that outlives the call.
    let rc = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(key_w.as_ptr())) };
    if rc == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    said(rc, "cannot remove", key, "")
}
