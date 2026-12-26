//! What a push's notice says on the desktop and Android shells, as
//! `ui/src/push/notice.ts` words it in the browser: plain `std`, tested alone
//! under `make test-shell` like `outbox.rs`.
//!
//! A push never carries a message's text. mod_apush seals only who, how many
//! and what (push_crypto.rs `summary_of` reads its JSON). The notice is the
//! sender -- their address, after the name the server gives for them where it
//! gives one ([notice_who]); a room by its bookmark's name, else its address's
//! local part: "nick · room" in a room -- as its title and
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
    /// A room's name in the bookmarks. In a 1:1 the roster's, or the bare
    /// address where that has none. Nothing in the summary vouches for it,
    /// so it is never shown alone.
    pub name: String,
    /// What a 1:1 sender the roster has no name for calls themselves.
    pub claimed: String,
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
    /// mod_apush's `t`: the server's time when it made the summary, in unix
    /// ms (a message's push), or of the read or write a `read` push reports.
    /// 0 when the server sets none (an older one). Android withdraws a
    /// chat's notice on a read push only when its `t` is not older than the
    /// newest message push's for that chat (PushNotices.readWithdraws), so a
    /// read that overtook a later message leaves that message's notice up.
    pub t: u64,
    /// mod_apush's `kind: "sealed"` (https://ns.another.im/push/sealed/0):
    /// the one wake for the encrypted rooms on mentions only, whose messages
    /// the server cannot read. Nothing to show for it: a run reads them.
    pub sealed: bool,
    /// Its `any`: the sender said that somebody is mentioned (`sender` and
    /// `name` are then the room's, `id` the message's), never whom.
    pub any: bool,
    /// Its `kind` is none this app knows (a later server's), or missing.
    pub unknown: bool,
}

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

/// A chat's notice key: `acc\u{1f}jid`, both as `notice_jid` writes them, a
/// room bare: libtacky names one `room@service?join`, the page's keys do not
/// (state/notifications.ts `keyFor`).
pub fn notice_key(acc: &str, jid: &str) -> String {
    format!("{}\u{1f}{}", notice_jid(acc), notice_jid(jid.strip_suffix("?join").unwrap_or(jid)))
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

/// Whether `acc` is one of `ours`, but for case.
#[cfg_attr(not(any(target_os = "android", feature = "desktop")), allow(dead_code))]
pub fn is_ours<'a>(acc: &str, ours: impl IntoIterator<Item = &'a str>) -> bool {
    let want = notice_jid(acc);
    !want.is_empty() && ours.into_iter().any(|a| notice_jid(a) == want)
}

/// Whether a push is for no account here: one logged out or wiped (Start
/// over) while its server could not be told, which goes on pushing. Its tag
/// is not in the map (`tagged`: the account the map names), or, over FCM with
/// no tag, its summary names an account that is not one of `ours`; and with
/// no account here at all, any. Such a push shows nothing. A push of ours
/// always passes: its tag is in the map before its registration is declared.
#[cfg_attr(not(any(target_os = "android", feature = "desktop")), allow(dead_code))]
pub fn nobodys<'a>(tag: &str, tagged: Option<&str>, summary: Option<&str>, fcm: bool, ours: impl IntoIterator<Item = &'a str>) -> bool {
    if !tag.is_empty() {
        return tagged.is_none_or(str::is_empty);
    }
    let mut ours = ours.into_iter();
    match summary.filter(|a| fcm && !a.is_empty()) {
        Some(acc) => !is_ours(acc, ours),
        None => ours.next().is_none(),
    }
}

