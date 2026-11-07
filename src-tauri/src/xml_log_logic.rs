//! The XML log (xml_log.rs): every account's XML console written to a file
//! the environment names, for testers who need the stanzas as proof. This
//! half reads backend frames as text, without parsing them: which account an
//! event names, and an `account <XmlConsole>` event's arguments, which are
//! the file's line as they stand. Plain `std`, so `make test-shell` compiles
//! this file alone.

/// The environment variable naming the file. Unset or empty: no XML log.
pub const ENV: &str = "ANOTHERIM_XML_LOG";

/// The environment variable capping the file's size in bytes. Unset, empty
/// or not a number: [`DEFAULT_MAX`]; 0: no cap.
pub const ENV_MAX: &str = "ANOTHERIM_XML_LOG_MAX";

/// The default cap: a long session's stanzas fit, a forgotten variable
/// does not fill the disk.
pub const DEFAULT_MAX: u64 = 512 * 1024 * 1024;

/// What the backend's console events start with (wire.tcl writes frames
/// compact, as `["event",module,name,{args}]`).
const CONSOLE_EVENT: &str = r#"["event","account","XmlConsole","#;

/// The backlog the session keeps while an account's console is still off
/// (the installation setting `xml_console_backlog`), so that turning it on
/// at the account's first event still gets the stream from its start:
/// headers, SASL, Bind. Elements, at most 2 MiB of their text.
pub const BACKLOG: u32 = 2000;

/// The installation setting [`BACKLOG`] is written to.
pub const BACKLOG_KEY: &str = "xml_console_backlog";

/// What the backlog setting goes back to at a clean quit, from what it was
/// before the run set it. [`BACKLOG`] itself is what a crashed logged run
/// left behind (nothing else in the app sets the key), so it goes back to
/// unset.
pub fn backlog_before(before: &str) -> &str {
    if before.trim() == BACKLOG.to_string() { "" } else { before }
}

/// The file the XML log goes to, from the environment variable's value.
pub fn path_from(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|v| !v.is_empty())
}

/// The cap from the environment variable's value.
pub fn max_from(value: Option<&str>) -> u64 {
    value.and_then(|v| v.trim().parse().ok()).unwrap_or(DEFAULT_MAX)
}

/// What to do with a line of `len` bytes (newline included) when `written`
/// bytes are in the file already.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Room {
    /// Write it.
    Write,
    /// It does not fit: write the truncation line instead, once.
    Truncate,
    /// The file was truncated already: drop it.
    Full,
}

/// Whether a line fits under `max` (0: no cap), the file `truncated` or not.
pub fn room(written: u64, len: usize, max: u64, truncated: bool) -> Room {
    if truncated {
        Room::Full
    } else if max == 0 || written.saturating_add(len as u64) <= max {
        Room::Write
    } else {
        Room::Truncate
    }
}

