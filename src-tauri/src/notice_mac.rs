//! The macOS notices' plain-std half: what
//! notify_mac.rs posts through UNUserNotificationCenter, and when the shell
//! posts one from the backend's own frame. Tested alone under
//! `make test-shell`.
//!
//! - One notice per chat: the request's identifier is the chat's key
//!   ([identifier]), so posting again replaces it in place and
//!   `removeDeliveredNotificationsWithIdentifiers` withdraws it, in this run
//!   or a later one; the thread is the account ([thread]), so Notification
//!   Center groups an account's chats.
//! - A chat's message offers Reply (a text field) and Mark as read
//!   ([CATEGORY_MESSAGE]); a notice that is no single message (sealed while
//!   the messages are locked, a throttle's summary) offers neither.
//! - The sound is the notice's own ([sound_file], one of the page's sounds,
//!   bundled under Contents/Resources by tauri.macos.conf.json), so Focus,
//!   Do Not Disturb and System Settings' "Play sound for notifications"
//!   decide whether it plays; a quiet notice is passive, no sound and no
//!   banner.
//! - A click, a Reply or a Mark as read comes back as a [Pick].
//! - macos-8: while the main window is hidden the page is throttled (App
//!   Nap, WebKit's hidden-page timers), so the shell posts a message's
//!   notice from libtacky's `notify <Notify>` itself ([shell_posts]); the
//!   page's own notice for the same message, when it comes, only replaces
//!   it quietly with the chat's picture ([same_message]), and the shell
//!   skips one the page has already told.

/// The category of a chat's message: Reply and Mark as read.
pub const CATEGORY_MESSAGE: &str = "im.another.message";
/// Reply's action: a text field, its words sent to the chat.
pub const ACTION_REPLY: &str = "im.another.reply";
/// Mark as read's action: the chat read up to the notice's message.
pub const ACTION_READ: &str = "im.another.read";
/// `UNNotificationDefaultActionIdentifier`: the notice itself clicked.
pub const ACTION_DEFAULT: &str = "com.apple.UNNotificationDefaultActionIdentifier";
/// `UNNotificationDismissActionIdentifier`: dismissed (only with the
/// category's custom-dismiss option, which ours do not ask for).
pub const ACTION_DISMISS: &str = "com.apple.UNNotificationDismissActionIdentifier";

/// The userInfo keys: the chat's key and the message's id (Message.id).
pub const INFO_KEY: &str = "key";
pub const INFO_ROW: &str = "row";
/// And the account and the chat as libtacky knows them (a room with its
/// `?join`): the key has them lower-cased and a room bare, which is where a
/// 1:1 message goes ([target]).
pub const INFO_ACC: &str = "acc";
pub const INFO_CHAT: &str = "chat";

/// The identifier's prefix; a key's two parts follow, space-separated.
const ID_PREFIX: &str = "chat ";

/// The key's separator (`acc\x1fjid`, push_notice.rs `notice_key`).
const SEP: char = '\u{1f}';

/// A chat key's account and chat; None for a key without the separator.
pub fn parts(key: &str) -> Option<(&str, &str)> {
    key.split_once(SEP)
}

/// Where a Reply or a Mark as read of a notice goes: the account and the
/// chat it was posted with. A notice without them (an earlier version's,
/// left in Notification Center) has only its key, which does not tell a
/// room from a person: `room` is what the page says of that chat, and with
/// nothing said there is no target, never a 1:1 message to a room.
pub fn target(key: &str, acc: &str, chat: &str, room: Option<bool>) -> Option<(String, String)> {
    if !acc.is_empty() && !chat.is_empty() {
        return Some((acc.to_owned(), chat.to_owned()));
    }
    let (acc, jid) = parts(key).filter(|(a, j)| !a.is_empty() && !j.is_empty())?;
    match room? {
        true => Some((acc.to_owned(), format!("{jid}?join"))),
        false => Some((acc.to_owned(), jid.to_owned())),
    }
}

