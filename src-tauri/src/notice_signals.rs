//! What the one listener on the notification server's signals keeps and
//! decides (notice_bus.rs), apart from D-Bus so `make test-shell` compiles
//! it alone.
//!
//! Only the server's own signals count (B2-H1): on a build that is not our
//! Flatpak every peer of the session bus hears the broadcasts and can send
//! signals of its own, unicast to us included, and a forged
//! `ActionInvoked(id, "answer")` would answer a ringing call. The bus
//! filters broadcasts by the well-known name, but zbus matches a
//! well-known sender as any sender, and a unicast signal reaches us
//! whatever the match. So a signal is taken only from the unique name
//! that answered our last `Notify` (`answered`), forgotten when that
//! owner leaves the bus (`gone`), when every notice went with it anyway.
//!
//! The activation tokens a server sends just before a click are kept for
//! the click, at most `MAX_TOKENS` of them, the oldest dropped first.

use std::collections::VecDeque;

/// The most activation tokens kept waiting for their click.
pub const MAX_TOKENS: usize = 32;

/// A signal of the server's, as the handlers hear it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Signal {
    /// A button or the notice itself (`action` its key), with the click's
    /// activation token if the server sent one.
    Action { id: u32, action: String, token: Option<String> },
    /// The notice went (dismissed, expired, closed).
    Closed { id: u32 },
}

#[derive(Debug, Default)]
pub struct Listener {
    /// The unique name of the server that answered our last `Notify`.
    owner: Option<String>,
    tokens: VecDeque<(u32, String)>,
}

impl Listener {
    pub const fn new() -> Self {
        Listener { owner: None, tokens: VecDeque::new() }
    }

    /// A `Notify` of ours was answered by `sender`: the server's unique name.
    pub fn answered(&mut self, sender: &str) {
        if self.owner.as_deref() != Some(sender) {
            self.tokens.clear();
            self.owner = Some(sender.to_owned());
        }
    }

    /// `old` left the name org.freedesktop.Notifications (NameOwnerChanged):
    /// if it was the server we know, nothing of it counts any longer.
    pub fn gone(&mut self, old: &str) {
        if self.owner.as_deref() == Some(old) {
            self.owner = None;
            self.tokens.clear();
        }
    }

    /// The server we know is not the one on the bus we are connected to now
    /// (the bus restarted, say): whoever has its unique name is a stranger.
    pub fn forget(&mut self) {
        self.owner = None;
        self.tokens.clear();
    }

    /// Whether a signal from `sender` is the server's.
    pub fn from_server(&self, sender: Option<&str>) -> bool {
        matches!((self.owner.as_deref(), sender), (Some(o), Some(s)) if o == s)
    }

    /// `ActivationToken(id, token)` from `sender`.
    pub fn token(&mut self, sender: Option<&str>, id: u32, token: String) {
        if !self.from_server(sender) {
            return;
        }
        self.tokens.retain(|(i, _)| *i != id);
        if self.tokens.len() >= MAX_TOKENS {
            self.tokens.pop_front();
        }
        self.tokens.push_back((id, token));
    }

    fn take(&mut self, id: u32) -> Option<String> {
        let at = self.tokens.iter().position(|(i, _)| *i == id)?;
        self.tokens.remove(at).map(|(_, t)| t)
    }

    /// `ActionInvoked(id, action)` from `sender`: the click to hand on, if
    /// it is the server's.
    pub fn action(&mut self, sender: Option<&str>, id: u32, action: &str) -> Option<Signal> {
        if !self.from_server(sender) {
            return None;
        }
        let token = self.take(id);
        Some(Signal::Action { id, action: action.to_owned(), token })
    }

    /// `NotificationClosed(id, reason)` from `sender`.
    pub fn closed(&mut self, sender: Option<&str>, id: u32) -> Option<Signal> {
        if !self.from_server(sender) {
            return None;
        }
        self.take(id);
        Some(Signal::Closed { id })
    }

    #[cfg(test)]
    fn kept(&self) -> usize {
        self.tokens.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SERVER: Option<&str> = Some(":1.5");

    #[test]
    fn nothing_counts_before_the_server_answered_a_notify() {
        let mut l = Listener::default();
        l.token(SERVER, 1, "t".into());
        assert_eq!(l.action(SERVER, 1, "answer"), None);
        assert_eq!(l.closed(SERVER, 1), None);
        assert_eq!(l.kept(), 0);
    }

    #[test]
    fn only_the_server_that_answered_is_heard() {
        let mut l = Listener::default();
        l.answered(":1.5");
        // a peer of the bus forging the server's signals
        l.token(Some(":1.9"), 3, "forged".into());
        assert_eq!(l.action(Some(":1.9"), 3, "answer"), None);
        assert_eq!(l.closed(Some(":1.9"), 3), None);
        assert_eq!(l.action(None, 3, "answer"), None);
        assert_eq!(l.kept(), 0);
        // the server itself, its token handed to the click once
        l.token(SERVER, 3, "real".into());
        assert_eq!(l.action(SERVER, 3, "answer"), Some(Signal::Action { id: 3, action: "answer".into(), token: Some("real".into()) }));
        assert_eq!(l.action(SERVER, 3, "default"), Some(Signal::Action { id: 3, action: "default".into(), token: None }));
        l.token(SERVER, 4, "x".into());
        assert_eq!(l.closed(SERVER, 4), Some(Signal::Closed { id: 4 }));
        assert_eq!(l.kept(), 0);
    }

    #[test]
    fn a_server_that_left_or_was_replaced_is_heard_no_more() {
        let mut l = Listener::default();
        l.answered(":1.5");
        l.token(SERVER, 1, "t".into());
        // another name leaving changes nothing
        l.gone(":1.7");
        assert!(l.from_server(SERVER));
        l.gone(":1.5");
        assert!(!l.from_server(SERVER));
        assert_eq!(l.kept(), 0);
        // the next server, once it answered
        l.answered(":1.8");
        assert!(l.from_server(Some(":1.8")));
        assert!(!l.from_server(SERVER));
        l.token(Some(":1.8"), 2, "a".into());
        l.answered(":1.8");
        assert_eq!(l.kept(), 1, "the same server again keeps its tokens");
        l.answered(":1.10");
        assert_eq!(l.kept(), 0, "a new one's are its own");
    }

    #[test]
    fn a_restarted_bus_gives_the_servers_name_to_anyone() {
        let mut l = Listener::default();
        l.answered(":1.5");
        l.token(SERVER, 1, "t".into());
        assert!(l.from_server(SERVER) && !l.from_server(None));
        l.forget();
        assert_eq!((l.action(SERVER, 1, "answer"), l.kept()), (None, 0));
    }

    #[test]
    fn the_tokens_are_capped_oldest_first() {
        let mut l = Listener::default();
        l.answered(":1.5");
        for id in 0..(MAX_TOKENS as u32 + 10) {
            l.token(SERVER, id, format!("t{id}"));
        }
        assert_eq!(l.kept(), MAX_TOKENS);
        assert_eq!(l.action(SERVER, 0, "default"), Some(Signal::Action { id: 0, action: "default".into(), token: None }));
        let last = MAX_TOKENS as u32 + 9;
        assert_eq!(l.action(SERVER, last, "default"), Some(Signal::Action { id: last, action: "default".into(), token: Some(format!("t{last}")) }));
        // a second token for one notice replaces the first
        l.token(SERVER, 7000, "a".into());
        l.token(SERVER, 7000, "b".into());
        assert_eq!(l.action(SERVER, 7000, "x"), Some(Signal::Action { id: 7000, action: "x".into(), token: Some("b".into()) }));
    }
}
