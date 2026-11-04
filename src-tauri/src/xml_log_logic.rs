//! The XML log (xml_log.rs): every account's XML console written to a file
//! the environment names, for testers who need the stanzas as proof. This
//! half reads backend frames as text, without parsing them: which account an
//! event names, and an `account <XmlConsole>` event's arguments, which are
//! the file's line as they stand. Plain `std`, so `make test-shell` compiles
//! this file alone.

/// The environment variable naming the file. Unset or empty: no XML log.
pub const ENV: &str = "ANOTHERIM_XML_LOG";

/// What the backend's console events start with (wire.tcl writes frames
/// compact, as `["event",module,name,{args}]`).
const CONSOLE_EVENT: &str = r#"["event","account","XmlConsole","#;

/// The backlog the session keeps while an account's console is still off
/// (the installation setting `xml_console_backlog`), so that turning it on
/// at the account's first event still gets the stream from its start:
/// headers, SASL, Bind. Elements, at most 2 MiB of their text.
pub const BACKLOG: u32 = 2000;

/// The file the XML log goes to, from the environment variable's value.
pub fn path_from(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|v| !v.is_empty())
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
