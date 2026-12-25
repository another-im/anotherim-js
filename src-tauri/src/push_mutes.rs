//! The chats muted on each account (NOTIFY.md §2), as the page last told the
//! desktop shell (`push_mutes`, ui/src/state/shell-mutes.ts), so a push for
//! one of them stays quiet while no page is up to ask: plain `std`, tested
//! alone under `make test-shell` like `outbox.rs`. The Android shell's twin
//! is PushMutes.kt, and the rule is the same:
//!
//!  - a chat muted outright (`notify` none): the push shows nothing;
//!  - a chat muted with mentions getting through (a room's default): a push
//!    the server flagged as a mention of this user (the summary's
//!    `mention: true`) is shown as any message is, with sound; one without
//!    the flag shows nothing, as the server's own filter (mod_apush,
//!    apushMentionsOnly) and the live session (notify.tcl ShouldNotify)
//!    treat it: a silent "1 new message" from a room the user sees as
//!    muted reads as a notification from a muted chat;
//!  - a quiet chat (`quiet`, every message without sound): a mention rings,
//!    any other push is shown silent;
//!  - a mention in a chat muted outright is dropped too: a mention does not
//!    get past a mute that let none through;
//!  - a call, a push with no sender, a chat not in the list, or a mute whose
//!    time has passed: as before.
//!
//! A push names its chat by the sealed summary's `last-message-sender`: the
//! contact's bare JID, or the room's for a groupchat message
//! (mod_another_fpush strips the nick). Our own mute state is what counts
//! here; the bookmark's XEP-0492 setting is libtacky's to apply once the
//! messages are fetched.
//!
//! The lists are kept in memory and in `push-mutes.tsv` in the app's data
//! directory, so a push that starts the app (`--unifiedpush`) before the
//! page has loaded is filtered too. One line per muted chat,
//! `acc<TAB>jid<TAB>until<TAB>0|1<TAB>0|1` (mentions, then quiet; a line of
//! an older build without the quiet column reads as not quiet; a JID holds
//! no control characters, RFC 7622 by way of PRECIS), each account's lines
//! replaced whole when the page sends its list.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// What becomes of a push.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Show,
    /// Shown without sound (and at low urgency).
    Silent,
    Drop,
}

/// One muted chat: `until` empty or `never` (no end) or an RFC 3339 stamp;
/// `mentions` whether a mention still gets through; `quiet` a chat on every
/// message without sound (shell-mutes.ts `quiet`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rule {
    pub until: String,
    pub mentions: bool,
    pub quiet: bool,
}

/// acc -> lower-cased bare JID -> its rule.
pub type Lists = HashMap<String, HashMap<String, Rule>>;

/// Whether a mute that runs `until` still holds at `now` (ms since the
/// epoch). An unreadable stamp holds, as the page reads it (`Date.parse`
/// giving NaN is "not expired").
pub fn holds(until: &str, now: i64) -> bool {
    if until.is_empty() || until == "never" {
        return true;
    }
    match rfc3339_ms(until) {
        Some(at) => at > now,
        None => true,
    }
}

/// What becomes of a push for `jid` (the summary's sender, maybe empty) on
/// an account whose rules are `rules`; `call` a call's, `mention` one the
/// summary flags as a mention of this user.
pub fn decide(rules: Option<&HashMap<String, Rule>>, jid: &str, call: bool, mention: bool, now: i64) -> Decision {
    if call || jid.is_empty() {
        return Decision::Show;
    }
    // A push's sender is a bare JID; a MUC PM's notice key (room/nick) is
    // its own chat, never the room's.
    let Some(rule) = rules.and_then(|r| r.get(&jid.to_lowercase())) else { return Decision::Show };
    if !holds(&rule.until, now) {
        return Decision::Show;
    }
    if rule.quiet {
        return if mention { Decision::Show } else { Decision::Silent };
    }
    match (rule.mentions, mention) {
        (true, true) => Decision::Show,
        (true, false) | (false, _) => Decision::Drop,
    }
}

