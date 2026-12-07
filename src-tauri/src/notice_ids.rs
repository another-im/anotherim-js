//! The bookkeeping around one chat notice's show (notify.rs `show_with`),
//! apart from the platform call so `make test-shell` compiles it alone.
//!
//! The notices' ids (chat key -> the notification server's id) are read by
//! every show, withdraw, click lookup and `any_up`. A show must not hold that
//! map's lock across the platform call: a D-Bus `Notify` that never returns
//! would then block all of them for the life of the process, every notice
//! lost from then on (push review D1). So a show reads the previous id under
//! the lock, lets it go, calls the platform, and takes the lock again to
//! keep the new id.
//!
//! Two shows still go one after the other (`gate`), so a page's notice and a
//! push's for the same chat at once replace each other rather than both
//! going up. A withdraw that comes while a show is out (`InFlight`) wins, as
//! it did when it waited for the lock: the notice that show put up is closed
//! again instead of kept.

// Android shows no notices itself (notify.rs says the same).
#![cfg_attr(target_os = "android", allow(dead_code))]

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The chat keys whose show is out at the platform now, and whether a
/// withdraw came for each meanwhile.
#[derive(Debug, Default)]
pub struct InFlight(Mutex<HashMap<String, bool>>);

impl InFlight {
    fn begin(&self, key: &str) {
        locked(&self.0).insert(key.to_owned(), false);
    }

    /// Whether a withdraw came for `key` since its show began; the show is over.
    fn end(&self, key: &str) -> bool {
        locked(&self.0).remove(key).unwrap_or(false)
    }

    /// A withdraw for `key`: a show out for it keeps nothing.
    pub fn withdrawn(&self, key: &str) {
        if let Some(w) = locked(&self.0).get_mut(key) {
            *w = true;
        }
    }

    /// The keys whose show is out now.
    pub fn keys(&self) -> Vec<String> {
        locked(&self.0).keys().cloned().collect()
    }
}

/// The ids a show reads and keeps: a chat's notices' map here, the calls'
/// list in call_notice.rs.
pub trait Kept {
    /// The id of `key`'s notice up now, to replace.
    fn previous(&self, key: &str) -> Option<u32>;
    /// `key`'s notice is up as `id`.
    fn keep(&mut self, key: String, id: u32);
}

impl Kept for HashMap<String, u32> {
    fn previous(&self, key: &str) -> Option<u32> {
        self.get(key).copied()
    }
    fn keep(&mut self, key: String, id: u32) {
        self.insert(key, id);
    }
}

/// Show `key`'s notice: `show` gets the id of the one up for the chat (to
/// replace) and answers the new one's, called with `ids` unlocked; `close`
/// takes down the new one when a withdraw came meanwhile. `gate` keeps shows
/// one at a time.
pub fn show_unlocked<K: Kept>(
    ids: &Mutex<K>,
    flight: &InFlight,
    gate: &Mutex<()>,
    key: String,
    show: impl FnOnce(Option<u32>) -> Result<Option<u32>, String>,
    close: impl FnOnce(u32),
) -> Result<(), String> {
    let _one = locked(gate);
    flight.begin(&key);
    let previous = match ids.lock() {
        Ok(m) => m.previous(&key),
        Err(_) => {
            flight.end(&key);
            return Err("notices lock poisoned".into());
        }
    };
    let shown = show(previous);
    let withdrawn = flight.end(&key);
    if let Some(id) = shown? {
        if withdrawn {
            close(id);
        } else {
            ids.lock().map_err(|_| "notices lock poisoned")?.keep(key, id);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    #[derive(Default)]
    struct Fix {
        ids: Mutex<HashMap<String, u32>>,
        flight: InFlight,
        gate: Mutex<()>,
    }

    impl Fix {
        fn show(&self, key: &str, f: impl FnOnce(Option<u32>) -> Result<Option<u32>, String>) -> (Result<(), String>, Option<u32>) {
            let mut closed = None;
            let r = show_unlocked(&self.ids, &self.flight, &self.gate, key.to_owned(), f, |id| closed = Some(id));
            (r, closed)
        }

        fn id(&self, key: &str) -> Option<u32> {
            self.ids.lock().unwrap().get(key).copied()
        }
    }

    #[test]
    fn the_ids_are_not_locked_while_the_platform_shows() {
        let fix = Fix::default();
        fix.ids.lock().unwrap().insert("other".into(), 3);
        let (r, closed) = fix.show("k", |prev| {
            // a withdraw, a click lookup or any_up gets through meanwhile
            assert!(fix.ids.try_lock().is_ok());
            assert_eq!(prev, None);
            Ok(Some(5))
        });
        assert!(r.is_ok());
        assert_eq!(closed, None);
        assert_eq!(fix.id("k"), Some(5));
        // the next show replaces it
        let (_, _) = fix.show("k", |prev| {
            assert_eq!(prev, Some(5));
            Ok(Some(6))
        });
        assert_eq!(fix.id("k"), Some(6));
        assert!(fix.flight.keys().is_empty());
    }

    #[test]
    fn a_withdraw_while_the_show_is_out_closes_what_it_put_up() {
        let fix = Fix::default();
        let (r, closed) = fix.show("k", |_| {
            assert_eq!(fix.flight.keys(), vec!["k".to_owned()]);
            // the withdraw of the chat, as notify.rs's withdraw_key does it
            fix.flight.withdrawn("k");
            fix.ids.lock().unwrap().remove("k");
            Ok(Some(9))
        });
        assert!(r.is_ok());
        assert_eq!(closed, Some(9));
        assert_eq!(fix.id("k"), None);
        // another chat's withdraw is not this one's
        let (_, closed) = fix.show("k", |_| {
            fix.flight.withdrawn("j");
            Ok(Some(10))
        });
        assert_eq!(closed, None);
        assert_eq!(fix.id("k"), Some(10));
        // a withdraw with no show out marks nothing for the next one
        fix.flight.withdrawn("k");
        let (_, closed) = fix.show("k", |_| Ok(Some(11)));
        assert_eq!(closed, None);
        assert_eq!(fix.id("k"), Some(11));
    }

    #[test]
    fn a_failed_show_keeps_nothing_and_leaves_no_show_out() {
        let fix = Fix::default();
        let (r, closed) = fix.show("k", |_| Err("Notify failed: timed out".into()));
        assert_eq!(r, Err("Notify failed: timed out".to_owned()));
        assert_eq!(closed, None);
        assert_eq!(fix.id("k"), None);
        assert!(fix.flight.keys().is_empty());
        // a platform that keeps no id (a notice it cannot replace)
        let (r, _) = fix.show("k", |_| Ok(None));
        assert!(r.is_ok());
        assert_eq!(fix.id("k"), None);
    }

    #[test]
    fn two_shows_at_once_go_one_after_the_other() {
        let fix = Arc::new(Fix::default());
        let (started, wait) = mpsc::channel();
        let a = {
            let fix = fix.clone();
            std::thread::spawn(move || {
                fix.show("k", |_| {
                    started.send(()).unwrap();
                    std::thread::sleep(Duration::from_millis(50));
                    Ok(Some(7))
                })
            })
        };
        wait.recv().unwrap();
        // the second show for the chat replaces the first's, never both up
        let (r, _) = fix.show("k", |prev| {
            assert_eq!(prev, Some(7));
            Ok(Some(8))
        });
        assert!(r.is_ok());
        assert!(a.join().unwrap().0.is_ok());
        assert_eq!(fix.id("k"), Some(8));
    }
}
