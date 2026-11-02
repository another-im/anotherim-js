//! The app's AppUserModelID on Windows (aumid.rs): the process says it is
//! `im.another.messenger` before any window, so the taskbar groups it as
//! the installer's shortcut does, and a portable copy registers the ID's
//! name and icon under HKEY_CURRENT_USER. Every failure is said once and
//! is no reason not to start: the toasts then go up without our name.

use std::path::Path;

use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegGetValueW, RegSetKeyValueW};
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::core::{HSTRING, PCWSTR};

use crate::aumid::{AUMID, icon_to_register, installed_shortcut, key_path, stale, to_write, values, wide};

/// At start, before the window: the process's ID, then the portable
/// copy's registration.
pub fn at_start() {
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(AUMID)) } {
        eprintln!("anotherim: the process's AppUserModelID was not set: {e}");
    }
    let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) else { return };
    let shortcut = std::env::var_os("APPDATA").map(|a| installed_shortcut(Path::new(&a)));
    let Some(icon) = icon_to_register(&dir, shortcut.as_deref(), Path::exists) else {
        // Not this copy's to register: a key a portable copy left with its
        // icon gone since is removed, so no toast is headed with a blank one.
        let path = key_path(AUMID);
        if stale(crate::win_registry::read_sz(&path, "IconUri").as_deref(), Path::exists) {
            if let Err(e) = crate::win_registry::delete_tree(&path) {
                eprintln!("anotherim: a stale AppUserModelId key was not removed: {e}");
            }
        }
        return;
    };
    let key = wide(&key_path(AUMID));
    let wanted = values(&icon);
    for (name, value) in to_write(&wanted, |name| read(&key, name)) {
        let name_w = wide(name);
        let data = wide(value);
        let rc = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name_w.as_ptr()),
                REG_SZ.0,
                Some(data.as_ptr().cast()),
                (data.len() * 2) as u32,
            )
        };
        if rc != ERROR_SUCCESS {
            eprintln!("anotherim: {name} of the AppUserModelId key was not written: {rc:?}");
        }
    }
}

/// A REG_SZ value under HKCU\`key`, or None when it is not there.
fn read(key: &[u16], name: &str) -> Option<String> {
    let name_w = wide(name);
    let mut bytes = 0u32;
    let rc = unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name_w.as_ptr()), RRF_RT_REG_SZ, None, None, Some(&mut bytes)) };
    if rc != ERROR_SUCCESS || bytes < 2 {
        return None;
    }
    let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            PCWSTR(name_w.as_ptr()),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    if rc != ERROR_SUCCESS {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16(&buf[..len]).ok()
}
