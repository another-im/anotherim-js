//! An incoming call's own desktop notice: what it
//! asks of the notification server and what its buttons do. The glue that
//! speaks org.freedesktop.Notifications is call_notice.rs; this half is
//! plain `std`, so `make test-shell` compiles it alone.
//!
//! A message notice (notify.rs) is normal urgency, goes away on the server's
//! timeout and has one action, Open. A call rings: as Dino, KDE's own
//! dialer and GNOME Calls post theirs, its notice is critical (it stays on
//! screen, over Do Not Disturb where the server lets a critical one
//! through), resident (a click does not take it away while the call still
//! rings), never expires, and carries Answer and Decline. It goes when the
//! call stops ringing here: answered here or on another device, declined,
//! called off, or over.

/// The action a click on the notice's body sends (the spec's `default`).
pub const SHOW: &str = "default";
/// The Answer button's action key.
pub const ANSWER: &str = "answer";
/// The Decline button's action key.
pub const DECLINE: &str = "decline";

/// The urgency hint: 2, critical.
pub const URGENCY: u8 = 2;
/// The category hint: not in the spec's list, but the one KDE's and
/// Dino's call notices carry, and what Plasma shows as a call.
pub const CATEGORY: &str = "call.incoming";
/// The expire timeout: 0, never; the notice goes when the call stops ringing.
pub const TIMEOUT: i32 = 0;

/// The longest label or text taken from the page, in characters.
const MAX_TEXT: usize = 200;

/// The notice's actions, as the spec lists them: key, label, key, label.
/// `default` comes first with no label of its own (a click on the notice);
/// Answer and Decline carry the page's words, in its language.
pub fn actions(answer: &str, decline: &str) -> Vec<String> {
    vec![
        SHOW.to_owned(),
        String::new(),
        ANSWER.to_owned(),
        text(answer, "Answer"),
        DECLINE.to_owned(),
        text(decline, "Decline"),
    ]
}

/// The page's words, trimmed and capped; `fallback` for none.
pub fn text(s: &str, fallback: &str) -> String {
    let s: String = s.trim().chars().take(MAX_TEXT).collect();
    if s.is_empty() { fallback.to_owned() } else { s }
}

/// What a button (or a click on the notice) does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    /// Answer: the call taken, its window brought up.
    Answer,
    /// Decline: the call refused; no window comes up.
    Decline,
    /// A click on the notice itself: the call's window brought up, the
    /// call still ringing there for the person to decide.
    Show,
}

impl Act {
    /// The action the notification server sent, if it is one of ours.
    pub fn from_key(key: &str) -> Option<Act> {
        match key {
            ANSWER => Some(Act::Answer),
            DECLINE => Some(Act::Decline),
            SHOW => Some(Act::Show),
            _ => None,
        }
    }

    /// The call window's own action the page acts on (store.ts
    /// `callAction`, reached as a call window's button is,
    /// `call-window://action`); None for a click that only shows the call.
    pub fn page_action(self) -> Option<&'static str> {
        match self {
            Act::Answer => Some("accept"),
            Act::Decline => Some("reject"),
            Act::Show => None,
        }
    }

    /// Whether the call's window comes up, with the click's activation
    /// token (on Wayland the only way it can).
    pub fn raises(self) -> bool {
        matches!(self, Act::Answer | Act::Show)
    }
}

/// The calls' notices: the call key the page gave, and the server's id.
#[derive(Debug, Default)]
pub struct Shown {
    by_key: Vec<(String, u32)>,
}

impl Shown {
    /// The id to replace for `key`, if its notice is up.
    pub fn id(&self, key: &str) -> Option<u32> {
        self.by_key.iter().find(|(k, _)| k == key).map(|(_, id)| *id)
    }

    /// The call whose notice has `id`.
    pub fn key(&self, id: u32) -> Option<&str> {
        self.by_key.iter().find(|(_, i)| *i == id).map(|(k, _)| k.as_str())
    }

    /// `key`'s notice is up as `id` (replacing the one it had).
    pub fn put(&mut self, key: &str, id: u32) {
        self.by_key.retain(|(k, i)| k != key && *i != id);
        self.by_key.push((key.to_owned(), id));
    }