/// Whether a notice keyed `acc\u{1f}jid` (notify.rs) is for a chat of `acc`
/// muted outright, and should go: not one on mentions only, whose notice
/// may be a mention's, nor a quiet one.
pub fn silenced(rules: &HashMap<String, Rule>, acc: &str, key: &str, now: i64) -> bool {
    let Some((owner, jid)) = key.split_once('\u{1f}') else { return false };
    if jid.is_empty() || owner.to_lowercase() != acc.to_lowercase() {
        return false;
    }
    let Some(rule) = rules.get(&jid.to_lowercase()) else { return false };
    holds(&rule.until, now) && !rule.mentions && !rule.quiet
}

/// The file's text for `lists`, sorted so the same lists write the same bytes.
pub fn to_text(lists: &Lists) -> String {
    let mut lines: Vec<String> = Vec::new();
    for (acc, rules) in lists {
        for (jid, rule) in rules {
            if [acc.as_str(), jid.as_str(), rule.until.as_str()].iter().any(|f| f.chars().any(char::is_control)) {
                continue;
            }
            lines.push(format!("{acc}\t{jid}\t{}\t{}\t{}", rule.until, if rule.mentions { 1 } else { 0 }, if rule.quiet { 1 } else { 0 }));
        }
    }
    lines.sort();
    let mut out = String::from("# another.im muted chats, for pushes (push_mutes.rs)\n");
    for l in lines {
        out.push_str(&l);
        out.push('\n');
    }
    out
}

/// The lists in a file's text; a line that does not read is skipped.
pub fn from_text(text: &str) -> Lists {
    let mut lists = Lists::new();
    for line in text.lines() {
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        let f: Vec<&str> = line.split('\t').collect();
        if !(4..=5).contains(&f.len()) || f[0].is_empty() || f[1].is_empty() {
            continue;
        }
        let rule = Rule { until: f[2].to_owned(), mentions: f[3] == "1", quiet: f.get(4) == Some(&"1") };
        lists.entry(f[0].to_lowercase()).or_default().insert(f[1].to_lowercase(), rule);
    }
    lists
}

/// The shell's copy: the lists, and where they are kept.
pub struct PushMutes {
    path: PathBuf,
    lists: Mutex<Lists>,
}

impl PushMutes {
    /// The lists kept at `path`; none when it is missing or unreadable.
    pub fn load(path: PathBuf) -> Self {
        let lists = std::fs::read_to_string(&path).map(|t| from_text(&t)).unwrap_or_default();
        Self { path, lists: Mutex::new(lists) }
    }

    /// `acc`'s list as the page sent it (`(jid, rule)` pairs), replacing the
    /// one before, and written out. An empty `acc` is ignored.
    pub fn set(&self, acc: &str, rows: impl IntoIterator<Item = (String, Rule)>) -> Result<(), String> {
        if acc.is_empty() {
            return Ok(());
        }
        let rules: HashMap<String, Rule> =
            rows.into_iter().filter(|(jid, _)| !jid.trim().is_empty()).map(|(jid, r)| (jid.trim().to_lowercase(), r)).collect();
        // Held over the write: two accounts' lists come at once at a start,
        // and the older text must not be the one left in the file.
        let mut lists = self.lists.lock().map_err(|_| "push mutes lock poisoned")?;
        // By the account lower-cased: a push names it as the server
        // keeps it (mod_apush, nodeprep), the page as it was typed.
        let acc = acc.to_lowercase();
        if rules.is_empty() {
            lists.remove(&acc);
        } else {
            lists.insert(acc, rules);
        }
        let text = to_text(&lists);
        write(&self.path, text.as_bytes()).map_err(|e| format!("{}: {e}", self.path.display()))
    }

    /// Every account's lists gone (Start over).
    pub fn clear(&self) -> Result<(), String> {
        let mut lists = self.lists.lock().map_err(|_| "push mutes lock poisoned")?;
        lists.clear();
        write(&self.path, to_text(&lists).as_bytes()).map_err(|e| format!("{}: {e}", self.path.display()))
    }

    pub fn decide(&self, acc: &str, jid: &str, call: bool, mention: bool, now: i64) -> Decision {
        match self.lists.lock() {
            Ok(lists) => decide(lists.get(&acc.to_lowercase()), jid, call, mention, now),
            Err(_) => Decision::Show,
        }
    }