/// Whose push it is, and whether its sealed summary may be believed
/// (Android's push_android.rs, the Linux connector's unifiedpush.rs). The install has one envelope key and one
/// UnifiedPush endpoint for all its accounts, and every account's server is
/// given both, so any of them can seal a summary naming another account:
///
/// - over UnifiedPush every push carries its account's tag (`tagged`: the
///   account the tag map names): a summary naming another account is a
///   forgery and the push is dropped (`None`); a tag the map does not know
///   names no account, and its summary is not taken (`Some(("", false))`);
/// - over FCM (`fcm`) there is no tag but the public App Server's: with
///   none (`tag` empty: our own servers' pushes) the summary's `account` is
///   all there is to say whose push it is; with one the map does not know
///   the summary is not taken, as over UnifiedPush.
#[cfg_attr(not(any(target_os = "android", feature = "desktop")), allow(dead_code))]
pub fn push_account<'a>(tag: &str, tagged: Option<&str>, summary: Option<&str>, fcm: bool, ours: impl IntoIterator<Item = &'a str>) -> Option<(String, bool)> {
    let summary = summary.filter(|a| !a.is_empty());
    match tagged.filter(|a| !a.is_empty()) {
        Some(acc) => match summary {
            Some(s) if notice_jid(s) != notice_jid(acc) => None,
            _ => Some((acc.to_owned(), true)),
        },
        // A tag the map does not know names no account, over FCM too: any
        // server of the user's holds the envelope key and could register
        // the token under a tag of its own making.
        None if fcm && tag.is_empty() => Some((summary.map(|s| account_for(s, ours)).unwrap_or_default(), true)),
        None => Some((String::new(), false)),
    }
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

/// The most characters of a title that names somebody by the address.
const TITLE_MAX: usize = 40;
/// The most of an address beside a name, and the fewest of the name.
const BESIDE_MAX: usize = 26;
const NAME_MIN: usize = 10;

/// A character that shows as nothing or turns the text round it (Unicode Cf).
fn invisible(c: char) -> bool {
    matches!(c, '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' | '\u{890}'..='\u{891}' | '\u{8e2}' | '\u{180e}'
        | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}'
        | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0001}' | '\u{e0020}'..='\u{e007f}')
}