/// Whether libtacky names this chat as a room.
fn is_room(jid: &str) -> bool {
    jid.ends_with("?join")
}

/// The notification request's identifier for a chat key: "chat ACC JID".
/// A JID holds no space, so the identifier gives the key back ([key_of]).
pub fn identifier(key: &str) -> String {
    match parts(key) {
        Some((acc, jid)) => format!("{ID_PREFIX}{acc} {jid}"),
        None => format!("{ID_PREFIX}{key}"),
    }
}

/// The chat key an identifier was made from.
pub fn key_of(identifier: &str) -> Option<String> {
    let rest = identifier.strip_prefix(ID_PREFIX)?;
    Some(match rest.split_once(' ') {
        Some((acc, jid)) => format!("{acc}{SEP}{jid}"),
        None => rest.to_owned(),
    })
}

/// The thread a chat's notices are grouped under: the account.
pub fn thread(key: &str) -> String {
    match parts(key) {
        Some((acc, _)) if !acc.is_empty() => acc.to_owned(),
        _ => "another.im".to_owned(),
    }
}

/// The page's notice sounds (ui/src/state/notifications.ts `NOTICE_SOUNDS`)
/// and their files under ui/public/sounds.
pub const SOUNDS: &[(&str, &str)] = &[
    ("rising-pair", "notification.wav"),
    ("soft-pop", "message.wav"),
    ("chime", "chime.wav"),
    ("bell", "bell.wav"),
    ("click", "click.wav"),
    ("drop", "drop.wav"),
];

/// The bundled file a sound name plays (Contents/Resources/notice-NAME.wav),
/// None for a name the page does not have (the system's default sound then).
pub fn sound_file(name: &str) -> Option<String> {
    SOUNDS.iter().any(|(n, _)| *n == name).then(|| format!("notice-{name}.wav"))
}

/// What the person did with a notice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pick {
    /// Clicked: the chat opens.
    Open,
    /// Reply's words, trimmed, never empty.
    Reply(String),
    /// Mark as read.
    Read,
    /// Nothing to do (dismissed, an empty reply, an action not ours).
    Nothing,
}

/// A response's action identifier (and the text field's words, for Reply).
pub fn pick(action: &str, text: Option<&str>) -> Pick {
    match action {
        ACTION_DEFAULT => Pick::Open,
        ACTION_READ => Pick::Read,
        ACTION_DISMISS => Pick::Nothing,
        ACTION_REPLY => match text.map(str::trim) {
            Some(t) if !t.is_empty() => Pick::Reply(t.to_owned()),
            _ => Pick::Nothing,
        },
        _ => Pick::Nothing,
    }
}

/// The actions' words, the page's (`notify_context`), English until it says them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Words {
    pub reply: String,
    pub read: String,
    pub send: String,
    pub placeholder: String,
}

impl Default for Words {
    fn default() -> Self {
        Words { reply: "Reply".into(), read: "Mark as read".into(), send: "Send".into(), placeholder: "Message".into() }
    }
}

impl Words {
    /// The page's words, each kept as it was where the page sent none.
    pub fn merged(&self, reply: Option<&str>, read: Option<&str>, send: Option<&str>, placeholder: Option<&str>) -> Words {
        let pick = |new: Option<&str>, old: &str| new.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(old).to_owned();
        Words { reply: pick(reply, &self.reply), read: pick(read, &self.read), send: pick(send, &self.send), placeholder: pick(placeholder, &self.placeholder) }
    }
}

/// One message's notice told, by the page or the shell: the message's ids
/// (libtacky's `id`, `server_id`) and when (ms).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Told {
    pub ids: Vec<String>,
    pub at: i64,
}

/// How close two tellings without ids must be to count as one message's.
pub const SAME_WINDOW_MS: i64 = 5_000;