    /// Of `keys` (notify.rs's `acc\u{1f}jid`), those of `acc`'s chats muted
    /// outright.
    pub fn silenced_keys<'a>(&self, acc: &str, keys: impl IntoIterator<Item = &'a String>, now: i64) -> Vec<String> {
        let Ok(lists) = self.lists.lock() else { return Vec::new() };
        let Some(rules) = lists.get(&acc.to_lowercase()) else { return Vec::new() };
        keys.into_iter().filter(|k| silenced(rules, acc, k, now)).cloned().collect()
    }
}

/// Milliseconds since the epoch, now.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(unix)]
fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Written beside and renamed over, so a push read never sees half a file.
    let tmp = path.with_extension("tsv.new");
    // A leftover from a crash would keep its own mode through a truncating
    // open, and the rename hand it on (config_file.rs does the same).
    let _ = std::fs::remove_file(&tmp);
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
    f.write_all(bytes)?;
    drop(f);
    std::fs::rename(&tmp, path)
}

#[cfg(not(unix))]
fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tsv.new");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

/// An RFC 3339 date-time (`2026-09-21T00:00:00Z`, `...+02:00`, with or
/// without a fraction) as ms since the epoch; anything else is `None`.
fn rfc3339_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 {
        return None;
    }
    let num = |from: usize, len: usize| -> Option<i64> {
        let part = b.get(from..from + len)?;
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    let (y, mo, d) = (num(0, 4)?, num(5, 2)?, num(8, 2)?);
    if b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (h, mi, sec) = (num(11, 2)?, num(14, 2)?, num(17, 2)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    let mut at = 19;
    let mut ms = 0i64;
    if b.get(at) == Some(&b'.') {
        at += 1;
        let start = at;
        while b.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        if at == start {
            return None;
        }
        let frac = &s[start..at.min(start + 3)];
        ms = format!("{frac:0<3}").parse().ok()?;
    }
    let offset_min = match b.get(at)? {
        b'Z' | b'z' if at + 1 == b.len() => 0,
        sign @ (b'+' | b'-') if at + 6 == b.len() && b[at + 3] == b':' => {
            let (oh, om) = (num(at + 1, 2)?, num(at + 4, 2)?);
            if oh > 23 || om > 59 {
                return None;
            }
            let m = oh * 60 + om;
            if *sign == b'-' { -m } else { m }
        }
        _ => return None,
    };
    let days = days_from_civil(y, mo, d);
    let secs = days * 86_400 + h * 3600 + mi * 60 + sec - offset_min * 60;
    Some(secs * 1000 + ms)
}

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_accounts_lists_set_at_once_are_both_kept() {
        let dir = std::env::temp_dir().join(format!("push-mutes-two-{}", std::process::id()));
        let m = std::sync::Arc::new(PushMutes::load(dir.join("push-mutes.tsv")));
        for round in 0..100 {
            let set = |acc: &'static str| {
                let m = m.clone();
                std::thread::spawn(move || m.set(acc, [(format!("c{round}@x"), Rule { until: String::new(), mentions: false, quiet: false })]))
            };
            let (a, b) = (set("ann@x"), set("bob@x"));
            a.join().unwrap().unwrap();
            b.join().unwrap().unwrap();
            let kept = from_text(&std::fs::read_to_string(dir.join("push-mutes.tsv")).unwrap());
            for acc in ["ann@x", "bob@x"] {
                assert!(kept[acc].contains_key(&format!("c{round}@x")), "{acc} in round {round}");
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_row_with_a_control_character_is_not_written_and_an_empty_account_is_ignored() {
        let mut lists = Lists::new();
        let mut rules = HashMap::new();
        rules.insert("bad\njid@x".to_owned(), Rule { until: String::new(), mentions: false, quiet: false });
        rules.insert("good@x".to_owned(), Rule { until: String::new(), mentions: true, quiet: false });
        lists.insert("ann@x".to_owned(), rules);
        let text = to_text(&lists);
        assert!(text.ends_with("\nann@x\tgood@x\t\t1\t0\n") && !text.contains("bad"), "{text}");
        let dir = std::env::temp_dir().join(format!("anotherim-mutes-empty-{}", std::process::id()));
        let m = PushMutes::load(dir.join("push-mutes.tsv"));
        m.set("", vec![("x@y".to_owned(), Rule { until: String::new(), mentions: false, quiet: false })]).unwrap();
        assert!(!dir.join("push-mutes.tsv").exists(), "nothing written for no account");
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_the_users_alone_even_over_a_leftover() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("anotherim-mutes-leftover-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("push-mutes.tsv");
        let tmp = path.with_extension("tsv.new");
        std::fs::write(&tmp, b"leftover").unwrap();
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o644)).unwrap();
        let m = PushMutes::load(path.clone());
        m.set("ann@x", vec![("x@y".to_owned(), Rule { until: String::new(), mentions: false, quiet: false })]).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(!tmp.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_date_with_letters_bad_separators_or_a_bad_offset_is_none() {
        for junk in ["2026-0x-21T14:13:20Z", "2026/09/21T14:13:20Z", "2026-09-21T14:13:20+25:00", "2026-09-21T14:13:20+02-00", "2026-09-21T14:13:20#"] {
            assert_eq!(rfc3339_ms(junk), None, "{junk}");
        }
    }

    const NOW: i64 = 1_790_000_000_000; // 2026-09-21
    const ACC: &str = "ann@another.im";

    fn r(until: &str, mentions: bool) -> Rule {
        Rule { until: until.into(), mentions, quiet: false }
    }

    /// A quiet chat as shell-mutes.ts sends it: `mentions` true, `quiet` true.
    fn q() -> Rule {
        Rule { until: "never".into(), mentions: true, quiet: true }
    }

    fn rules() -> HashMap<String, Rule> {
        [
            ("lobby@rooms.example.org", r("never", false)),
            ("team@rooms.example.org", r("", true)),
            ("alice@example.org", r("2030-01-01T00:00:00Z", false)),
            ("old@example.org", r("2020-01-01T00:00:00Z", false)),
            ("lobby@rooms.example.org/mira", r("never", true)),
            ("quiet@example.org", q()),
        ]
        .into_iter()
        .map(|(j, r)| (j.to_owned(), r))
        .collect()
    }

    #[test]
    fn a_room_muted_outright_shows_nothing() {
        let rules = rules();
        // the summary's sender for a groupchat message is the room's bare JID
        assert_eq!(decide(Some(&rules), "lobby@rooms.example.org", false, false, NOW), Decision::Drop);
        // in whatever case the server spelt it
        assert_eq!(decide(Some(&rules), "Lobby@Rooms.Example.org", false, false, NOW), Decision::Drop);
    }

    #[test]
    fn a_room_muted_but_for_mentions_shows_only_a_mention() {
        let rules = rules();
        // no `mention` in the summary: nothing, as the server's
        // apushMentionsOnly and the live session drop it (PushMutes.kt)
        assert_eq!(decide(Some(&rules), "team@rooms.example.org", false, false, NOW), Decision::Drop);
        // flagged a mention: shown with sound, as a 1:1 message is
        assert_eq!(decide(Some(&rules), "team@rooms.example.org", false, true, NOW), Decision::Show);
        // a muted MUC PM on mentions only reads the flag the same way
        assert_eq!(decide(Some(&rules), "lobby@rooms.example.org/mira", false, true, NOW), Decision::Show);
    }

    #[test]
    fn a_quiet_chat_is_silent_but_for_a_mention() {
        let rules = rules();
        assert_eq!(decide(Some(&rules), "quiet@example.org", false, false, NOW), Decision::Silent);
        assert_eq!(decide(Some(&rules), "Quiet@Example.org", false, true, NOW), Decision::Show);
        // its notice is never withdrawn as a mute's
        assert!(!silenced(&rules, ACC, &format!("{ACC}\u{1f}quiet@example.org"), NOW));
    }

    #[test]
    fn a_mention_does_not_get_past_a_mute_outright() {
        let rules = rules();
        assert_eq!(decide(Some(&rules), "lobby@rooms.example.org", false, true, NOW), Decision::Drop);
        assert_eq!(decide(Some(&rules), "alice@example.org", false, true, NOW), Decision::Drop);
        // once that mute has ended, as any push
        assert_eq!(decide(Some(&rules), "old@example.org", false, true, NOW), Decision::Show);
    }

    #[test]
    fn a_room_not_muted_rings_with_or_without_the_flag() {
        let rules = rules();
        // every message: not in the list at all
        assert_eq!(decide(Some(&rules), "open@rooms.example.org", false, false, NOW), Decision::Show);
        assert_eq!(decide(Some(&rules), "open@rooms.example.org", false, true, NOW), Decision::Show);
        assert_eq!(decide(None, "team@rooms.example.org", false, true, NOW), Decision::Show);
    }

    #[test]
    fn a_muted_contact_until_later_and_an_expired_mute() {
        let rules = rules();
        assert_eq!(decide(Some(&rules), "alice@example.org", false, false, NOW), Decision::Drop);
        assert_eq!(decide(Some(&rules), "old@example.org", false, false, NOW), Decision::Show);
        assert!(holds("never", NOW));
        assert!(holds("", NOW));
        assert!(holds("2026-09-21T00:00:00+02:00", NOW - 86_400_000));
        assert!(!holds("2026-09-21T00:00:00+02:00", NOW));
        // a stamp that does not read holds, as the page reads it
        assert!(holds("soon", NOW));
    }

    #[test]
    fn reads_rfc3339_as_the_page_does() {
        assert_eq!(rfc3339_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(rfc3339_ms("2026-09-21T14:13:20Z"), Some(NOW));
        assert_eq!(rfc3339_ms("2026-09-21T16:13:20+02:00"), Some(NOW));
        assert_eq!(rfc3339_ms("2026-09-21T13:13:20.250-01:00"), Some(NOW + 250));
        assert_eq!(rfc3339_ms("2000-02-29T00:00:00Z"), Some(951_782_400_000));
        for junk in ["2026-09-21", "2026-09-21T14:13:20", "2026-13-01T00:00:00Z", "2026-09-21T14:13:20Zx", "2026-09-21T14:13:20.Z"] {
            assert_eq!(rfc3339_ms(junk), None, "{junk}");
        }
    }

    #[test]
    fn unmuted_chats_calls_and_senderless_pushes_are_unchanged() {
        let rules = rules();
        assert_eq!(decide(Some(&rules), "bob@example.org", false, false, NOW), Decision::Show);
        // a call from a muted contact still rings
        assert_eq!(decide(Some(&rules), "alice@example.org", true, false, NOW), Decision::Show);
        // no sender: nothing to match
        assert_eq!(decide(Some(&rules), "", false, false, NOW), Decision::Show);
        // no list yet (the page has not run since the install)
        assert_eq!(decide(None, "lobby@rooms.example.org", false, false, NOW), Decision::Show);
    }

    #[test]
    fn a_muc_pm_is_its_own_chat() {
        let rules = rules();
        assert_eq!(decide(Some(&rules), "lobby@rooms.example.org/mira", false, false, NOW), Decision::Drop);
        assert_eq!(decide(Some(&rules), "team@rooms.example.org/mira", false, false, NOW), Decision::Show);
    }

    #[test]
    fn the_notices_of_chats_muted_outright_are_withdrawn() {
        let rules = rules();
        assert!(silenced(&rules, ACC, &format!("{ACC}\u{1f}lobby@rooms.example.org"), NOW));
        // mentions only: its notice may be a mention's, so it stays
        assert!(!silenced(&rules, ACC, &format!("{ACC}\u{1f}team@rooms.example.org"), NOW));
        // another account's chat of the same address
        assert!(!silenced(&rules, "pavel@another.im", &format!("{ACC}\u{1f}lobby@rooms.example.org"), NOW));
        // the account's senderless push notice, an unmuted chat, a key without an account
        assert!(!silenced(&rules, ACC, &format!("{ACC}\u{1f}"), NOW));
        assert!(!silenced(&rules, ACC, &format!("{ACC}\u{1f}bob@example.org"), NOW));
        assert!(!silenced(&rules, ACC, "lobby@rooms.example.org", NOW));
    }

    #[test]
    fn the_text_round_trips_and_skips_what_does_not_read() {
        let mut lists = Lists::new();
        lists.insert(ACC.into(), rules());
        lists.insert("pavel@another.im".into(), [("x@example.org".to_owned(), r("never", true))].into_iter().collect());
        let text = to_text(&lists);
        assert_eq!(from_text(&text), lists);
        assert_eq!(to_text(&from_text(&text)), text, "the same lists write the same bytes");
        let read = from_text("# a comment\n\nbroken line\nann@another.im\tAlice@Example.org\tnever\t0\n\tnobody@example.org\tnever\t1\nann@another.im\tq@x\tnever\t1\t1\nann@another.im\tlong@x\tnever\t1\t1\t1\n");
        assert_eq!(read.len(), 1);
        // an older build's line, without the quiet column
        assert_eq!(read[ACC]["alice@example.org"], r("never", false));
        assert_eq!(read[ACC]["q@x"], q());
        assert!(!read[ACC].contains_key("long@x"));
    }

    #[test]
    fn kept_across_a_restart_and_replaced_whole_per_account() {
        let dir = std::env::temp_dir().join(format!("push-mutes-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("push-mutes.tsv");
        // nothing kept yet: every push as before
        let first = PushMutes::load(path.clone());
        assert_eq!(first.decide(ACC, "lobby@rooms.example.org", false, false, NOW), Decision::Show);
        first.set(ACC, vec![("Lobby@rooms.example.org".to_owned(), r("never", false)), ("team@rooms.example.org".to_owned(), r("never", true))]).unwrap();
        first.set("pavel@another.im", vec![("lobby@rooms.example.org".to_owned(), r("never", true))]).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // a process started for a push, before any page: read from the file
        let next = PushMutes::load(path.clone());
        assert_eq!(next.decide(ACC, "lobby@rooms.example.org", false, false, NOW), Decision::Drop);
        assert_eq!(next.decide(ACC, "team@rooms.example.org", false, false, NOW), Decision::Drop);
        assert_eq!(next.decide(ACC, "team@rooms.example.org", false, true, NOW), Decision::Show);
        assert_eq!(next.decide(ACC, "lobby@rooms.example.org", false, true, NOW), Decision::Drop);
        assert_eq!(next.decide("pavel@another.im", "lobby@rooms.example.org", false, false, NOW), Decision::Drop);
        assert_eq!(next.decide("pavel@another.im", "lobby@rooms.example.org", false, true, NOW), Decision::Show);
        let keys: Vec<String> = [
            format!("{ACC}\u{1f}lobby@rooms.example.org"),
            format!("{ACC}\u{1f}team@rooms.example.org"),
            format!("{ACC}\u{1f}"),
            format!("pavel@another.im\u{1f}lobby@rooms.example.org"),
        ]
        .into();
        assert_eq!(next.silenced_keys(ACC, &keys, NOW), vec![format!("{ACC}\u{1f}lobby@rooms.example.org")]);
        // the room unmuted: the list sent again without it replaces the old
        next.set(ACC, vec![("team@rooms.example.org".to_owned(), r("never", true))]).unwrap();
        assert_eq!(next.decide(ACC, "lobby@rooms.example.org", false, false, NOW), Decision::Show);
        // nothing muted any more on that account
        next.set(ACC, Vec::new()).unwrap();
        let last = PushMutes::load(path.clone());
        assert_eq!(last.decide(ACC, "team@rooms.example.org", false, false, NOW), Decision::Show);
        assert_eq!(last.decide("pavel@another.im", "lobby@rooms.example.org", false, true, NOW), Decision::Show);
        assert!(!dir.join("push-mutes.tsv.new").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_upper_case_account_is_the_one_a_push_names_lower_cased() {
        let dir = std::env::temp_dir().join(format!("push-mutes-upper-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("push-mutes.tsv");
        // the page sends the account as typed; mod_apush names it nodeprepped
        let page = PushMutes::load(path.clone());
        page.set("Ann@Another.IM", vec![("lobby@rooms.example.org".to_owned(), r("never", false))]).unwrap();
        let push = PushMutes::load(path.clone());
        assert_eq!(push.decide("ann@another.im", "Lobby@Rooms.example.org", false, false, NOW), Decision::Drop);
        assert_eq!(push.decide("Ann@Another.IM", "lobby@rooms.example.org", false, false, NOW), Decision::Drop);
        let keys: Vec<String> = ["ann@another.im\u{1f}lobby@rooms.example.org".to_owned()].into();
        assert_eq!(push.silenced_keys("Ann@Another.IM", &keys, NOW), keys);
        assert!(silenced(&rules(), "Ann@Another.IM", &format!("{ACC}\u{1f}lobby@rooms.example.org"), NOW));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