fn plain_words(s: &str) -> String {
    let seen: String = s.chars().filter(|&c| !invisible(c)).collect();
    seen.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// An address in at most `max` characters, the end of its domain always there.
fn fitted(address: &str, max: usize) -> String {
    let c: Vec<char> = address.chars().collect();
    if c.len() <= max {
        return address.to_owned();
    }
    let text = |c: &[char]| c.iter().collect::<String>();
    let Some(at) = c.iter().rposition(|&x| x == '@').filter(|&i| i > 0) else {
        return format!("…{}", text(&c[c.len() + 1 - max..]));
    };
    let domain = &c[at + 1..];
    if domain.len() + 5 <= max {
        return format!("{}…@{}", text(&c[..max - domain.len() - 2]), text(domain));
    }
    format!("{}…@…{}", text(&c[..at.min(3)]), text(&domain[(domain.len() + 6).saturating_sub(max)..]))
}

/// "Name (address)" in one line of a notice, which a phone cuts at its end:
/// the name gives way first, and the address keeps its domain's end, which
/// says whose server it is. The address alone where the name is none or the
/// address again. ui/src/push/who.ts and NoticeWho.kt are the same.
pub fn notice_who(name: &str, address: &str) -> String {
    let said = plain_words(name);
    if said.is_empty() || said.to_lowercase() == address.to_lowercase() {
        return fitted(address, TITLE_MAX);
    }
    let beside = fitted(address, BESIDE_MAX);
    let max = NAME_MIN.max(TITLE_MAX - 3 - beside.chars().count());
    let name = if said.chars().count() <= max { said } else { format!("{}…", said.chars().take(max - 1).collect::<String>().trim_end()) };
    format!("{name} ({beside})")
}

/// The notice a push becomes: (title, body). `kind` is the push body's own
/// (apushd's `call` for a call), `acc` the account its tag names.
pub fn notice(kind: &str, acc: &str, summary: Option<&Summary>) -> (String, String) {
    let sender = summary.map(|s| s.sender.as_str()).unwrap_or("");
    let local = sender.split('@').next().filter(|s| !s.is_empty()).map(unescape_node).unwrap_or_else(|| sender.to_owned());
    let named = match summary {
        // A room, or a private message in one: who wrote stands before it.
        Some(s) if !s.nick.is_empty() || s.sealed => Some(s.name.clone()).filter(|n| !n.is_empty()).unwrap_or(local),
        Some(s) if !sender.is_empty() => {
            // The server's word for nobody known: the address again.
            let known = s.name.to_lowercase() != sender.to_lowercase() && !s.name.is_empty();
            let address = if sender.starts_with('@') { sender.to_owned() } else { format!("{local}{}", sender.find('@').map(|i| &sender[i..]).unwrap_or("")) };
            let who = notice_who(if known { &s.name } else { &s.claimed }, &address);
            // "Call from " stands before it in the line: where both do not fit, the address alone.
            let max = if kind == "call" || s.call { TITLE_MAX - "Call from ".len() } else { TITLE_MAX };
            if who.chars().count() <= max { who } else { fitted(&address, max) }
        }
        _ => local,
    };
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
    let who = match summary.map(|s| s.nick.as_str()).filter(|n| !n.is_empty()) {
        Some(nick) => format!("{nick} · {named}"),
        None => named,
    };
    let count = summary.map(|s| s.count).unwrap_or(1);
    (who, if summary.is_some_and(|s| s.mention) { mentioned(count) } else { new_messages(count) })
}

/// The chat a push's notice opens: the sender, but a room's message (a
/// `nick` beside the room's bare address) as the room's own chat,
/// `room@service?join`, as libtacky and the page name it -- never a 1:1
/// chat with the room's address, which an older build may have left
/// holding the room's old words. A room's private message
/// (`room@service/nick`) stays itself. The notice's key stays the bare
/// address's (`notice_key`): both name one chat. Android's (push_android.rs).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn notice_chat(summary: Option<&Summary>) -> String {
    let Some(s) = summary else { return String::new() };
    let room = (!s.nick.is_empty() || s.sealed) && !s.call && !s.subscribe && !s.sender.is_empty() && !s.sender.contains('/') && !s.sender.ends_with("?join");
    if room { format!("{}?join", s.sender) } else { s.sender.clone() }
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
    /// The wake for the encrypted rooms on mentions only ([Summary::sealed]):
    /// Android connects and reads them; the desktop asks for none.
    Sealed,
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
            PushKind::Sealed => "sealed",
            PushKind::Message | PushKind::Nothing => "alert",
        }
    }
}

/// A push's kind from its body's `kind` (apushd's, in the clear) and its
/// summary, when the envelope opened.
pub fn push_kind(body_kind: &str, summary: Option<&Summary>) -> PushKind {
    if summary.is_some_and(|s| s.sealed) {
        return PushKind::Sealed;
    }
    if body_kind == "call" || summary.is_some_and(|s| s.call) {
        return PushKind::Call;
    }
    match summary {
        Some(s) if s.call_end => PushKind::CallEnd,
        Some(s) if s.read => PushKind::Read,
        Some(s) if s.subscribe && !s.sender.is_empty() => PushKind::Subscribe,
        // A read (or call's end) whose envelope did not open: nothing to name,
        // and a "New message" for it would be a notice for nothing.
        // So is a wake that is not the rooms' one.
        _ if matches!(body_kind, "callend" | "read" | "wake" | "sealed") => PushKind::Nothing,
        _ => PushKind::Message,
    }
}

/// Whether a wake carries an envelope (`enc`) that says nothing to this app:
/// it did not open (`summary` none), sealed to a key since made again or not
/// the server's at all, or its kind is not known here. In Doze it
/// may have taken a sealed wake's place, so Android reads for it as for one,
/// for every account (the push names none that can be believed) and under
/// PushWait's wait.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn unopened_wake(body_kind: &str, enc: Option<&str>, summary: Option<&Summary>) -> bool {
    matches!(body_kind, "wake" | "sealed") && enc.is_some_and(|e| !e.is_empty()) && summary.is_none_or(|s| s.unknown)
}