/// The file's first line: what wrote it, so a reader can tell a test build
/// from a release, and when. Not an element: it has no `xml`.
pub fn header_line(version: &str, started_ms: u128, max: u64) -> String {
    let version: String = version.chars().filter(|c| *c != '"' && *c != '\\').collect();
    format!(r#"{{"xml_log":1,"app":"another.im","version":"{version}","started":{started_ms},"max":{max}}}"#)
}

/// The line written in place of the first that does not fit; nothing follows it.
pub fn truncated_line(at_ms: u128, max: u64) -> String {
    format!(r#"{{"xml_log":"truncated","at":{at_ms},"max":{max}}}"#)
}

/// An `account <XmlConsole>` event's argument object, `{acc,dir,ts,bytes,xml}`,
/// as the backend wrote it: one line of the XML log. None for any other frame.
pub fn console_line(frame: &str) -> Option<&str> {
    let args = frame.strip_prefix(CONSOLE_EVENT)?.strip_suffix(']')?;
    (args.starts_with('{') && args.ends_with('}')).then_some(args)
}

/// The account an event is about: its `acc` argument, a bare JID, which has
/// no quote or backslash to unescape. None for replies, for events without
/// one and for the console's own events (their account's console is on).
pub fn event_account(frame: &str) -> Option<&str> {
    if !frame.starts_with(r#"["event","#) || frame.starts_with(CONSOLE_EVENT) {
        return None;
    }
    let start = frame.find(r#""acc":""#)? + r#""acc":""#.len();
    let len = frame[start..].find('"')?;
    let acc = &frame[start..start + len];
    (!acc.is_empty() && acc.contains('@') && !acc.contains('\\')).then_some(acc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_needs_a_value() {
        assert_eq!(path_from(None), None);
        assert_eq!(path_from(Some("")), None);
        assert_eq!(path_from(Some("  ")), None);
        assert_eq!(path_from(Some(" /tmp/run/client.log ")), Some("/tmp/run/client.log"));
    }

    #[test]
    fn backlog_goes_back_to_what_it_was() {
        assert_eq!(backlog_before(""), "");
        assert_eq!(backlog_before("0"), "0");
        assert_eq!(backlog_before("500"), "500");
        assert_eq!(backlog_before("2000"), "");
        assert_eq!(backlog_before(" 2000 "), "");
    }

    #[test]
    fn max_defaults_and_parses() {
        assert_eq!(max_from(None), DEFAULT_MAX);
        assert_eq!(max_from(Some("")), DEFAULT_MAX);
        assert_eq!(max_from(Some("lots")), DEFAULT_MAX);
        assert_eq!(max_from(Some(" 1048576 ")), 1_048_576);
        assert_eq!(max_from(Some("0")), 0);
    }

    #[test]
    fn room_under_at_and_over_the_cap() {
        assert_eq!(room(0, 10, 100, false), Room::Write);
        assert_eq!(room(90, 10, 100, false), Room::Write);
        assert_eq!(room(91, 10, 100, false), Room::Truncate);
        assert_eq!(room(u64::MAX, 10, 100, false), Room::Truncate);
        assert_eq!(room(10, 10, 100, true), Room::Full);
        assert_eq!(room(u64::MAX - 1, 10, 0, false), Room::Write);
    }

    #[test]
    fn header_and_truncation_lines() {
        assert_eq!(
            header_line("0.8.0-rc2", 1_793_823_017_117, 512),
            r#"{"xml_log":1,"app":"another.im","version":"0.8.0-rc2","started":1793823017117,"max":512}"#
        );
        assert_eq!(header_line("x\"y\\", 1, 0), r#"{"xml_log":1,"app":"another.im","version":"xy","started":1,"max":0}"#);
        assert_eq!(truncated_line(5, 9), r#"{"xml_log":"truncated","at":5,"max":9}"#);
    }

    #[test]
    fn console_event_is_its_arguments() {
        let f = r#"["event","account","XmlConsole",{"acc":"a@b.c","dir":"out","ts":1,"bytes":9,"xml":"<r xmlns='urn:xmpp:message-correct:0'/>"}]"#;
        assert_eq!(
            console_line(f),
            Some(r#"{"acc":"a@b.c","dir":"out","ts":1,"bytes":9,"xml":"<r xmlns='urn:xmpp:message-correct:0'/>"}"#)
        );
    }

    #[test]
    fn other_frames_are_no_line() {
        assert_eq!(console_line(r#"["event","account","Added",{"acc":"a@b.c"}]"#), None);
        assert_eq!(console_line(r#"["result","t1",{"enabled":1}]"#), None);
        assert_eq!(console_line(r#"["event","account","XmlConsole",[1]]"#), None);
        assert_eq!(console_line(r#"["event","account","XmlConsole",{"acc":"a@b.c"}"#), None);
    }

    #[test]
    fn account_of_an_event() {
        assert_eq!(event_account(r#"["event","conn","State",{"acc":"alice@prosody.asxp.io","state":"connecting"}]"#), Some("alice@prosody.asxp.io"));
        assert_eq!(event_account(r#"["event","message","New",{"id":"x","acc":"bob@e.org"}]"#), Some("bob@e.org"));
    }

    #[test]
    fn no_account_where_none_or_not_an_event() {
        assert_eq!(event_account(r#"["event","storage","Unlocked",{}]"#), None);
        assert_eq!(event_account(r#"["result","t1",{"acc":"a@b.c"}]"#), None);
        assert_eq!(event_account(r#"["event","account","XmlConsole",{"acc":"a@b.c","dir":"in"}]"#), None);
        assert_eq!(event_account(r#"["event","x","Y",{"acc":""}]"#), None);
        assert_eq!(event_account(r#"["event","x","Y",{"acc":"nobody"}]"#), None);
        assert_eq!(event_account(r#"["event","x","Y",{"acc":"a\"@b"}]"#), None);
    }
}
