//! `--uninstall-data` on Windows (uninstall.rs): the keys, the folders, and
//! a box that says what is left.

use crate::profile::{self, Os, Store};

/// The entries this app keeps for a store, by their base names
/// (device_keyring.rs, presence_keyring.rs).
const ENTRIES: [&str; 3] = ["message-store-device-key", "message-store-presence-key", "message-store-presence-challenge"];

/// The names of the keys of the stores in the app's own folders: the
/// default one's and each profile's, as `store_scoped` and `rc1_scoped`
/// name them. Not the ones from before the scoping by store, which may be
/// those of a store in a directory given by hand; with the messages gone
/// they open nothing here.
fn key_names(base: &str) -> Vec<String> {
    let var = |k: &str| std::env::var(k).ok();
    let mut all = vec![None];
    all.extend(crate::uninstall::profiles(var).into_iter().filter(|p| profile::valid(p)).map(Some));
    let mut out = Vec::new();
    for p in &all {
        let Some(store) = Store::for_args(&[], p.as_deref(), Os::Windows, profile::APP_NAME, var) else { continue };
        out.push(profile::store_scoped_for(base, Some(&store), p.as_deref(), Os::Windows));
        out.push(profile::rc1_scoped_for(base, Some(&store.data), p.as_deref()));
    }
    out.sort();
    out.dedup();
    out
}

/// Delete it all; the process's exit code: 0, or 1 when something is left.
pub fn run() -> i32 {
    let mut left = Vec::new();
    // The keys first: their names are over the folders as they are, and a
    // folder that cannot go then holds messages nothing opens.
    for name in ENTRIES.iter().flat_map(|e| key_names(e)) {
        match keyring::Entry::new(crate::device_keyring::SERVICE, &name).and_then(|e| e.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => left.push(format!("{name}: {e}")),
        }
    }
    for name in key_names(crate::presence_keyring::HELLO_NAME) {
        crate::presence_keyring::forget_hello(&name);
    }
    left.extend(crate::uninstall::run(|k| std::env::var(k).ok(), 10, std::time::Duration::from_millis(500)));
    if left.is_empty() {
        return 0;
    }
    crate::log_windows::say_data_left(&left.join("\n"));
    1
}
