//! The `xmpp:` scheme and the Default apps entry written at start on
//! Windows (url_scheme.rs says what and when). Every failure is said once
//! and is no reason not to start.

use std::path::Path;

use crate::url_scheme::{self, SCHEME};
use crate::win_registry;

/// At start, once the profile is known: skipped for an instance with a
/// store of its own, whose links go to the default instance.
pub fn at_start() {
    if crate::profile::own_store() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    let exe = exe.to_string_lossy().into_owned();
    let mut wanted = url_scheme::default_apps_values(&exe);
    // The handler in effect, whoever wrote it: ours or another client's
    // under HKCU, or a machine-wide install's under HKLM.
    let current = win_registry::read_class_str(&format!(r"{SCHEME}\shell\open\command"), "");
    if url_scheme::may_claim(current.as_deref(), &exe, |p| Path::new(p).is_file()) {
        wanted.extend(url_scheme::scheme_values(&exe));
    } else if crate::app::tracing() {
        eprintln!("anotherim: xmpp: links open {current:?}; left as they are");
    }
    for (key, name, data) in url_scheme::to_write(wanted, win_registry::read_sz) {
        if let Err(e) = win_registry::set_sz(&key, name, &data) {
            eprintln!("anotherim: the xmpp: scheme's registration: {e}");
        }
    }
}
