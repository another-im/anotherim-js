//! What a push's notice says on the desktop and Android shells, as
//! `ui/src/push/notice.ts` words it in the browser: plain `std`, tested alone
//! under `make test-shell` like `outbox.rs`.
//!
//! A push never carries a message's text. mod_apush seals only who, how many
//! and what (push_crypto.rs `summary_of` reads its JSON). The notice is the
//! sender -- the server's name for them (the roster's, a room's bookmark),
//! else the address's local part; "nick · room" in a room -- as its title and
//! "3 new messages" as its body, or "Call from ..." for a call; with no
//! summary (no envelope, or one that does not open) it says only that
//! something came, for which account. English, as the shells' notices are:
//! the page mirrors them no language.

// A push is opened and worded on Linux (the D-Bus connector) and Android
// (push_android.rs, which uses only part of it); macOS and Windows receive
// none, so the code is unused there and says so once rather than per item.
#![cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]

/// The summary inside a sealed push.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Summary {
    /// The sender's bare JID (a room's for a groupchat), or empty.
    pub sender: String,
    /// Messages from that sender pushed since the device was last online;
    /// 1 when the summary has no count (an older server).
    pub count: u32,
    /// `kind=call`: a XEP-0353 propose.
    pub call: bool,
    /// The roster's name for the contact, or the room's in the bookmarks.
    pub name: String,
    /// In a room, who wrote.
    pub nick: String,
    /// The account the push is for (mod_apush's `account`): what names it
    /// where the push carries no tag of ours, as over FCM.
    pub account: String,
}

/// "1 new message", "3 new messages".
pub fn new_messages(count: u32) -> String {
    if count <= 1 { "1 new message".to_owned() } else { format!("{count} new messages") }
}

/// The notice a push becomes: (title, body). `kind` is the push body's own
/// (apushd's `call` for a call), `acc` the account its tag names.
pub fn notice(kind: &str, acc: &str, summary: Option<&Summary>) -> (String, String) {
    let sender = summary.map(|s| s.sender.as_str()).unwrap_or("");
    let local = sender.split('@').next().filter(|s| !s.is_empty()).unwrap_or(sender);
    let named = summary.map(|s| s.name.as_str()).filter(|n| !n.is_empty()).unwrap_or(local).to_owned();
    if kind == "call" || summary.is_some_and(|s| s.call) {
        let who = named;
        let title = if who.is_empty() { "Incoming call".to_owned() } else { format!("Call from {who}") };
        return (title, "Open another.im to answer.".to_owned());
    }
    if sender.is_empty() {
        let text = "New message".to_owned();
        return ("another.im".to_owned(), if acc.is_empty() { text } else { format!("{text} ({acc})") });
    }
    let who = match summary.map(|s| s.nick.as_str()).filter(|n| !n.is_empty()) {
        Some(nick) => format!("{nick} · {named}"),
        None => named,
    };
    (who, new_messages(summary.map(|s| s.count).unwrap_or(1)))
}

/// How long after a chat's push notice rang another push for that chat only
/// replaces it, silently. The server can push one message several times in a
/// burst -- an announcement from the server itself reached each of an
/// account's sessions and their carbons, and every copy was pushed: three
/// alerts for one message (2026-10-05) -- and nothing in a push says which
/// message it is, so a burst for one chat rings once.
pub const REPEAT_WINDOW_MS: i64 = 10_000;

/// Whether a push rings: always when the chat has no notice up (none yet, or
/// withdrawn because it was read), else only once the window since the last
/// ring has passed.
pub fn rings_again(last: Option<i64>, showing: bool, now: i64) -> bool {
    match last {
        Some(t) if showing && now >= t && now - t < REPEAT_WINDOW_MS => false,
        _ => true,
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_burst_for_one_chat_rings_once() {
        let t0 = 1_000_000;
        // nothing up yet: rings
        assert!(rings_again(None, false, t0));
        // the same chat pushed again while its notice is up: replaced, not rung
        assert!(!rings_again(Some(t0), true, t0 + 200));
        assert!(!rings_again(Some(t0), true, t0 + REPEAT_WINDOW_MS - 1));
        // after the window, a new push rings again
        assert!(rings_again(Some(t0), true, t0 + REPEAT_WINDOW_MS));
        // read (the notice withdrawn): the next push rings at once
        assert!(rings_again(Some(t0), false, t0 + 1));
        // a clock that went back is no reason to stay quiet
        assert!(rings_again(Some(t0), true, t0 - 5));
    }

    use super::*;

    fn s(sender: &str, count: u32) -> Summary {
        Summary { sender: sender.into(), count, ..Default::default() }
    }

    #[test]
    fn counts_and_never_quotes() {
        assert_eq!(notice("message", "ann@another.im", Some(&s("pavel@another.im", 1))), ("pavel".into(), "1 new message".into()));
        assert_eq!(notice("message", "ann@another.im", Some(&s("pavel@another.im", 3))), ("pavel".into(), "3 new messages".into()));
        assert_eq!(notice("message", "ann@another.im", None), ("another.im".into(), "New message (ann@another.im)".into()));
        assert_eq!(notice("message", "", None), ("another.im".into(), "New message".into()));
        assert_eq!(new_messages(0), "1 new message");
        assert_eq!(new_messages(21), "21 new messages");
    }

    #[test]
    fn names_as_the_server_does() {
        let named = Summary { name: "Pavel".into(), ..s("pavel@another.im", 2) };
        assert_eq!(notice("message", "", Some(&named)), ("Pavel".into(), "2 new messages".into()));
        let room = Summary { name: "Team".into(), nick: "carol".into(), ..s("team@conf.another.im", 1) };
        assert_eq!(notice("message", "", Some(&room)).0, "carol · Team");
    }

    #[test]
    fn rings_for_a_call() {
        let caller = s("mira@example.org", 1);
        assert_eq!(notice("call", "", Some(&caller)).0, "Call from mira");
        assert_eq!(notice("message", "", Some(&Summary { call: true, ..caller.clone() })), ("Call from mira".into(), "Open another.im to answer.".into()));
        assert_eq!(notice("call", "", Some(&Summary { name: "Mira".into(), ..caller })).0, "Call from Mira");
        assert_eq!(notice("call", "ann@another.im", None).0, "Incoming call");
    }
}