/// What the Linux connector does with a push the live session is not in
/// front for (unifiedpush.rs `on_message`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesktopAct {
    /// Nothing to show: a read push or a sealed wake (the desktop asks none, PL1) or a call's
    /// end whose envelope did not open.
    Nothing,
    /// The push's notice, as before.
    Show,
    /// A push naming no chat (stock mod_cloud_notify, apushd's public path,
    /// an envelope that did not open; a call naming no caller): nothing
    /// proves there is a message, or that its chat is not muted. The
    /// backend catches up (the app made hidden, or the running one told to
    /// look) and alerts for what deserves it; the senderless notice shows
    /// only when the account has not connected [SENDERLESS_LATE_MS] on
    /// ([senderless_shows]).
    CatchUp,
}

/// A push's act on the desktop from its kind and the summary's sender.
pub fn desktop_act(kind: PushKind, sender: &str) -> DesktopAct {
    match kind {
        PushKind::Nothing | PushKind::Read | PushKind::Sealed => DesktopAct::Nothing,
        PushKind::Message | PushKind::Call if sender.is_empty() => DesktopAct::CatchUp,
        _ => DesktopAct::Show,
    }
}

/// How long a push naming no chat waits for its account to connect before
/// its senderless notice shows.
pub const SENDERLESS_LATE_MS: u64 = 30_000;

/// How often an account's senderless notice may show: at most once in this long.
pub const SENDERLESS_EVERY_MS: u64 = 15 * 60_000;

/// Whether the senderless notice of a push heard at `heard` shows at `now`:
/// the account has not connected since (`connected`, its last connect), and
/// none of its senderless notices showed in the last [SENDERLESS_EVERY_MS]
/// (`shown`). Milliseconds on one clock.
pub fn senderless_shows(heard: u64, connected: Option<u64>, shown: Option<u64>, now: u64) -> bool {
    if connected.is_some_and(|c| c >= heard) {
        return false;
    }
    !shown.is_some_and(|s| now >= s && now - s < SENDERLESS_EVERY_MS)
}

/// How often a push may nudge the running backend (`conn network_changed`).
pub const NUDGE_EVERY_MS: u64 = 60_000;

/// When the backend was last nudged for a push: a push tells of a session
/// the server holds or thinks gone, so the backend looks at its stream -- a
/// frozen or silently dead one is replaced -- at most once a minute.
#[derive(Debug, Default)]
pub struct Nudges(Option<u64>);

