//! The Windows toasts' rules: what a chat's toast says and is called, and when Windows is
//! keeping the user undisturbed.
//!
//! A chat has one toast, as on Linux and as Telegram and Signal do on
//! Windows: its `Tag` names the chat and its `Group` the account, so a new
//! message replaces the toast in place (same tag and group) and reading the
//! chat anywhere removes it from the Action Center
//! (`ToastNotificationHistory::RemoveGroupedTagWithId`). Both are short
//! hashes of the notice key (`acc\x1fjid`, push_notice.rs `norm_key`):
//! Windows caps a tag and a group at 64 characters, and an address can be
//! longer. FNV-1a, not std's hasher, whose output may change between Rust
//! releases: a toast left in the Action Center by the previous version must
//! still be found by this one.
//!
//! The toast itself: the chat's name and the message, the chat's picture
//! as the round app-logo override (not the large inline image notify-rust
//! made of it), a Reply box where the page offers one, and never a sound
//! of its own (`<audio silent="true"/>`): the page plays the app's chosen
//! notice sound, when the shell says it may ([`quiet`]).
//!
//! Plain `std`, tested under `make test-shell`; the WinRT calls are in
//! notify_windows.rs.

/// The toast's `launch` argument: a click on the toast's body.
pub const LAUNCH_OPEN: &str = "open";

/// The Reply button's `arguments`, and the id of the text box it sends.
pub const REPLY: &str = "reply";

/// The Mark read button's `arguments`.
pub const READ: &str = "read";

/// FNV-1a, 64 bits.
fn fnv64(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// A chat's toast tag: 16 hex characters of its notice key.
pub fn tag(key: &str) -> String {
    format!("{:016x}", fnv64(key))
}

/// A chat's toast group: 16 hex characters of its account, the key's part
/// before the separator (the whole key when it has none).
pub fn group(key: &str) -> String {
    group_in(key, None)
}

/// [`group`] for an instance: `scope` names an instance with a store of
/// its own (a `--profile`, directories given by hand), folded in after the
/// account, so two instances with the same account never replace or
/// withdraw each other's toasts, which all go out under the one
/// AppUserModelID. None, the default
/// instance, is [`group`] as it always was, so a toast an earlier version
/// left in the Action Center is still found.
pub fn group_in(key: &str, scope: Option<&str>) -> String {
    let acc = key.split_once('\u{1f}').map_or(key, |(acc, _)| acc);
    match scope {
        None => format!("{:016x}", fnv64(acc)),
        Some(scope) => format!("{:016x}", fnv64(&format!("{acc}\u{1f}{scope}"))),
    }
}

/// The id notify.rs keeps for a chat's toast: the low half of its tag's
/// hash. Stable per chat, so the same id comes back for a replaced toast.
pub fn id(key: &str) -> u32 {
    fnv64(key) as u32
}

/// The ids this process gave chats' toasts (`Ids::id_for`): each chat one
/// id, for the process's life, and never one id for two chats. The low half
/// of an unkeyed hash collides on purpose for whoever wants it (B2-M2): a
/// JID on the attacker's own server whose `id` is a contact's, and the
/// click or the Reply on the contact's toast went to whichever chat
/// notify.rs's map named first. A chat whose `id` another chat holds takes
/// the next free one.
#[derive(Default, Debug)]
pub struct Ids {
    by_key: std::collections::HashMap<String, u32>,
    taken: std::collections::HashSet<u32>,
}

impl Ids {
    /// `key`'s id: the one it was given, else `id(key)`, else the next one
    /// up no other chat holds.
    pub fn id_for(&mut self, key: &str) -> u32 {
        self.id_from(key, id(key))
    }

    fn id_from(&mut self, key: &str, first: u32) -> u32 {
        if let Some(&id) = self.by_key.get(key) {
            return id;
        }
        let mut id = first;
        while self.taken.contains(&id) {
            id = id.wrapping_add(1);
        }
        self.taken.insert(id);
        self.by_key.insert(key.to_owned(), id);
        id
    }
}

/// `s` as XML text or an attribute value: escaped, and without the
/// characters XML 1.0 cannot carry (a control character in a message would
/// make `XmlDocument::LoadXml` refuse the whole toast).
pub fn xml_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' | '\r' => out.push(c),
            c if (c as u32) < 0x20 || c == '\u{fffe}' || c == '\u{ffff}' => {}
            c => out.push(c),
        }
    }
    out
}

