//! What a push's notice says on the desktop and Android shells, as
//! `ui/src/push/notice.ts` words it in the browser: plain `std`, tested alone
//! under `make test-shell` like `outbox.rs`.
//!
//! A push never carries a message's text. mod_another_fpush seals only who,
//! how many and what -- `last-message-sender`, `message-count` and `kind`
//! (`message` or `call`) -- and a `last-message-body` an older server still
//! sends is not read here, so it cannot reach a notice. The notice is the
//! sender's local part as its title and "3 new messages" as its body, or
//! "Call from ..." for a call; with no summary (no envelope, or one that does
//! not open) it says only that something came, for which account. English,
//! as the shells' notices are: the page mirrors them no language.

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
}

/// "1 new message", "3 new messages".
pub fn new_messages(count: u32) -> String {
    if count <= 1 { "1 new message".to_owned() } else { format!("{count} new messages") }
}

/// The notice a push becomes: (title, body). `kind` is the push body's own
/// (`voip` for a call, from fpushKind), `acc` the account its tag names.
pub fn notice(kind: &str, acc: &str, summary: Option<&Summary>) -> (String, String) {
    let sender = summary.map(|s| s.sender.as_str()).unwrap_or("");
    let who = sender.split('@').next().filter(|s| !s.is_empty()).unwrap_or(sender).to_owned();
    if kind == "voip" || summary.is_some_and(|s| s.call) {
        let title = if who.is_empty() { "Incoming call".to_owned() } else { format!("Call from {who}") };
        return (title, "Open another.im to answer.".to_owned());
    }
    if sender.is_empty() {
        let text = "New message".to_owned();
        return ("another.im".to_owned(), if acc.is_empty() { text } else { format!("{text} ({acc})") });
    }
    (who, new_messages(summary.map(|s| s.count).unwrap_or(1)))
}

/// The summary's sender, count and kind, from its XML. Nothing else in it
/// is read.
pub fn summary_fields(xml: &str) -> Summary {
    let field = |var: &str| -> Option<String> {
        for quote in ['\'', '"'] {
            let needle = format!("var={quote}{var}{quote}");
            if let Some(at) = xml.find(&needle) {
                let rest = &xml[at..];
                let end = rest.find("</field>").unwrap_or(rest.len());
                let rest = &rest[..end];
                if let (Some(a), Some(b)) = (rest.find("<value>"), rest.find("</value>")) {
                    if a < b {
                        return Some(unescape(&rest[a + 7..b]));
                    }
                }
                return Some(String::new());
            }
        }
        None
    };
    let count = field("message-count").and_then(|c| c.trim().parse::<u32>().ok()).filter(|&c| c >= 1).unwrap_or(1);
    Summary { sender: field("last-message-sender").unwrap_or_default(), count, call: field("kind").as_deref() == Some("call") }
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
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

    fn form(fields: &str) -> String {
        format!(
            "<x xmlns='jabber:x:data' type='submit'><field var='FORM_TYPE' type='hidden'><value>urn:xmpp:push:summary</value></field>{fields}</x>"
        )
    }

    fn s(sender: &str, count: u32) -> Summary {
        Summary { sender: sender.into(), count, call: false }
    }

    #[test]
    fn reads_who_how_many_and_what() {
        let xml = form(
            "<field var='message-count'><value>3</value></field><field var='last-message-sender'><value>alice@example.org</value></field><field var='kind'><value>message</value></field>",
        );
        assert_eq!(summary_fields(&xml), s("alice@example.org", 3));
        let call = form("<field var='last-message-sender'><value>mira@example.org</value></field><field var='kind'><value>call</value></field>");
        assert_eq!(summary_fields(&call), Summary { sender: "mira@example.org".into(), count: 1, call: true });
        // no count, a broken one, zero: one message
        assert_eq!(summary_fields(&form("<field var='message-count'><value>x</value></field>")).count, 1);
        assert_eq!(summary_fields(&form("<field var='message-count'><value>0</value></field>")).count, 1);
        assert_eq!(summary_fields(&form("<field var='message-count'/>")).count, 1);
    }

    #[test]
    fn counts_and_never_quotes() {
        assert_eq!(notice("alert", "ann@another.im", Some(&s("pavel@another.im", 1))), ("pavel".into(), "1 new message".into()));
        assert_eq!(notice("alert", "ann@another.im", Some(&s("pavel@another.im", 3))), ("pavel".into(), "3 new messages".into()));
        assert_eq!(notice("alert", "ann@another.im", None), ("another.im".into(), "New message (ann@another.im)".into()));
        assert_eq!(notice("alert", "", None), ("another.im".into(), "New message".into()));
        assert_eq!(new_messages(0), "1 new message");
        assert_eq!(new_messages(21), "21 new messages");
    }

    #[test]
    fn an_older_servers_body_is_not_shown() {
        let xml = form(
            "<field var='last-message-sender'><value>pavel@another.im</value></field><field var='last-message-body'><value>the secret plan</value></field>",
        );
        let summary = summary_fields(&xml);
        assert_eq!(summary, s("pavel@another.im", 1));
        let (title, body) = notice("alert", "ann@another.im", Some(&summary));
        assert_eq!((title.as_str(), body.as_str()), ("pavel", "1 new message"));
        assert!(!format!("{summary:?}{body}").contains("secret"));
    }

    #[test]
    fn rings_for_a_call() {
        let caller = s("mira@example.org", 1);
        assert_eq!(notice("voip", "", Some(&caller)).0, "Call from mira");
        assert_eq!(notice("alert", "", Some(&Summary { call: true, ..caller })), ("Call from mira".into(), "Open another.im to answer.".into()));
        assert_eq!(notice("voip", "ann@another.im", None).0, "Incoming call");
    }
}