    /// `key`'s notice is gone: its id, to close, if there was one.
    pub fn take(&mut self, key: &str) -> Option<u32> {
        let at = self.by_key.iter().position(|(k, _)| k == key)?;
        Some(self.by_key.remove(at).1)
    }

    /// Every notice's id, to close: none is up any more.
    pub fn take_all(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.by_key).into_iter().map(|(_, id)| id).collect()
    }

    /// The notice `id` went (dismissed, or closed by the server): forgotten.
    pub fn closed(&mut self, id: u32) -> Option<String> {
        let at = self.by_key.iter().position(|(_, i)| *i == id)?;
        Some(self.by_key.remove(at).0)
    }

    pub fn is_empty(&self) -> bool {
        self.by_key.is_empty()
    }
}

/// Whether a `NameOwnerChanged` of org.freedesktop.Notifications from
/// `old_owner` means the notices this process knows of are gone (L-4): the
/// daemon that numbered them went away, or another took the name over
/// (`--replace`). Every notice went with it -- without a
/// `NotificationClosed` -- and the next daemon numbers from 1 again, so a
/// kept id would match another app's notice: its click would raise our
/// window and open a chat, its `answer`/`decline` act on our call. A first
/// owner (`old_owner` empty) took no notice of ours with it.
pub fn daemon_gone(old_owner: &str) -> bool {
    !old_owner.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at_the_way_out_every_notice_is_closed_once() {
        let mut s = Shown::default();
        s.put("a", 7);
        s.put("b", 9);
        assert_eq!(s.take_all(), vec![7, 9]);
        assert!(s.is_empty() && s.take_all().is_empty());
    }

    #[test]
    fn the_notice_has_a_click_answer_and_decline_in_the_pages_words() {
        assert_eq!(actions("Ответить", "Отклонить"), ["default", "", "answer", "Ответить", "decline", "Отклонить"]);
        assert_eq!(actions("  ", ""), ["default", "", "answer", "Answer", "decline", "Decline"]);
        assert_eq!(text(&"x".repeat(500), "f").chars().count(), 200);
        assert_eq!(text("  Ann  ", "f"), "Ann");
    }

    #[test]
    fn it_rings_on_screen_until_the_call_stops() {
        assert_eq!(URGENCY, 2);
        assert_eq!(TIMEOUT, 0);
        assert_eq!(CATEGORY, "call.incoming");
    }

    #[test]
    fn answer_takes_the_call_and_raises_decline_refuses_a_click_only_shows() {
        assert_eq!(Act::from_key("answer"), Some(Act::Answer));
        assert_eq!(Act::from_key("decline"), Some(Act::Decline));
        assert_eq!(Act::from_key("default"), Some(Act::Show));
        assert_eq!(Act::from_key("inline-reply"), None);
        assert_eq!(Act::Answer.page_action(), Some("accept"));
        assert_eq!(Act::Decline.page_action(), Some("reject"));
        assert_eq!(Act::Show.page_action(), None);
        assert!(Act::Answer.raises() && Act::Show.raises() && !Act::Decline.raises());
    }

    #[test]
    fn each_call_has_one_notice_replaced_in_place_and_forgotten_when_it_goes() {
        let mut s = Shown::default();
        assert!(s.is_empty());
        assert_eq!(s.id("a"), None);
        s.put("a", 7);
        s.put("b", 9);
        assert_eq!((s.id("a"), s.key(9)), (Some(7), Some("b")));
        // Replaced: the same id again, or a new one from a server that
        // does not replace.
        s.put("a", 7);
        s.put("a", 8);
        assert_eq!((s.id("a"), s.key(7)), (Some(8), None));
        assert_eq!(s.take("a"), Some(8));
        assert_eq!(s.take("a"), None);
        assert_eq!(s.closed(9), Some("b".to_owned()));
        assert_eq!(s.closed(9), None);
        assert!(s.is_empty());
        // A server reusing an id for another call: the old call forgets it.
        s.put("a", 1);
        s.put("b", 1);
        assert_eq!((s.id("a"), s.key(1)), (None, Some("b")));
    }

    #[test]
    fn a_daemon_that_left_or_was_replaced_takes_our_notices_with_it() {
        assert!(daemon_gone(":1.42"));
        assert!(!daemon_gone(""));
    }
}
