//! What a push's notice says on the desktop and Android shells, as
//! `ui/src/push/notice.ts` words it in the browser: plain `std`, tested alone
//! under `make test-shell` like `outbox.rs`.
//!
//! A push never carries a message's text. mod_apush seals only who, how many
//! and what (push_crypto.rs `summary_of` reads its JSON). The notice is the
//! sender -- the server's name for them (the roster's, a room's bookmark),
//! else the address's local part; "nick · room" in a room -- as its title and
//! "3 new messages" as its body ("Mentioned you" for a room's push that is a
//! mention of this user, mod_apush's `mention`), or "Call from ..." for a
//! call; with no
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
    /// mod_apush's `mention: true`: a groupchat push that mentions this
    /// user. Absent (false) on every other push.
    pub mention: bool,
    /// mod_apush's `silent: true`: the message was sent quietly
    /// (https://ns.another.im/silent/0, libtacky's docs/protocol/silent-0.md), so its
    /// notice goes up without sound, vibration or banner, but goes up.
    pub silent: bool,
    /// The message's id and its archive id (mod_apush's `id`,
    /// `archive_id`), "" for none: what the Android shell matches a live
    /// notice's against (libtacky's `notify <Notify>` `id`, `server_id`), so
    /// one message is told of once.
    pub id: String,
    pub archive_id: String,
    /// The chat was read or written on another device of the account
    /// (`kind: "read"`, or an explicit `count: 0`): nothing to show, the
    /// chat's notice to withdraw (docs/push.md, "Read elsewhere"). A
    /// missing count is still one message.
    pub read: bool,
    /// mod_apush's `kind: "callend"`: the call `id` names (from `sender`) is
    /// over -- answered or declined on another device of the account, or
    /// given up by the caller (`reason` `retracted`, else `elsewhere`).
    /// Nothing to show: the ring for it stops (Android's
    /// CallCoordinator.pushEnded), and the desktop takes down the call's
    /// notice.
    pub call_end: bool,
    pub reason: String,
    /// mod_apush's `kind: "subscribe"`: someone asks to be a contact,
    /// `status` the line the
    /// request carried. The notice opens their chat, where it is answered.
    pub subscribe: bool,
    pub status: String,
    /// The push is a Telegram secret chat's offline nudge (`mtproto_chat`):
    /// `sender` is then the secret chat's own JID, `<peer>@<gateway>/e2e-<id>`,
    /// not the contact's, so its notice is the secret chat's and a tap opens it.
    pub mtproto: bool,
}

/// The secret chat a push is about, when it is a Telegram secret chat's
/// offline nudge (libtacky's docs/protocol/mtproto-e2e-0.md, "The offline
/// nudge"): a plain message from the contact's bare JID that the gateway
/// sends while the device owning the chat is offline, its id
/// `e2e-<chat id>-<ms>`. mod_apush names only the contact (`chat`) and the
/// id, so the secret chat's JID, `<contact>/e2e-<chat id>` as libtacky keys
/// it, is read from the two: without it the push's notice was the contact's
/// ordinary chat's, and a tap opened that chat. None for anything else (a
/// sender with a resource, an id of another form).
pub fn mtproto_chat(sender: &str, id: &str) -> Option<String> {
    if sender.is_empty() || sender.contains('/') || !sender.contains('@') {
        return None;
    }
    let rest = id.strip_prefix("e2e-")?;
    let (chat, ms) = rest.rsplit_once('-')?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let num = chat.strip_prefix('-').unwrap_or(chat);
    (digits(num) && digits(ms) && num.len() <= 20).then(|| format!("{sender}/e2e-{chat}"))
}

/// A secret chat's push body: the gateway's own words for its nudge.
pub const MTPROTO_NUDGE: &str = "New message in your Telegram secret chat";