/// Whether a notice for `ids` at `now` tells the same message `told` did:
/// by the ids where both have some, else by time.
pub fn same_message(told: Option<&Told>, ids: &[String], now: i64) -> bool {
    let Some(told) = told else { return false };
    if !told.ids.is_empty() && !ids.is_empty() {
        return told.ids.iter().any(|i| !i.is_empty() && ids.contains(i));
    }
    now >= told.at && now - told.at < SAME_WINDOW_MS
}

/// How much older than the newest message a chat's notice told of a read
/// elsewhere may be and still withdraw it: the stamps may come from two
/// clocks (state/notifications.ts READ_SKEW_MS).
pub const READ_SKEW_MS: i64 = 10_000;

/// Whether a read elsewhere up to `read_ms` (`<OwnRead>`'s read point,
/// `<SealedRead>`'s arrival; 0 or less: wholly) withdraws a chat's notice
/// whose newest told message was stamped `newest_ms` (None: not known): at
/// or past it. A read point for an older message, landing after a newer
/// one was told, leaves the notice (the push review of 2026-12-22, H4).
pub fn read_withdraws(newest_ms: Option<i64>, read_ms: i64) -> bool {
    match newest_ms {
        _ if read_ms <= 0 => true,
        None => true,
        Some(n) => n <= 0 || read_ms + READ_SKEW_MS >= n,
    }
}

/// What the page last said a chat is to its notices (`notify_context`):
/// its name, a room or not, how quiet (0 every message, 1 mentions only, 2
/// nothing), as state/notice-context.ts keeps it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Chat {
    pub name: String,
    pub room: bool,
    pub quiet: u8,
    /// Left to the page: a secret chat, whose notice names nobody, and a
    /// room where somebody is hidden, whose messages tell nothing.
    pub page: bool,
}

/// A `notify <Notify>` as the shell reads it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Arrival {
    pub acc: String,
    pub jid: String,
    pub body: String,
    pub nick: String,
    pub mention: bool,
    pub silent: bool,
    /// A message read before and since corrected (`edited`), which the page
    /// says so of, quietly.
    pub edited: bool,
    pub ids: Vec<String>,
}

/// Whether the shell posts an arrival's notice itself: only while
/// the page may be throttled (`hidden`: the main window hidden or
/// minimised), only once the page has told the shell how it words and
/// mutes notices (`chat` known, or the context said with the chat not in
/// it), never while the page's throttle runs (it holds notices back on
/// purpose), never for a chat muted (`muted`, the shell's mute list) or
/// quiet past what the message is, and never for a message the page has
/// already told. Nor for what only the page has the words or the rules
/// of: `Chat::page`, a correction, a file with no caption that libtacky does
/// not name the kind of (an empty body; [file_words] gives the named ones theirs).
pub fn shell_posts(hidden: bool, context: bool, throttled: bool, chat: Option<&Chat>, muted: bool, a: &Arrival, page_told: bool) -> bool {
    if !hidden || !context || throttled || muted || page_told || a.acc.is_empty() || a.jid.is_empty() {
        return false;
    }
    if a.edited || a.body.trim().is_empty() {
        return false;
    }
    match chat {
        Some(c) if c.page => false,
        Some(c) if c.quiet >= 2 => false,
        Some(c) if c.quiet == 1 => a.mention,
        // A room the page did not list: its default is mentions only.
        None if is_room(&a.jid) => a.mention,
        // A room's private message.
        None if a.jid.contains('/') => false,
        _ => true,
    }
}

/// What a file sent with no caption is told as: the page's word for its
/// `kind` (`notify <Notify>` `file_kind`, libtacky 1.5.0), a voice message's
/// or a video's with its length in `ms` after it, "Voice message, 0:12", as
/// the page has it (protocol/model.ts `noticeWords`). "" for a kind the page
/// gave no word for: the notice is the page's then.
pub fn file_words(words: &std::collections::HashMap<String, String>, kind: &str, ms: i64) -> String {
    let Some(word) = words.get(kind).filter(|w| !w.is_empty()) else { return String::new() };
    if ms <= 0 || !matches!(kind, "voice" | "video") {
        return word.clone();
    }
    let s = ((ms + 500) / 1000).max(1);
    let (h, m, s) = (s / 3600, s / 60 % 60, s % 60);
    if h > 0 { format!("{word}, {h}:{m:02}:{s:02}") } else { format!("{word}, {m}:{s:02}") }
}