/// A file path as the `file:///` URI a toast's image takes: forward
/// slashes, and every byte outside the unreserved set percent-encoded
/// (a space in a user's name, a non-ASCII folder). The drive's colon stays.
pub fn file_uri(path: &str) -> String {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let mut out = String::from("file:///");
    for (i, b) in path.replace('\\', "/").bytes().enumerate() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => out.push(b as char),
            b':' if i == 1 => out.push(':'),
            b => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The Reply box's words, in the page's language.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reply<'a> {
    /// The button: "Reply".
    pub label: &'a str,
    /// The empty box: "Write a message…".
    pub hint: &'a str,
    /// The button beside it that reads the chat, "Mark read", where the
    /// page offers one.
    pub read: Option<&'a str>,
}

/// The most characters of a toast's body: Windows documents 5 KB for the
/// whole XML, and shows four lines.
const MAX_BODY: usize = 1_000;

/// `body` as a toast can hold it.
fn shown_body(body: &str) -> String {
    match body.char_indices().nth(MAX_BODY) {
        Some((at, _)) => format!("{}…", &body[..at]),
        None => body.to_owned(),
    }
}

/// A chat's toast as XML: title, body, the picture (a file path) round in
/// the logo's place, the Reply box when offered, Mark read after it, and
/// no sound.
pub fn xml(title: &str, body: &str, image: Option<&str>, reply: Option<Reply<'_>>) -> String {
    let mut x = format!(r#"<toast launch="{LAUNCH_OPEN}"><visual><binding template="ToastGeneric">"#);
    x.push_str(&format!("<text>{}</text>", xml_text(title)));
    if !body.is_empty() {
        x.push_str(&format!("<text>{}</text>", xml_text(&shown_body(body))));
    }
    if let Some(path) = image {
        x.push_str(&format!(r#"<image placement="appLogoOverride" hint-crop="circle" src="{}"/>"#, xml_text(&file_uri(path))));
    }
    x.push_str("</binding></visual>");
    if let Some(r) = reply {
        x.push_str(&format!(
            r#"<actions><input id="{REPLY}" type="text" placeHolderContent="{}"/><action content="{}" arguments="{REPLY}" hint-inputId="{REPLY}" activationType="foreground"/>"#,
            xml_text(r.hint),
            xml_text(r.label),
        ));
        if let Some(read) = r.read.filter(|w| !w.is_empty()) {
            x.push_str(&format!(r#"<action content="{}" arguments="{READ}" activationType="foreground"/>"#, xml_text(read)));
        }
        x.push_str("</actions>");
    }
    x.push_str(r#"<audio silent="true"/></toast>"#);
    x
}

/// What a click on a toast asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Click {
    /// The body (or anything but a Reply with text): open the chat.
    Open,
    /// The Reply button with this text.
    Reply(String),
    /// The Mark read button.
    Read,
}

/// The click from the activation's `Arguments` and the Reply box's text.
/// A Reply with an empty box opens the chat, as a body click does; Mark
/// read reads the chat whatever the box holds.
pub fn click(arguments: &str, reply_text: Option<&str>) -> Click {
    if arguments == READ {
        return Click::Read;
    }
    match reply_text.map(str::trim) {
        Some(text) if arguments == REPLY && !text.is_empty() => Click::Reply(text.to_owned()),
        _ => Click::Open,
    }
}

/// The account of the key the page gives a notice that is no chat's: the
/// throttle's summary (state/notifications.ts SUMMARY_KEY).
const NO_CHAT_ACCOUNT: &str = "another.im";

/// The account and the chat a toast's key names, for the page to open or
/// to send a reply to when it no longer knows the notice (it reloaded
/// since); both empty for a key that names no chat (the throttle's
/// summary, an account alone).
pub fn chat_named(key: &str) -> (&str, &str) {
    match key.split_once('\u{1f}') {
        Some((acc, jid)) if !acc.is_empty() && !jid.is_empty() && acc != NO_CHAT_ACCOUNT => (acc, jid),
        _ => ("", ""),
    }
}

/// Whether a toast's dismissal means it is gone, so its chat's id is
/// forgotten: the user closed it (`ToastDismissalReason::UserCanceled`, 0).
/// A banner timing out (2) has gone into the Action Center, still there;
/// one the app hid (1) was replaced or withdrawn by us.
pub fn dismissal_forgets(reason: i32) -> bool {
    reason == 0
}

/// `SHQueryUserNotificationState`'s answers (QUERY_USER_NOTIFICATION_STATE).
pub mod quns {
    pub const NOT_PRESENT: i32 = 1;
    pub const BUSY: i32 = 2;
    pub const RUNNING_D3D_FULL_SCREEN: i32 = 3;
    pub const PRESENTATION_MODE: i32 = 4;
    pub const ACCEPTS_NOTIFICATIONS: i32 = 5;
    pub const QUIET_TIME: i32 = 6;
    pub const APP: i32 = 7;
}

/// `ToastNotificationManagerForUser::NotificationMode` (Windows 10 2004+):
/// 0 unrestricted, 1 priority only (Do Not Disturb, Focus assist), 2 alarms only.
pub const MODE_UNRESTRICTED: i32 = 0;

/// What Windows' state allows a notice now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quiet {
    /// The page's notice sound plays.
    pub sound: bool,
    /// The toast pops up as a banner (it is listed in the Action Center
    /// either way).
    pub popup: bool,
}

/// Windows' state as read for one notice; None where the call failed or
/// the system is too old to answer, which counts as "nothing in the way".
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct State {
    /// `SHQueryUserNotificationState`.
    pub quns: Option<i32>,
    /// `NotificationMode`.
    pub mode: Option<i32>,
    /// The app's toasts allowed (`ToastNotifier::Setting` is Enabled): off
    /// in Settings > System > Notifications, for us or for every app.
    pub enabled: Option<bool>,
}

/// The rule: no sound in an exclusive full-screen Direct3D app (a game),
/// in presentation mode, in Windows' first hour after a set-up
/// (`QUIET_TIME`), while Do Not Disturb or Focus assist holds notices back,
/// or while the app's notifications are turned off. The banner is held back
/// only for the game and the presentation, the two the person cannot miss
/// being in; for the rest it is left to Windows, whose Focus assist has
/// its own rules for full screen, games and quiet hours and lets an app on
/// the priority list through. `BUSY` and `APP` hold nothing back, neither
/// the banner nor the sound nor the taskbar's flash: they are guesses
/// Windows makes from the window in front. A maximised window under an
/// auto-hidden taskbar covers the screen and reads as busy, our own window
/// included, and a banner held back on them went to the Action Center
/// unseen while the window was open (a Windows 10 tester, 2026-12-16: no
/// notice for another chat or another account until the window was
/// minimised); `APP` is any Store app in front (Settings, Photos, the
/// Calculator). The banner popped there without its sound, where a toast
/// with a sound of its own would have played it; a full screen that is to
/// be left alone is Focus assist's own rule, read as `mode`. The screen
/// locked or the user away (`NOT_PRESENT`) holds nothing back.
pub fn quiet(state: State) -> Quiet {
    let busy = matches!(state.quns, Some(quns::RUNNING_D3D_FULL_SCREEN | quns::PRESENTATION_MODE | quns::QUIET_TIME));
    let away_from_banners = matches!(state.quns, Some(quns::RUNNING_D3D_FULL_SCREEN | quns::PRESENTATION_MODE));
    let held = state.mode.is_some_and(|m| m != MODE_UNRESTRICTED);
    let off = state.enabled == Some(false);
    Quiet { sound: !(busy || held || off), popup: !away_from_banners }
}

/// Whether `ToastNotifier::Setting` (as its number) says the app's toasts
/// are turned off by the person or by policy: DisabledForApplication (1),
/// DisabledForUser (2), DisabledByGroupPolicy (3). DisabledByManifest (4),
/// a packaged app's, is no word of the person's; an unread setting counts
/// as on. The delivery sheet says so in one line.
pub fn turned_off(setting: Option<i32>) -> bool {
    matches!(setting, Some(1..=3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_message_is_cut_to_what_a_toast_takes() {
        let x = xml("Ann", &"я".repeat(6_000), None, None);
        assert!(x.len() < 5_000 && x.contains("я…</text>"), "{}", x.len());
        assert_eq!(shown_body(&"я".repeat(MAX_BODY)), "я".repeat(MAX_BODY));
    }

    #[test]
    fn notifications_read_as_turned_off_only_by_the_person_or_a_policy() {
        assert!(!turned_off(None), "unread");
        assert!(!turned_off(Some(0)), "Enabled");
        assert!(turned_off(Some(1)) && turned_off(Some(2)) && turned_off(Some(3)));
        assert!(!turned_off(Some(4)), "DisabledByManifest");
    }

    #[test]
    fn tags_are_short_stable_and_per_chat() {
        let a = "me@example.org\u{1f}friend@example.org";
        assert_eq!(tag(a).len(), 16);
        assert_eq!(tag(a), tag(a));
        assert_ne!(tag(a), tag("me@example.org\u{1f}other@example.org"));
        // FNV-1a's own test vectors: the empty string and "a".
        assert_eq!(tag(""), "cbf29ce484222325");
        assert_eq!(tag("a"), "af63dc4c8601ec8c");
        let long = format!("me@example.org\u{1f}{}@example.org", "x".repeat(300));
        assert!(tag(&long).len() <= 64);
    }

    #[test]
    fn a_group_is_the_account() {
        let g = group("me@example.org\u{1f}friend@example.org");
        assert_eq!(g, group("me@example.org\u{1f}room@conference.example.org"));
        assert_eq!(g, group("me@example.org"));
        assert_ne!(g, group("work@example.com\u{1f}friend@example.org"));
        assert_eq!(g.len(), 16);
    }

    #[test]
    fn an_instance_of_its_own_has_groups_of_its_own() {
        let k = "me@example.org\u{1f}friend@example.org";
        assert_eq!(group_in(k, None), group(k), "the default instance's groups are as before");
        let work = group_in(k, Some("toast.store.work"));
        assert_ne!(work, group(k));
        assert_ne!(work, group_in(k, Some("toast.store.test")));
        assert_eq!(work, group_in("me@example.org\u{1f}room@conference.example.org", Some("toast.store.work")), "still one group per account");
        assert_eq!(work.len(), 16);
    }

    #[test]
    fn the_id_is_the_tags_low_half() {
        let k = "me@example.org\u{1f}friend@example.org";
        assert_eq!(id(k), u32::from_str_radix(&tag(k)[8..], 16).unwrap());
        assert_eq!(id(k), id(k));
    }

    #[test]
    fn text_is_escaped_and_control_characters_dropped() {
        assert_eq!(xml_text(r#"<b>"tea" & 'cake'</b>"#), "&lt;b&gt;&quot;tea&quot; &amp; &apos;cake&apos;&lt;/b&gt;");
        assert_eq!(xml_text("a\u{0}b\u{7}c\nd\te"), "abc\nd\te");
        assert_eq!(xml_text("привет 👋"), "привет 👋");
    }

    #[test]
    fn file_uris() {
        assert_eq!(file_uri(r"C:\Users\Ann Lee\AppData\a.png"), "file:///C:/Users/Ann%20Lee/AppData/a.png");
        assert_eq!(file_uri(r"\\?\C:\x\a.png"), "file:///C:/x/a.png");
        assert_eq!(file_uri(r"C:\Пользователи\a.png"), "file:///C:/%D0%9F%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D1%82%D0%B5%D0%BB%D0%B8/a.png");
        assert_eq!(file_uri(r"C:\a:b.png"), "file:///C:/a%3Ab.png");
    }

    #[test]
    fn a_plain_toast() {
        assert_eq!(
            xml("Ann", "hi & bye", None, None),
            r#"<toast launch="open"><visual><binding template="ToastGeneric"><text>Ann</text><text>hi &amp; bye</text></binding></visual><audio silent="true"/></toast>"#
        );
        assert!(!xml("Ann", "", None, None).contains("<text></text>"));
    }

    #[test]
    fn the_picture_is_the_round_logo_and_reply_a_box() {
        let x = xml("Ann", "hi", Some(r"C:\c\a b.png"), Some(Reply { label: "Ответить", hint: "Напишите \"сообщение\"…", read: None }));
        assert!(x.contains(r#"<image placement="appLogoOverride" hint-crop="circle" src="file:///C:/c/a%20b.png"/>"#), "{x}");
        assert!(!x.contains("<image id="));
        assert!(x.contains(r#"<input id="reply" type="text" placeHolderContent="Напишите &quot;сообщение&quot;…"/>"#), "{x}");
        assert!(x.contains(r#"<action content="Ответить" arguments="reply" hint-inputId="reply" activationType="foreground"/>"#), "{x}");
        assert!(x.ends_with(r#"</actions><audio silent="true"/></toast>"#), "{x}");
    }

    #[test]
    fn mark_read_is_a_button_after_the_reply_box() {
        let x = xml("Ann", "hi", None, Some(Reply { label: "Reply", hint: "Write a message…", read: Some("Mark <read>") }));
        assert!(
            x.ends_with(r#"<action content="Reply" arguments="reply" hint-inputId="reply" activationType="foreground"/><action content="Mark &lt;read&gt;" arguments="read" activationType="foreground"/></actions><audio silent="true"/></toast>"#),
            "{x}"
        );
        // No word for it, no button.
        let none = xml("Ann", "hi", None, Some(Reply { label: "Reply", hint: "Write a message…", read: Some("") }));
        assert!(!none.contains(r#"arguments="read""#), "{none}");
        assert_eq!(click(READ, None), Click::Read);
        assert_eq!(click(READ, Some("half a reply")), Click::Read, "the box's words are not sent by Mark read");
    }

    #[test]
    fn clicks() {
        assert_eq!(click(LAUNCH_OPEN, None), Click::Open);
        assert_eq!(click("", None), Click::Open);
        assert_eq!(click(REPLY, Some("  thanks ")), Click::Reply("thanks".into()));
        assert_eq!(click(REPLY, Some("   ")), Click::Open);
        assert_eq!(click(REPLY, None), Click::Open);
        assert_eq!(click(LAUNCH_OPEN, Some("text")), Click::Open);
    }

    #[test]
    fn a_key_names_its_chat_and_the_summary_none() {
        assert_eq!(chat_named("me@example.org\u{1f}friend@example.org"), ("me@example.org", "friend@example.org"));
        assert_eq!(chat_named("me@example.org\u{1f}room@conference.example.org/Nick"), ("me@example.org", "room@conference.example.org/Nick"));
        assert_eq!(chat_named("another.im\u{1f}summary"), ("", ""), "the throttle's summary");
        assert_eq!(chat_named("me@example.org\u{1f}"), ("", ""), "an account alone");
        assert_eq!(chat_named("\u{1f}friend@example.org"), ("", ""));
        assert_eq!(chat_named("me@example.org"), ("", ""));
    }

    #[test]
    fn only_the_users_dismissal_forgets() {
        assert!(dismissal_forgets(0));
        assert!(!dismissal_forgets(1));
        assert!(!dismissal_forgets(2));
    }

    #[test]
    fn nothing_in_the_way_rings_and_pops() {
        let loud = Quiet { sound: true, popup: true };
        assert_eq!(quiet(State::default()), loud);
        assert_eq!(quiet(State { quns: Some(quns::ACCEPTS_NOTIFICATIONS), mode: Some(MODE_UNRESTRICTED), enabled: Some(true) }), loud);
        assert_eq!(quiet(State { quns: Some(quns::NOT_PRESENT), ..State::default() }), loud);
    }

    #[test]
    fn a_game_or_a_presentation_is_silent_and_listed_only() {
        for q in [quns::RUNNING_D3D_FULL_SCREEN, quns::PRESENTATION_MODE] {
            assert_eq!(quiet(State { quns: Some(q), ..State::default() }), Quiet { sound: false, popup: false }, "quns {q}");
        }
    }

    #[test]
    fn busy_by_windows_guess_holds_nothing_back() {
        // BUSY: a maximised window under an auto-hidden taskbar, ours
        // included; APP: a store app in front. The banner of a message in
        // another chat or another account must still pop while the window
        // is open (2026-12-16), and with its sound, as a toast that
        // sounded by itself would.
        for q in [quns::BUSY, quns::APP] {
            assert_eq!(quiet(State { quns: Some(q), ..State::default() }), Quiet { sound: true, popup: true }, "quns {q}");
        }
        // Windows' first hour after a set-up: silent, the banner Windows'.
        assert_eq!(quiet(State { quns: Some(quns::QUIET_TIME), ..State::default() }), Quiet { sound: false, popup: true });
        // Focus assist's own rule for a full screen: silent, and still
        // Windows' to hold the banner.
        assert_eq!(quiet(State { quns: Some(quns::BUSY), mode: Some(1), enabled: Some(true) }), Quiet { sound: false, popup: true });
    }

    #[test]
    fn do_not_disturb_and_turned_off_are_silent() {
        for mode in [1, 2] {
            assert_eq!(quiet(State { mode: Some(mode), ..State::default() }), Quiet { sound: false, popup: true });
        }
        assert_eq!(quiet(State { enabled: Some(false), ..State::default() }), Quiet { sound: false, popup: true });
    }

    #[test]
    fn two_chats_whose_hashes_collide_never_share_a_toast_id() {
        let mut ids = Ids::default();
        let contact = "ann@another.im\u{1f}bob@another.im";
        let attacker = "ann@another.im\u{1f}x7q@evil.example";
        // The attacker's JID hashes to the contact's id (forced here).
        let a = ids.id_from(contact, 42);
        let b = ids.id_from(attacker, 42);
        assert_eq!(a, 42);
        assert_ne!(a, b);
        // Each keeps its own for the process's life, whatever order.
        assert_eq!(ids.id_from(attacker, 42), b);
        assert_eq!(ids.id_from(contact, 42), a);
        assert_eq!(ids.id_for(contact), a);
        // A chat with no clash gets its hash's id, as before.
        let k = "ann@another.im\u{1f}carol@another.im";
        assert_eq!(ids.id_for(k), id(k));
        // At the top of the range the next one wraps round.
        let mut top = Ids::default();
        assert_eq!(top.id_from("a", u32::MAX), u32::MAX);
        assert_eq!(top.id_from("b", u32::MAX), 0);
    }
}