/// A JID as notice keys compare it: the local part and the domain
/// lower-cased, a resource (a room PM's nick) kept as it is
/// (ui/src/push/notice.ts `noticeJid`, PushNotices.kt `noticeJid`).
/// mod_apush writes the account and the sender nodeprepped, so a push for an
/// account typed `Ann@Example.org` says `ann@example.org`; the page and the
/// shells key notices by this form so a push's notice and the page's own for
/// the same chat replace each other.
pub fn notice_jid(jid: &str) -> String {
    match jid.find('/') {
        Some(i) => format!("{}{}", jid[..i].to_lowercase(), &jid[i..]),
        None => jid.to_lowercase(),
    }
}

/// A chat's notice key: `acc\u{1f}jid`, both as `notice_jid` writes them.
pub fn notice_key(acc: &str, jid: &str) -> String {
    format!("{}\u{1f}{}", notice_jid(acc), notice_jid(jid))
}

/// A key as the page or an older shell spelled it, in `notice_key`'s form.
pub fn norm_key(key: &str) -> String {
    match key.split_once('\u{1f}') {
        Some((acc, jid)) => notice_key(acc, jid),
        None => notice_jid(key),
    }
}

/// The account and the chat a chat's notice key names, for the page to
/// open (a push start's notice clicked, app.rs `rise`); none for a key
/// naming no chat (an account's summary, `acc\u{1f}`).
pub fn chat_of(key: &str) -> Option<(String, String)> {
    let (acc, jid) = key.split_once('\u{1f}')?;
    (!acc.is_empty() && !jid.is_empty()).then(|| (acc.to_owned(), jid.to_owned()))
}

/// The app's account that the summary's `account` (the server's,
/// lower-cased) is: the one of `ours` (as the page typed them) equal to it
/// but for case, else the summary's as it is. Android's (push_android.rs),
/// where an FCM push has no tag to name the account.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn account_for<'a>(summary: &str, ours: impl IntoIterator<Item = &'a str>) -> String {
    let want = notice_jid(summary);
    let mut found: Option<&str> = None;
    for acc in ours {
        if acc == summary {
            return acc.to_owned();
        }
        if found.is_none() && notice_jid(acc) == want {
            found = Some(acc);
        }
    }
    found.unwrap_or(summary).to_owned()
}

/// "1 new message", "3 new messages".
pub fn new_messages(count: u32) -> String {
    if count <= 1 { "1 new message".to_owned() } else { format!("{count} new messages") }
}

/// A mention's body: "Mentioned you", "Mentioned you · 3 new messages".
pub fn mentioned(count: u32) -> String {
    if count <= 1 { "Mentioned you".to_owned() } else { format!("Mentioned you · {}", new_messages(count)) }
}

/// A contact request's body (ui/src/push/notice.ts `wantsContact`).
pub fn wants_contact(status: &str) -> String {
    let text = status.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() { "Wants to be your contact".to_owned() } else { format!("Wants to be your contact: {text}") }
}