/// The local part of a JID, or the JID.
fn local(jid: &str) -> &str {
    let bare = jid.split('/').next().unwrap_or(jid);
    bare.split('@').next().filter(|s| !s.is_empty()).unwrap_or(bare)
}

/// The shell's notice for an arrival: (title, body), as the page words it
/// (state/notifications.ts `onNotify`): the chat's name over the message, a
/// room's with the sender's nick leading the words.
pub fn words_for(chat: Option<&Chat>, a: &Arrival) -> (String, String) {
    let room = chat.is_some_and(|c| c.room) || is_room(&a.jid);
    let name = chat.map(|c| c.name.trim()).filter(|n| !n.is_empty());
    let title = match name {
        Some(n) => n.to_owned(),
        None if !room && !a.nick.is_empty() => format!("{} ({})", a.nick, a.jid),
        None => local(&a.jid).to_owned(),
    };
    let body = if room && !a.nick.is_empty() { format!("{}: {}", a.nick, a.body) } else { a.body.clone() };
    (title, body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_without_a_caption_is_told_by_its_kind_and_length() {
        let words = std::collections::HashMap::from([("voice", "Голосовое сообщение"), ("video", "Видео"), ("picture", "Картинка"), ("audio", "Аудио"), ("file", "")].map(|(k, v)| (k.to_owned(), v.to_owned())));
        assert_eq!(file_words(&words, "voice", 12_000), "Голосовое сообщение, 0:12");
        assert_eq!(file_words(&words, "video", 3_725_400), "Видео, 1:02:05");
        assert_eq!(file_words(&words, "voice", 0), "Голосовое сообщение");
        assert_eq!(file_words(&words, "picture", 12_000), "Картинка");
        assert_eq!(file_words(&words, "audio", 12_000), "Аудио");
        // No kind, one the page has no word for, an older page: the page's notice.
        assert_eq!(file_words(&words, "", 0), "");
        assert_eq!(file_words(&words, "file", 0), "");
        assert_eq!(file_words(&Default::default(), "voice", 12_000), "");
    }

    #[test]
    fn a_read_of_an_older_message_leaves_the_newer_ones_notice() {
        let m1 = 1_766_397_600_000;
        let m2 = m1 + 5 * 60_000;
        assert!(!read_withdraws(Some(m2), m1));
        assert!(read_withdraws(Some(m2), m2));
        assert!(read_withdraws(Some(m2), m2 - READ_SKEW_MS));
        assert!(!read_withdraws(Some(m2), m2 - READ_SKEW_MS - 1));
        // wholly, or nothing known: withdrawn as before
        assert!(read_withdraws(Some(m2), 0));
        assert!(read_withdraws(None, m1));
    }

    #[test]
    fn the_identifier_is_the_chat_and_gives_the_key_back() {
        let key = "ann@example.org\u{1f}pavel@example.org";
        assert_eq!(identifier(key), "chat ann@example.org pavel@example.org");
        assert_eq!(key_of(&identifier(key)).as_deref(), Some(key));
        // A room's private message keeps its nick, spaces in nicks being allowed.
        let pm = "ann@example.org\u{1f}room@conf.example.org/Big Bob";
        assert_eq!(key_of(&identifier(pm)).as_deref(), Some(pm));
        // The throttle's summary has a key of its own.
        let summary = "another.im\u{1f}summary";
        assert_eq!(key_of(&identifier(summary)).as_deref(), Some(summary));
        assert_eq!(key_of("not ours"), None);
    }

    #[test]
    fn a_reply_goes_where_the_notice_came_from() {
        let key = "ann@example.org\u{1f}tea@conf.example.org";
        let to = |a: &str, c: &str| Some((a.to_owned(), c.to_owned()));
        assert_eq!(target(key, "Ann@example.org", "tea@conf.example.org?join", None), to("Ann@example.org", "tea@conf.example.org?join"));
        // An earlier version's notice: by what the page says of the chat.
        assert_eq!(target(key, "", "", Some(true)), to("ann@example.org", "tea@conf.example.org?join"));
        assert_eq!(target(key, "", "", Some(false)), to("ann@example.org", "tea@conf.example.org"));
        assert_eq!(target(key, "", "", None), None, "never a 1:1 message to what may be a room");
        assert_eq!(target("ann@example.org\u{1f}", "", "", Some(false)), None);
    }

    #[test]
    fn a_room_as_the_wire_names_it() {
        let a = Arrival { acc: "ann@x".into(), jid: "tea@conf.x?join".into(), nick: "bob".into(), body: "hi".into(), ..Arrival::default() };
        // Not listed by the page: only a mention, and titled as a room.
        assert!(!shell_posts(true, true, false, None, false, &a, false));
        assert!(shell_posts(true, true, false, None, false, &Arrival { mention: true, ..a.clone() }, false));
        assert_eq!(words_for(None, &a), ("tea".to_owned(), "bob: hi".to_owned()));
    }

    #[test]
    fn notices_are_grouped_by_account() {
        assert_eq!(thread("ann@example.org\u{1f}pavel@example.org"), "ann@example.org");
        assert_eq!(thread("odd"), "another.im");
        assert_eq!(thread("\u{1f}x"), "another.im");
    }

    #[test]
    fn every_page_sound_is_bundled() {
        let conf = include_str!("../tauri.macos.conf.json");
        for (name, file) in SOUNDS {
            let bundled = sound_file(name).unwrap();
            assert!(conf.contains(&format!("\"Resources/{bundled}\": \"../ui/public/sounds/{file}\"")), "{bundled} is not in tauri.macos.conf.json");
        }
        assert_eq!(sound_file("rising-pair").as_deref(), Some("notice-rising-pair.wav"));
        assert_eq!(sound_file("../etc/passwd"), None);
        assert_eq!(sound_file(""), None);
    }

    #[test]
    fn the_page_and_the_shell_name_the_same_sounds() {
        let page = include_str!("../../ui/src/state/notifications.ts");
        for (name, file) in SOUNDS {
            assert!(page.contains(&format!("{{ name: '{name}', file: '{file}' }}")), "{name} is not the page's");
        }
    }

    #[test]
    fn a_response_is_a_pick() {
        assert_eq!(pick(ACTION_DEFAULT, None), Pick::Open);
        assert_eq!(pick(ACTION_READ, None), Pick::Read);
        assert_eq!(pick(ACTION_REPLY, Some("  on my way ")), Pick::Reply("on my way".into()));
        assert_eq!(pick(ACTION_REPLY, Some("   ")), Pick::Nothing);
        assert_eq!(pick(ACTION_REPLY, None), Pick::Nothing);
        assert_eq!(pick(ACTION_DISMISS, None), Pick::Nothing);
        assert_eq!(pick("something else", None), Pick::Nothing);
    }

    #[test]
    fn the_words_are_the_pages_where_it_says_them() {
        let w = Words::default().merged(Some("Ответить"), None, Some(" "), Some("Сообщение"));
        assert_eq!(w, Words { reply: "Ответить".into(), read: "Mark as read".into(), send: "Send".into(), placeholder: "Сообщение".into() });
    }

    #[test]
    fn one_message_is_told_once() {
        let told = Told { ids: vec!["m1".into(), "a1".into()], at: 1_000 };
        assert!(same_message(Some(&told), &["a1".into()], 90_000));
        assert!(!same_message(Some(&told), &["m2".into()], 1_001));
        // Without ids, by time.
        let bare = Told { ids: vec![], at: 1_000 };
        assert!(same_message(Some(&bare), &["m1".into()], 1_000 + SAME_WINDOW_MS - 1));
        assert!(!same_message(Some(&bare), &[], 1_000 + SAME_WINDOW_MS));
        assert!(!same_message(Some(&bare), &[], 999));
        assert!(!same_message(None, &["m1".into()], 1_000));
    }

    fn arrival() -> Arrival {
        Arrival { acc: "ann@example.org".into(), jid: "pavel@example.org".into(), body: "hi".into(), ids: vec!["m1".into()], ..Arrival::default() }
    }

    #[test]
    fn what_only_the_page_can_word_is_left_to_it() {
        let chat = Chat { name: "Pavel".into(), ..Chat::default() };
        let a = Arrival { acc: "ann@example.org".into(), jid: "pavel@example.org".into(), body: "hi".into(), ..Arrival::default() };
        let posts = |c: &Chat, a: &Arrival| shell_posts(true, true, false, Some(c), false, a, false);
        assert!(posts(&chat, &a));
        assert!(!posts(&Chat { page: true, ..chat.clone() }, &a), "a secret chat, a room with somebody hidden");
        assert!(!posts(&chat, &Arrival { edited: true, ..a.clone() }));
        assert!(!posts(&chat, &Arrival { body: String::new(), ..a.clone() }), "a photo");
    }

    #[test]
    fn the_shell_posts_only_for_a_hidden_page_and_by_its_rules() {
        let a = arrival();
        let chat = Chat { name: "Pavel".into(), room: false, quiet: 0, page: false };
        assert!(shell_posts(true, true, false, Some(&chat), false, &a, false));
        // The page in sight posts its own.
        assert!(!shell_posts(false, true, false, Some(&chat), false, &a, false));
        // Nothing heard from the page yet: it decides.
        assert!(!shell_posts(true, false, false, Some(&chat), false, &a, false));
        // The page's throttle holds notices back on purpose.
        assert!(!shell_posts(true, true, true, Some(&chat), false, &a, false));
        // Muted, or told already.
        assert!(!shell_posts(true, true, false, Some(&chat), true, &a, false));
        assert!(!shell_posts(true, true, false, Some(&chat), false, &a, true));
        // Quiet levels: nothing, mentions only.
        let quiet = Chat { quiet: 2, ..chat.clone() };
        assert!(!shell_posts(true, true, false, Some(&quiet), false, &Arrival { mention: true, ..a.clone() }, false));
        let mentions = Chat { quiet: 1, room: true, ..chat.clone() };
        assert!(!shell_posts(true, true, false, Some(&mentions), false, &a, false));
        assert!(shell_posts(true, true, false, Some(&mentions), false, &Arrival { mention: true, ..a.clone() }, false));
        // A chat the page never listed: a contact's is told, a room PM's is left to the page.
        assert!(shell_posts(true, true, false, None, false, &a, false));
        assert!(!shell_posts(true, true, false, None, false, &Arrival { jid: "room@conf.example.org/bob".into(), ..a.clone() }, false));
        assert!(!shell_posts(true, true, false, None, false, &Arrival { acc: String::new(), ..a }, false));
    }

    #[test]
    fn the_shell_words_a_notice_as_the_page_does() {
        let a = arrival();
        let chat = Chat { name: "Pavel".into(), room: false, quiet: 0, page: false };
        assert_eq!(words_for(Some(&chat), &a), ("Pavel".into(), "hi".into()));
        let room = Chat { name: "Tea room".into(), room: true, quiet: 0, page: false };
        let said = Arrival { jid: "tea@conf.example.org".into(), nick: "bob".into(), ..a.clone() };
        assert_eq!(words_for(Some(&room), &said), ("Tea room".into(), "bob: hi".into()));
        // No name: a stranger's nick comes with the address, else the local part.
        assert_eq!(words_for(None, &Arrival { nick: "P".into(), ..a.clone() }), ("P (pavel@example.org)".into(), "hi".into()));
        assert_eq!(words_for(None, &a), ("pavel".into(), "hi".into()));
    }
}