impl Nudges {
    /// Whether a nudge at `now` (ms) goes; noted when it does.
    pub fn due(&mut self, now: u64) -> bool {
        if self.0.is_some_and(|last| now >= last && now - last < NUDGE_EVERY_MS) {
            return false;
        }
        self.0 = Some(now);
        true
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

/// What the live session told and read, by notice key: a push a distributor
/// held back over a sleep may come after both.
#[derive(Debug, Default)]
pub struct Live {
    /// The ids of the messages the page's notices told, the newest last.
    told: std::collections::HashMap<String, std::collections::VecDeque<String>>,
    /// Up to when (ms) each chat is read, here or on another device.
    read: std::collections::HashMap<String, u64>,
}

/// How many ids a chat keeps: more messages than a distributor holds back.
const TOLD_IDS: usize = 200;

impl Live {
    pub fn told(&mut self, key: &str, ids: &[String]) {
        let kept = self.told.entry(key.to_owned()).or_default();
        kept.extend(ids.iter().filter(|i| !i.is_empty()).cloned());
        while kept.len() > TOLD_IDS {
            kept.pop_front();
        }
    }

    pub fn read(&mut self, key: &str, up_to: u64) {
        let at = self.read.entry(key.to_owned()).or_default();
        *at = up_to.max(*at);
    }

    /// Whether the message of push `s` was told or read already: by its ids,
    /// or by a read point not older than the push. A notice being up says
    /// nothing, nor does a push without ids or a time.
    pub fn knows(&self, key: &str, s: &Summary) -> bool {
        let told = self.told.get(key).is_some_and(|ids| [&s.id, &s.archive_id].iter().any(|i| !i.is_empty() && ids.contains(i)));
        told || (s.t > 0 && self.read.get(key).is_some_and(|at| *at >= s.t))
    }
}

#[cfg(test)]
mod tests {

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
        // A room as libtacky's `notify <Notify>` names it and as the page's keys do.
        assert_eq!(notice_key("ann@another.im", "Tea@Conf.Example.org?join"), notice_key("ann@another.im", "tea@conf.example.org"));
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
    fn a_push_is_the_tags_account_and_a_summary_naming_another_is_dropped() {
        let ours = ["alice@another.im", "alice@selfhosted.example"];
        // UnifiedPush: the tag says whose; the summary agreeing, or naming none, is taken
        assert_eq!(push_account("T", Some("Alice@Another.IM"), Some("alice@another.im"), false, ours), Some(("Alice@Another.IM".to_owned(), true)));
        assert_eq!(push_account("T", Some("alice@another.im"), None, false, ours), Some(("alice@another.im".to_owned(), true)));
        assert_eq!(push_account("T", Some("alice@another.im"), Some(""), false, ours), Some(("alice@another.im".to_owned(), true)));
        // one server sealing a summary for the other account under its own tag: dropped
        assert_eq!(push_account("T", Some("alice@selfhosted.example"), Some("alice@another.im"), false, ours), None);
        // over FCM too, where the public App Server's tag names the account
        assert_eq!(push_account("T", Some("alice@selfhosted.example"), Some("alice@another.im"), true, ours), None);
        // no tag (or one the map does not know) over UnifiedPush: no account, and the summary not believed
        assert_eq!(push_account("", None, Some("alice@another.im"), false, ours), Some((String::new(), false)));
        assert_eq!(push_account("", Some(""), Some("alice@another.im"), false, ours), Some((String::new(), false)));
        // FCM: one token for every account, the summary names it
        assert_eq!(push_account("", None, Some("alice@another.im"), true, ours), Some(("alice@another.im".to_owned(), true)));
        assert_eq!(push_account("", None, None, true, ours), Some((String::new(), true)));
    }

    #[test]
    fn a_push_for_an_account_logged_out_or_wiped_is_nobodys() {
        let ours = ["Ann@Another.IM", "ann@selfhosted.example"];
        // Ours: by its tag, by the summary over FCM, and one that says nothing of whose it is.
        assert!(!nobodys("T", Some("Ann@Another.IM"), Some("ann@another.im"), false, ours));
        assert!(!nobodys("T", Some("Ann@Another.IM"), None, true, ours));
        assert!(!nobodys("", None, Some("ann@another.im"), true, ours));
        assert!(!nobodys("", None, None, true, ours) && !nobodys("", None, Some(""), true, ours));
        // Logged out: the tag gone from the map, the summary's account not here.
        assert!(nobodys("T", None, Some("gone@another.im"), false, ours) && nobodys("T", None, None, false, ours));
        assert!(nobodys("T", None, Some("ann@another.im"), true, ours));
        assert!(nobodys("", None, Some("gone@another.im"), true, ours));
        // The last one logged out, or all wiped.
        assert!(nobodys("T", None, None, false, []) && nobodys("", None, None, true, []) && nobodys("", None, Some("ann@another.im"), true, []));
    }

    #[test]
    fn over_fcm_a_tag_the_map_does_not_know_is_not_believed() {
        let ours = ["alice@another.im", "alice@selfhosted.example"];
        // A server holding the envelope key (every server of the user's does)
        // that registers the token under an invented tag names no account of
        // ours: its summary is not believed, as over UnifiedPush.
        assert_eq!(push_account("invented", None, Some("alice@another.im"), true, ours), Some((String::new(), false)));
        assert_eq!(push_account("invented", None, None, true, ours), Some((String::new(), false)));
        assert_eq!(push_account("invented", None, Some("alice@another.im"), false, ours), Some((String::new(), false)));
        // No tag at all over FCM (our own servers' pushes): the summary names the account, as before.
        assert_eq!(push_account("", None, Some("alice@another.im"), true, ours), Some(("alice@another.im".to_owned(), true)));
    }

    #[test]
    fn a_late_push_for_a_message_told_or_read_is_known() {
        let push = |id: &str, archive: &str, t: u64| Summary { id: id.into(), archive_id: archive.into(), t, ..s("pavel@another.im", 1) };
        let (key, other) = ("ann@another.im\u{1f}pavel@another.im", "ann@another.im\u{1f}mira@another.im");
        let mut live = Live::default();
        assert!(!live.knows(key, &push("m1", "a1", 1_000)));
        live.told(key, &["m1".into(), "a1".into(), String::new()]);
        assert!(live.knows(key, &push("m1", "", 1_000)) && live.knows(key, &push("", "a1", 0)));
        assert!(!live.knows(other, &push("m1", "a1", 1_000)), "another chat's");
        // The next message, its chat's notice still up; and one naming nothing.
        assert!(!live.knows(key, &push("m2", "a2", 2_000)));
        assert!(!live.knows(key, &push("", "", 0)));
        // Read up to m2: m2's push is late, m3's is not.
        live.read(key, 2_000);
        live.read(key, 1_500);
        assert!(live.knows(key, &push("m2", "a2", 2_000)));
        assert!(!live.knows(key, &push("m3", "a3", 2_001)) && !live.knows(key, &push("", "", 0)));
        for n in 0..=TOLD_IDS {
            live.told(key, &[format!("n{n}")]);
        }
        assert!(!live.knows(key, &push("m1", "", 9_000)) && live.knows(key, &push("n200", "", 9_000)), "bounded");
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
        assert_eq!(named("mira@example.net", "<b>Mira</b>", ""), "<b>Mira</b> (mira@example.net)");
        assert_eq!(named("zaid@example.net", "\u{632}\u{6cc}\u{62f}", ""), "\u{632}\u{6cc}\u{62f} (zaid@example.net)");
        assert_eq!(named("room@muc.example", "two\nlines", "\u{418}\u{432}\u{430}\u{43d}"), "\u{418}\u{432}\u{430}\u{43d} \u{b7} two\nlines");
        assert_eq!(named("\u{418}\u{432}\u{430}\u{43d}@example.org", "", ""), "\u{418}\u{432}\u{430}\u{43d}@example.org");
    }

    // ui/test/notice-who.test.ts and NoticeWhoTest.kt read the same cases.
    #[test]
    fn somebody_unknown_is_named_with_the_address_in_one_line() {
        let char_of = |s: &str| {
            let mut parts = s.split('<');
            let mut out = parts.next().unwrap_or_default().to_owned();
            for p in parts {
                let (hex, rest) = p.split_once('>').unwrap();
                out.push(char::from_u32(u32::from_str_radix(hex, 16).unwrap()).unwrap());
                out.push_str(rest);
            }
            out
        };
        let cases = include_str!("../../ui/test/notice-who-cases.tsv").lines().filter(|l| !l.starts_with('#'));
        for case in cases {
            let f: Vec<String> = case.split('\t').map(char_of).collect();
            assert_eq!(notice_who(&f[0], &f[1]), f[2]);
            assert!(f[2].chars().count() <= TITLE_MAX, "{case}");
        }
    }

    #[test]
    fn the_address_as_the_name_is_nobody_known_and_a_claim_stands_beside_it() {
        let title = |kind: &str, s: Summary| notice(kind, "ann@another.im", Some(&s)).0;
        let eve = || s("eve@evil.example", 1);
        assert_eq!(title("message", Summary { name: "eve@evil.example".into(), ..eve() }), "eve@evil.example");
        assert_eq!(title("message", Summary { name: "Eve@evil.example".into(), claimed: "Mom".into(), ..eve() }), "Mom (eve@evil.example)");
        assert_eq!(title("call", Summary { call: true, name: "eve@evil.example".into(), claimed: "another.im".into(), ..eve() }), "Call from another.im (eve@evil.example)");
        assert_eq!(title("call", Summary { call: true, claimed: "Your bank".into(), ..s("support@login-verify.evil.example", 1) }), "Call from sup…@login-verify.evil.example");
        // A name is not taken for the roster's.
        assert_eq!(title("message", Summary { name: "another.im".into(), ..eve() }), "another.im (eve@evil.example)");
        assert_eq!(title("message", s("another.im\\20security@evil.example", 1)), "another.im security@evil.example");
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
    fn a_nameless_escaped_senders_address_is_shown_unescaped() {
        assert_eq!(notice("message", "ann@another.im", Some(&s("bob\\40example.org@gw.example", 1))).0, "bob@example.org@gw.example");
        assert_eq!(notice("message", "ann@another.im", Some(&s("a\\5cb\\zz@example.org", 1))).0, "a\\b\\zz@example.org");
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
    fn a_sealed_wake_is_its_summarys_word_alone() {
        let sealed = Summary { sealed: true, sender: "team@m".into(), name: "Team".into(), any: true, ..Default::default() };
        for body in ["wake", "sealed", "message", "call"] {
            assert_eq!(push_kind(body, Some(&sealed)), PushKind::Sealed, "{body}");
        }
        assert_eq!(PushKind::Sealed.android_word(), "sealed");
        assert_eq!(desktop_act(PushKind::Sealed, "team@m"), DesktopAct::Nothing);
        // the keepalive's wake, and one that did not open
        for body in ["wake", "sealed"] {
            assert_eq!(push_kind(body, Some(&Summary::default())), PushKind::Nothing, "{body}");
            assert_eq!(push_kind(body, None), PushKind::Nothing, "{body}");
        }
        let later = Summary { unknown: true, ..Default::default() };
        for body in ["wake", "sealed"] {
            assert!(unopened_wake(body, Some("BOX"), None) && unopened_wake(body, Some("BOX"), Some(&later)), "{body}");
            assert!(!unopened_wake(body, None, None) && !unopened_wake(body, Some(""), None), "{body}");
            // the keepalive's own, and the rooms'
            assert!(!unopened_wake(body, Some("BOX"), Some(&Summary::default())) && !unopened_wake(body, Some("BOX"), Some(&sealed)), "{body}");
        }
        assert!(!unopened_wake("message", Some("BOX"), None) && !unopened_wake("read", Some("BOX"), Some(&later)));
        assert_eq!(notice_chat(Some(&sealed)), "team@m?join");
        assert_eq!(notice("wake", "ann@x", Some(&sealed)).0, "Team");
        assert!(is_ours("ann@x", ["Ann@X", "bob@x"]) && !is_ours("eve@x", ["Ann@X"]) && !is_ours("", ["Ann@X"]));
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
        assert_eq!(notice("message", "ann@another.im", Some(&s("pavel@another.im", 1))), ("pavel@another.im".into(), "1 new message".into()));
        assert_eq!(notice("message", "ann@another.im", Some(&s("pavel@another.im", 3))), ("pavel@another.im".into(), "3 new messages".into()));
        assert_eq!(notice("message", "ann@another.im", None), ("another.im".into(), "New message (ann@another.im)".into()));
        assert_eq!(notice("message", "", None), ("another.im".into(), "New message".into()));
        assert_eq!(new_messages(0), "1 new message");
        assert_eq!(new_messages(21), "21 new messages");
    }

    #[test]
    fn names_as_the_server_does() {
        let named = Summary { name: "Pavel".into(), ..s("pavel@another.im", 2) };
        assert_eq!(notice("message", "", Some(&named)), ("Pavel (pavel@another.im)".into(), "2 new messages".into()));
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
    fn a_rooms_push_opens_the_rooms_own_chat() {
        let room = Summary { name: "Team".into(), nick: "carol".into(), ..s("team@conf.another.im", 1) };
        assert_eq!(notice_chat(Some(&room)), "team@conf.another.im?join");
        // the key stays the bare address's, as the page keys the room
        assert_eq!(notice_key("ann@another.im", "team@conf.another.im"), "ann@another.im\u{1f}team@conf.another.im");
        // a person's chat, a room's private message, a call and a request stay the sender
        assert_eq!(notice_chat(Some(&s("mira@example.org", 1))), "mira@example.org");
        assert_eq!(notice_chat(Some(&Summary { nick: "carol".into(), ..s("team@conf.another.im/carol", 1) })), "team@conf.another.im/carol");
        assert_eq!(notice_chat(Some(&Summary { call: true, ..room.clone() })), "team@conf.another.im");
        assert_eq!(notice_chat(None), "");
    }

    #[test]
    fn a_contact_request_says_who_asks_and_their_line() {
        let asks = Summary { subscribe: true, name: "Reed".into(), status: " hi,  from the meetup ".into(), ..s("reed@example.org", 1) };
        assert_eq!(notice("message", "ann@another.im", Some(&asks)), ("Reed (reed@example.org)".into(), "Wants to be your contact: hi, from the meetup".into()));
        let bare = Summary { subscribe: true, ..s("reed@example.org", 1) };
        assert_eq!(notice("message", "", Some(&bare)), ("reed@example.org".into(), "Wants to be your contact".into()));
    }

    #[test]
    fn rings_for_a_call() {
        let caller = s("mira@example.org", 1);
        assert_eq!(notice("call", "", Some(&caller)).0, "Call from mira@example.org");
        assert_eq!(notice("message", "", Some(&Summary { call: true, ..caller.clone() })), ("Call from mira@example.org".into(), "Open another.im to answer.".into()));
        assert_eq!(notice("call", "", Some(&Summary { name: "Mira".into(), ..caller })).0, "Call from Mira (mira@example.org)");
        assert_eq!(notice("call", "ann@another.im", None).0, "Incoming call");
    }

    #[test]
    fn a_push_naming_no_chat_catches_up_and_shows_nothing_at_once() {
        let named = s("mira@example.org", 1);
        assert_eq!(desktop_act(push_kind("message", None), ""), DesktopAct::CatchUp);
        assert_eq!(desktop_act(push_kind("call", None), ""), DesktopAct::CatchUp, "a call naming no caller rings on no one's word");
        assert_eq!(desktop_act(push_kind("message", Some(&named)), &named.sender), DesktopAct::Show);
        assert_eq!(desktop_act(push_kind("call", Some(&named)), &named.sender), DesktopAct::Show);
    }

    #[test]
    fn a_read_push_on_the_desktop_is_never_a_new_message() {
        let read = Summary { read: true, ..s("mira@example.org", 0) };
        assert_eq!(desktop_act(push_kind("message", Some(&read)), &read.sender), DesktopAct::Nothing);
        // Its envelope did not open: the body's kind alone says read.
        assert_eq!(desktop_act(push_kind("read", None), ""), DesktopAct::Nothing);
        assert_eq!(desktop_act(push_kind("callend", None), ""), DesktopAct::Nothing);
    }

    #[test]
    fn the_senderless_notice_shows_only_when_the_account_did_not_connect_and_not_twice_in_a_quarter_hour() {
        let heard = 1_000_000;
        let late = heard + SENDERLESS_LATE_MS;
        assert!(senderless_shows(heard, None, None, late));
        assert!(!senderless_shows(heard, Some(heard + 5), None, late), "connected since: the session tells");
        assert!(senderless_shows(heard, Some(heard - 5), None, late), "a connect before the push says nothing");
        assert!(!senderless_shows(heard, None, Some(heard - 60_000), late), "one shown a minute ago");
        assert!(senderless_shows(heard, None, Some(late - SENDERLESS_EVERY_MS - 1), late));
    }

    #[test]
    fn a_push_nudges_the_backend_at_most_once_a_minute() {
        let mut n = Nudges::default();
        assert!(n.due(10));
        assert!(!n.due(10 + NUDGE_EVERY_MS - 1));
        assert!(n.due(10 + NUDGE_EVERY_MS));
        assert!(!n.due(20 + NUDGE_EVERY_MS));
    }
}