/// A localpart with XEP-0106's ten escapes undone (`bob\40example.org` is
/// `bob@example.org`); any other backslash stays (ui/src/protocol/jid.ts unescapeNode).
fn unescape_node(node: &str) -> String {
    let mut out = String::with_capacity(node.len());
    let mut rest = node;
    while let Some(i) = rest.find('\\') {
        out.push_str(&rest[..i]);
        let hex = rest.get(i + 1..i + 3).map(str::to_ascii_lowercase);
        let ch = match hex.as_deref() {
            Some("20") => Some(' '),
            Some("22") => Some('"'),
            Some("26") => Some('&'),
            Some("27") => Some('\''),
            Some("2f") => Some('/'),
            Some("3a") => Some(':'),
            Some("3c") => Some('<'),
            Some("3e") => Some('>'),
            Some("40") => Some('@'),
            Some("5c") => Some('\\'),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[i + 3..];
            }
            None => {
                out.push('\\');
                rest = &rest[i + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The notice a push becomes: (title, body). `kind` is the push body's own
/// (apushd's `call` for a call), `acc` the account its tag names.
pub fn notice(kind: &str, acc: &str, summary: Option<&Summary>) -> (String, String) {
    let sender = summary.map(|s| s.sender.as_str()).unwrap_or("");
    let local = sender.split('@').next().filter(|s| !s.is_empty()).map(unescape_node).unwrap_or_else(|| sender.to_owned());
    let named = summary.map(|s| s.name.as_str()).filter(|n| !n.is_empty()).map(str::to_owned).unwrap_or(local);
    if kind == "call" || summary.is_some_and(|s| s.call) {
        let who = named;
        let title = if who.is_empty() { "Incoming call".to_owned() } else { format!("Call from {who}") };
        return (title, "Open another.im to answer.".to_owned());
    }
    if let Some(sub) = summary.filter(|s| s.subscribe && !sender.is_empty()) {
        return (named, wants_contact(&sub.status));
    }
    if sender.is_empty() {
        let text = "New message".to_owned();
        return ("another.im".to_owned(), if acc.is_empty() { text } else { format!("{text} ({acc})") });
    }
    // A Telegram secret chat's nudge says only that a message waits there.
    if summary.is_some_and(|s| s.mtproto) {
        return (named, MTPROTO_NUDGE.to_owned());
    }
    let who = match summary.map(|s| s.nick.as_str()).filter(|n| !n.is_empty()) {
        Some(nick) => format!("{nick} · {named}"),
        None => named,
    };
    let count = summary.map(|s| s.count).unwrap_or(1);
    (who, if summary.is_some_and(|s| s.mention) { mentioned(count) } else { new_messages(count) })
}

/// What a push is to the shells that act on it (the Linux connector,
/// push_android.rs for Android's PushNotices.kt).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PushKind {
    /// A call's propose: it rings.
    Call,
    /// A call over elsewhere (mod_apush's `callend`): its ring stops, nothing shown.
    CallEnd,
    /// Read or written on another device: the chat's notice goes.
    Read,
    /// Someone asks to be a contact: "Wants to be your contact[: line]", and
    /// no connect run waits for a message that is not coming.
    Subscribe,
    /// A message (or a push whose envelope did not open): "N new messages".
    Message,
    /// A `callend` body whose envelope did not open: no call to stop and
    /// nothing to show -- a "New message" for it would be a notice for nothing.
    Nothing,
}

impl PushKind {
    /// The word push_android.rs hands PushNotices.kt (`kind`); a [PushKind::Nothing]
    /// goes as `alert`, which PushServiceImpl drops by the body's own kind
    /// (PushRoute.isCallEnd).
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn android_word(self) -> &'static str {
        match self {
            PushKind::Call => "voip",
            PushKind::CallEnd => "callend",
            PushKind::Read => "read",
            PushKind::Subscribe => "subscribe",
            PushKind::Message | PushKind::Nothing => "alert",
        }
    }
}

/// A push's kind from its body's `kind` (apushd's, in the clear) and its
/// summary, when the envelope opened.
pub fn push_kind(body_kind: &str, summary: Option<&Summary>) -> PushKind {
    if body_kind == "call" || summary.is_some_and(|s| s.call) {
        return PushKind::Call;
    }
    match summary {
        Some(s) if s.call_end => PushKind::CallEnd,
        Some(s) if s.read => PushKind::Read,
        Some(s) if s.subscribe && !s.sender.is_empty() => PushKind::Subscribe,
        _ if body_kind == "callend" => PushKind::Nothing,
        _ => PushKind::Message,
    }
}

/// The chats whose notice on screen is a call push's, by notice key: a
/// `callend` push takes down that notice, and not a message's that replaced
/// it since (the Linux connector, notify.rs `Notices`).
#[derive(Debug, Default)]
pub struct CallNotices(std::collections::HashSet<String>);

impl CallNotices {
    /// `key`'s notice was (re)shown: a call push's (`call`), or anything else's.
    pub fn shown(&mut self, key: &str, call: bool) {
        if call {
            self.0.insert(key.to_owned());
        } else {
            self.0.remove(key);
        }
    }

    /// A call's end for `key`: whether the notice up is the call's, to withdraw.
    pub fn ended(&mut self, key: &str) -> bool {
        self.0.remove(key)
    }
}

/// How long after a chat's push notice rang another push for that chat only
/// replaces it, silently. The server can push one message several times in a
/// burst -- an announcement from the server itself reached each of an
/// account's sessions and their carbons, and every copy was pushed: three
/// alerts for one message -- and nothing in a push says which
/// message it is, so a burst for one chat rings once. 30 s, longer than
/// anotherim-server's mod_apush push_window (20 s): its one trailing push for
/// a burst updates the notice silently instead of ringing a second time.
pub const REPEAT_WINDOW_MS: i64 = 30_000;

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
    fn a_telegram_secret_chats_nudge_names_the_secret_chat() {
        // tackygram's nudge: from the contact's bare JID, its id `e2e-<chat id>-<ms>`.
        assert_eq!(mtproto_chat("+15550100@tg.example.org", "e2e-424242-1764300000000").as_deref(), Some("+15550100@tg.example.org/e2e-424242"));
        assert_eq!(mtproto_chat("bob@tg.example.org", "e2e--17-5").as_deref(), Some("bob@tg.example.org/e2e--17"), "a negative chat id");
        for (sender, id) in [
            ("bob@tg.example.org", "m1"),
            ("bob@tg.example.org", "e2e-12"),
            ("bob@tg.example.org", "e2e-x-5"),
            ("bob@tg.example.org", "e2e-12-"),
            ("bob@tg.example.org", "e2e--5"),
            ("bob@tg.example.org", ""),
            ("team@conf.example.org/e2e-1", "e2e-1-2"),
            ("", "e2e-1-2"),
            ("tg.example.org", "e2e-1-2"),
        ] {
            assert_eq!(mtproto_chat(sender, id), None, "{sender:?} {id:?}");
        }
    }

    #[test]
    fn a_secret_chats_push_says_so_under_the_contacts_name() {
        let nudge = Summary { name: "Bob".into(), mtproto: true, ..s("bob@tg.example.org/e2e-7", 2) };
        assert_eq!(notice("message", "", Some(&nudge)), ("Bob".into(), MTPROTO_NUDGE.into()));
        let nameless = Summary { mtproto: true, ..s("bob@tg.example.org/e2e-7", 1) };
        assert_eq!(notice("message", "", Some(&nameless)).0, "bob");
        // keyed as the page keys the secret chat's row, apart from the contact's chat
        assert_ne!(notice_key("ann@another.im", &nudge.sender), notice_key("ann@another.im", "bob@tg.example.org"));
        assert_eq!(chat_of(&notice_key("ann@another.im", &nudge.sender)).unwrap().1, "bob@tg.example.org/e2e-7");
    }

    #[test]
    fn a_key_without_an_account_is_the_chat_alone() {
        assert_eq!(super::norm_key("Bob@Example.org/Phone"), "bob@example.org/Phone");
    }

    #[test]
    fn a_key_names_its_chat() {
        assert_eq!(chat_of("ann@another.im\u{1f}pavel@another.im"), Some(("ann@another.im".to_owned(), "pavel@another.im".to_owned())));
        assert_eq!(chat_of("ann@another.im\u{1f}"), None, "a summary opens no chat");
        assert_eq!(chat_of("\u{1f}pavel@another.im"), None);
        assert_eq!(chat_of("pavel@another.im"), None);
    }

    #[test]
    fn keys_compare_an_upper_case_account_as_the_server_writes_it() {
        assert_eq!(notice_jid("Ann@Another.IM"), "ann@another.im");
        assert_eq!(notice_jid("Lobby@Rooms.Example.org/Mira K"), "lobby@rooms.example.org/Mira K");
        assert_eq!(notice_key("Ann@Another.IM", "Bob@Example.org"), "ann@another.im\u{1f}bob@example.org");
        // the page's key for the account as typed, and the push's from the summary, meet
        assert_eq!(norm_key("Ann@Another.IM\u{1f}Bob@Example.org"), notice_key("ann@another.im", "bob@example.org"));
        assert_eq!(norm_key("Ann@Another.IM\u{1f}"), "ann@another.im\u{1f}");
    }

    #[test]
    fn the_summarys_account_is_ours_as_typed() {
        let ours = ["pavel@another.im", "Ann@Another.IM"];
        assert_eq!(account_for("ann@another.im", ours), "Ann@Another.IM");
        assert_eq!(account_for("pavel@another.im", ours), "pavel@another.im");
        // an account this phone does not have stays as the server wrote it
        assert_eq!(account_for("mole@example.net", ours), "mole@example.net");
        // the exact spelling wins over another that differs only in case
        assert_eq!(account_for("ann@another.im", ["Ann@Another.IM", "ann@another.im"]), "ann@another.im");
    }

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

    // Contacts with special characters.

    #[test]
    fn special_names_and_nicks_go_into_the_title_verbatim() {
        let named = |sender: &str, name: &str, nick: &str| {
            let sum = Summary { name: name.into(), nick: nick.into(), ..s(sender, 1) };
            notice("message", "ann@another.im", Some(&sum)).0
        };
        assert_eq!(named("mira@example.net", "<img src=x onerror=alert(1)>", ""), "<img src=x onerror=alert(1)>");
        assert_eq!(named("zaid@example.net", "\u{632}\u{6cc}\u{62f}", ""), "\u{632}\u{6cc}\u{62f}");
        assert_eq!(named("room@muc.example", "two\nlines", "\u{418}\u{432}\u{430}\u{43d}"), "\u{418}\u{432}\u{430}\u{43d} \u{b7} two\nlines");
        assert_eq!(named("\u{418}\u{432}\u{430}\u{43d}@example.org", "", ""), "\u{418}\u{432}\u{430}\u{43d}");
    }

    #[test]
    fn special_jids_key_by_their_lower_case_and_keep_escapes_apart() {
        assert_eq!(notice_jid("\u{418}\u{412}\u{410}\u{41d}@\u{41f}\u{440}\u{438}\u{43c}\u{435}\u{440}.\u{440}\u{444}/\u{422}"), "\u{438}\u{432}\u{430}\u{43d}@\u{43f}\u{440}\u{438}\u{43c}\u{435}\u{440}.\u{440}\u{444}/\u{422}");
        assert_eq!(notice_jid("John\\20Doe@Example.com/My Phone"), "john\\20doe@example.com/My Phone");
        assert_ne!(notice_key("ann@another.im", "bob\\40example.org@gw.example"), notice_key("ann@another.im", "bob@example.org@gw.example"));
        assert_eq!(chat_of(&notice_key("ann@another.im", "room@muc.example/a/b@c")), Some(("ann@another.im".to_owned(), "room@muc.example/a/b@c".to_owned())));
    }

    #[test]
    fn an_invalid_sender_never_panics() {
        for sender in ["@example.com", "username@jabber.fr ", "a@@b", "\u{1}@x", ""] {
            let (title, body) = notice("message", "ann@another.im", Some(&s(sender, 1)));
            assert!(!body.is_empty(), "{sender:?}");
            assert!(!title.is_empty(), "{sender:?}");
        }
        assert_eq!(notice("message", "ann@another.im", Some(&s("@example.com", 1))).0, "@example.com");
    }

    // As the page's chat list names it (shownJid): the local part unescaped.
    #[test]
    fn a_nameless_escaped_sender_is_named_unescaped() {
        assert_eq!(notice("message", "ann@another.im", Some(&s("bob\\40example.org@gw.example", 1))).0, "bob@example.org");
        assert_eq!(notice("message", "ann@another.im", Some(&s("a\\5cb\\zz@example.org", 1))).0, "a\\b\\zz");
    }

    #[test]
    fn a_push_is_one_kind() {
        let call = Summary { call: true, ..s("bob@example.org", 1) };
        assert_eq!(push_kind("call", None), PushKind::Call);
        assert_eq!(push_kind("message", Some(&call)), PushKind::Call);
        let end = Summary { call_end: true, ..s("bob@example.org", 1) };
        assert_eq!(push_kind("callend", Some(&end)), PushKind::CallEnd);
        let read = Summary { read: true, ..s("bob@example.org", 0) };
        assert_eq!(push_kind("read", Some(&read)), PushKind::Read);
        // A contact request: its own kind, for Android's words and no connect run.
        let asks = Summary { subscribe: true, status: "hi".into(), ..s("reed@example.org", 1) };
        assert_eq!(push_kind("message", Some(&asks)), PushKind::Subscribe);
        assert_eq!(PushKind::Subscribe.android_word(), "subscribe");
        // One naming nobody is worded as a message, as notice() does.
        let nobody = Summary { subscribe: true, ..Default::default() };
        assert_eq!(push_kind("message", Some(&nobody)), PushKind::Message);
        assert_eq!(push_kind("message", Some(&s("bob@example.org", 2))), PushKind::Message);
        assert_eq!(push_kind("message", None), PushKind::Message);
        // A callend whose envelope did not open: nothing to show (Linux), and
        // Android drops it by the body's kind.
        assert_eq!(push_kind("callend", None), PushKind::Nothing);
        assert_eq!(PushKind::Nothing.android_word(), "alert");
        assert_eq!(PushKind::Call.android_word(), "voip");
        assert_eq!(PushKind::CallEnd.android_word(), "callend");
        assert_eq!(PushKind::Read.android_word(), "read");
        assert_eq!(PushKind::Message.android_word(), "alert");
    }

    #[test]
    fn a_calls_end_takes_down_only_the_calls_notice() {
        let key = notice_key("ann@another.im", "bob@example.org");
        let mut c = CallNotices::default();
        c.shown(&key, true);
        assert!(c.ended(&key));
        assert!(!c.ended(&key), "once");
        // The call's notice replaced by a message's: the callend leaves it.
        c.shown(&key, true);
        c.shown(&key, false);
        assert!(!c.ended(&key));
        assert!(!CallNotices::default().ended(&key));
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
    fn a_mention_says_so_under_the_same_title() {
        let room = Summary { name: "Team".into(), nick: "carol".into(), mention: true, ..s("team@conf.another.im", 1) };
        assert_eq!(notice("message", "", Some(&room)), ("carol · Team".into(), "Mentioned you".into()));
        assert_eq!(notice("message", "", Some(&Summary { count: 3, ..room.clone() })).1, "Mentioned you · 3 new messages");
        // without the flag, the count as before
        assert_eq!(notice("message", "", Some(&Summary { mention: false, ..room.clone() })).1, "1 new message");
        // a call is a call, whatever the flag
        assert_eq!(notice("call", "", Some(&room)).1, "Open another.im to answer.");
    }

    #[test]
    fn a_contact_request_says_who_asks_and_their_line() {
        let asks = Summary { subscribe: true, name: "Reed".into(), status: " hi,  from the meetup ".into(), ..s("reed@example.org", 1) };
        assert_eq!(notice("message", "ann@another.im", Some(&asks)), ("Reed".into(), "Wants to be your contact: hi, from the meetup".into()));
        let bare = Summary { subscribe: true, ..s("reed@example.org", 1) };
        assert_eq!(notice("message", "", Some(&bare)), ("reed".into(), "Wants to be your contact".into()));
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
