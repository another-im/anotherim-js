//! Which backend frames are about a call's life, for the Android shell.
//!
//! The Android app's native call surface (docs/android-calls.md) hears about
//! calls from the backend's own events, not from the page: in the background
//! the WebView is paused and runs no script, so a `calls <Incoming>` the
//! page would relay never arrives in time to ring. `native_calls.rs` reads
//! every frame on its way to the page and hands the ones this module picks
//! out to Kotlin, name and argument object, as text; Kotlin parses the
//! object itself (org.json) so no JSON library is needed here.
//!
//! Plain `std`, tested under `make test-shell` without a webview.

/// The events Kotlin wants: a call ringing here, ours going out, connected,
/// and over either way. `Ringing` (the peer's device alerting) and the media
/// events are the page's alone.
pub const WANTED: [&str; 5] = ["Incoming", "Outgoing", "Active", "Ended", "Failed"];

/// `["event","calls","<Name>",{...}]` as (name, the argument object's JSON),
/// None for every other frame. Whitespace between the parts is allowed; the
/// backend writes none. A name is a plain identifier, so one with an escape
/// in it is not a name.
pub fn call_event(frame: &str) -> Option<(&str, &str)> {
    module_event(frame, "calls")
}

/// `["event","<module>","<Name>",{...}]` as (name, the argument object's
/// JSON) for that module, None for every other frame.
fn module_event<'a>(frame: &'a str, module: &str) -> Option<(&'a str, &'a str)> {
    let rest = frame.trim_start().strip_prefix('[')?.trim_start();
    let rest = rest.strip_prefix("\"event\"")?.trim_start().strip_prefix(',')?.trim_start();
    let rest = rest.strip_prefix('"')?.strip_prefix(module)?.strip_prefix('"')?.trim_start().strip_prefix(',')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let end = rest.find('"')?;
    let name = &rest[..end];
    if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return None;
    }
    let rest = rest[end + 1..].trim_start().strip_prefix(',')?.trim_start();
    let object = rest.trim_end().strip_suffix(']')?.trim_end();
    if !object.starts_with('{') || !object.ends_with('}') {
        return None;
    }
    Some((name, object))
}

/// The frames `call_event` reads that Kotlin is told about.
pub fn wanted_call_event(frame: &str) -> Option<(&str, &str)> {
    call_event(frame).filter(|(name, _)| WANTED.contains(name))
}

/// The name Kotlin hears a `notify <Sealed>` by (`NativeCalls.onCallEvent`).
pub const SEALED: &str = "notify.Sealed";

/// libtacky's `notify <Sealed>`, the argument object's JSON: a message the
/// call tier kept sealed while the messages were locked with the phone,
/// who and never what. The page tells it when it runs; in the background
/// it is paused, and the call tier's session is up, so the server pushes
/// nothing either: the shell tells it (`SealedNotices.kt`).
pub fn sealed_event(frame: &str) -> Option<&str> {
    module_event(frame, "notify").filter(|(name, _)| *name == "Sealed").map(|(_, object)| object)
}

/// The name Kotlin hears a `notify <MissedCall>` by.
pub const MISSED: &str = "notify.MissedCall";

/// libtacky's `notify <MissedCall>`, the argument object's JSON: a call
/// nobody answered, told while the messages are locked too since 1.5.0, of
/// the archive as well as one that rang here (`MissedCalls.kt`).
pub fn missed_event(frame: &str) -> Option<&str> {
    module_event(frame, "notify").filter(|(name, _)| *name == "MissedCall").map(|(_, object)| object)
}

/// The name Kotlin hears a full session's `notify <Notify>` by.
pub const NOTIFY: &str = "notify.Notify";

/// libtacky's `notify <Notify>`, the argument object's JSON: a message of
/// the app's own full session (the messages open) that alerts, words and
/// all. The page tells it while it runs; out of sight its WebView is
/// paused or frozen, or reloaded before it hears it, and the session acked
/// the message at stream level, so the server pushes nothing either: the
/// shell tells it (`LiveNotices.kt`), as the headless run does.
pub fn notify_event(frame: &str) -> Option<&str> {
    module_event(frame, "notify").filter(|(name, _)| *name == "Notify").map(|(_, object)| object)
}

/// The name Kotlin hears a `notify <SealedRead>` by.
pub const SEALED_READ: &str = "notify.SealedRead";

/// The name Kotlin hears a `message <OwnRead>` by.
pub const OWN_READ: &str = "message.OwnRead";

/// A chat read or written on another device, for the shell to withdraw its
/// notice while the page is paused (else a chat answered on the desktop
/// piles up hundreds of notices): libtacky's call
/// tier says `notify <SealedRead>` (a sent carbon, a `<displayed/>`
/// marker's, a XEP-0490 read position, with the messages locked), a full
/// client `message <OwnRead>` (the read watermark moved, here or on another
/// device). As (the name Kotlin hears, the argument object's JSON).
pub fn read_event(frame: &str) -> Option<(&'static str, &str)> {
    if let Some((name, object)) = module_event(frame, "notify") {
        return (name == "SealedRead").then_some((SEALED_READ, object));
    }
    module_event(frame, "message").filter(|(name, _)| *name == "OwnRead").map(|(_, object)| (OWN_READ, object))
}

/// The name Kotlin hears an account's session coming up by.
pub const CONN_UP: &str = "conn.Up";

/// libtacky's `conn <State>` where the state is `connected`, the argument
/// object's JSON: from here the call tier's `<SealedRead>` may be its own
/// comparison of the read points, not a read (`ReadStart.kt`).
pub fn up_event(frame: &str) -> Option<&str> {
    let (_, object) = module_event(frame, "conn").filter(|(name, _)| *name == "State")?;
    let state = object.split_once("\"state\"")?.1.trim_start().strip_prefix(':')?.trim_start();
    state.starts_with("\"connected\"").then_some(object)
}

/// The name Kotlin hears a `message <Blocked>` by.
pub const BLOCKED: &str = "message.Blocked";

/// libtacky's `message <Blocked>`, the argument object's JSON: `from` was
/// turned away. A stranger's call among them (`reason` `stranger`, with the
/// messages locked too since 1.5.0), which a push may have rung for already:
/// the shell stops that ring (`CallCoordinator.refused`).
pub fn blocked_event(frame: &str) -> Option<&str> {
    module_event(frame, "message").filter(|(name, _)| *name == "Blocked").map(|(_, object)| object)
}

/// The name Kotlin hears a `groupcall <State>` by.
pub const GROUP: &str = "groupcall.State";

/// libtacky's `groupcall <State>`, the argument object's JSON: a group call,
/// a MatrixRTC call or a voice channel as it stands. While we are joining
/// or in one the shell holds a service for its microphone
/// (`CallCoordinator.groupState`); the page, paused out of sight, could not
/// say that it is over.
pub fn group_event(frame: &str) -> Option<&str> {
    module_event(frame, "groupcall").filter(|(name, _)| *name == "State").map(|(_, object)| object)
}

/// The names Kotlin hears the store's own word by: the messages' tier
/// opened or closed (`storage <Unlocked>`, `<Locked>`) or a migration done
/// (`<MigrationComplete>`), the events the page's store re-asks the status
/// on. The window kept over the keyguard for a call (MainActivity
/// `overLockForCall`) asks again on them instead of every 2 s.
pub const STORAGE_EVENTS: [(&str, &str); 3] =
    [("Unlocked", "storage.Unlocked"), ("Locked", "storage.Locked"), ("MigrationComplete", "storage.MigrationComplete")];

/// libtacky's `storage <Unlocked>`, `<Locked>` or `<MigrationComplete>`:
/// Kotlin's name for it and the argument object's JSON.
pub fn storage_event(frame: &str) -> Option<(&'static str, &str)> {
    let (name, object) = module_event(frame, "storage")?;
    STORAGE_EVENTS.iter().find(|(n, _)| *n == name).map(|(_, kotlin)| (*kotlin, object))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stores_own_word_is_told_by_its_kotlin_name() {
        assert_eq!(
            storage_event(r#"["event","storage","Unlocked",{"tier":"main"}]"#),
            Some(("storage.Unlocked", r#"{"tier":"main"}"#))
        );
        assert_eq!(storage_event(r#"["event","storage","Locked",{"reason":"main"}]"#), Some(("storage.Locked", r#"{"reason":"main"}"#)));
        assert_eq!(storage_event(r#"["event","storage","MigrationComplete",{}]"#), Some(("storage.MigrationComplete", "{}")));
        // Another of the store's events, or another module's Unlocked: not one.
        assert_eq!(storage_event(r#"["event","storage","Imported",{}]"#), None);
        assert_eq!(storage_event(r#"["event","conn","Unlocked",{}]"#), None);
        assert_eq!(storage_event(r#"["result","t1","unlocked"]"#), None);
    }

    #[test]
    fn a_calls_event_is_its_name_and_its_object() {
        assert_eq!(
            call_event(r#"["event","calls","Incoming",{"acc":"a@x","sid":"s1","from":"b@x","video":false}]"#),
            Some(("Incoming", r#"{"acc":"a@x","sid":"s1","from":"b@x","video":false}"#))
        );
        assert_eq!(call_event(r#" [ "event" , "calls" , "Ended" , {"sid":"s1"} ] "#), Some(("Ended", r#"{"sid":"s1"}"#)));
        assert_eq!(call_event(r#"["event","calls","Active",{}]"#), Some(("Active", "{}")));
    }

    #[test]
    fn anything_else_is_not_one() {
        assert_eq!(call_event(r#"["event","message","Incoming",{"sid":"s1"}]"#), None);
        assert_eq!(call_event(r#"["result",3,{"sid":"s1"}]"#), None);
        assert_eq!(call_event(r#"["error","shell-1","no such call"]"#), None);
        assert_eq!(call_event(r#"["event","calls","In\"coming",{}]"#), None);
        assert_eq!(call_event(r#"["event","calls","",{}]"#), None);
        assert_eq!(call_event(r#"["event","calls","Incoming","not an object"]"#), None);
        assert_eq!(call_event(r#"["event","calls","Incoming",{}"#), None);
        assert_eq!(call_event("not a frame"), None);
    }

    #[test]
    fn a_sealed_notice_is_its_object_and_nothing_else_is() {
        assert_eq!(
            sealed_event(r#"["event","notify","Sealed",{"acc":"a@x","chat":"b@x","kind":"chat"}]"#),
            Some(r#"{"acc":"a@x","chat":"b@x","kind":"chat"}"#)
        );
        assert_eq!(sealed_event(r#"["event","notify","Notify",{"acc":"a@x"}]"#), None);
        assert_eq!(sealed_event(r#"["event","calls","Sealed",{}]"#), None);
        assert_eq!(missed_event(r#"["event","notify","MissedCall",{"acc":"a@x","jid":"b@x","nick":""}]"#), Some(r#"{"acc":"a@x","jid":"b@x","nick":""}"#));
        assert_eq!(missed_event(r#"["event","notify","Sealed",{}]"#), None);
        assert_eq!(missed_event(r#"["event","calls","Missed",{}]"#), None);
        assert_eq!(sealed_event(r#"["event","notifyx","Sealed",{}]"#), None);
        assert_eq!(sealed_event(r#"["result","t",{}]"#), None);
        assert_eq!(call_event(r#"["event","notify","Incoming",{}]"#), None);
    }

    #[test]
    fn a_full_sessions_notice_is_its_object_and_nothing_else_is() {
        assert_eq!(
            notify_event(r#"["event","notify","Notify",{"acc":"a@x","jid":"b@x","body":"hi","timestamp":1}]"#),
            Some(r#"{"acc":"a@x","jid":"b@x","body":"hi","timestamp":1}"#)
        );
        assert_eq!(notify_event(r#" [ "event" , "notify" , "Notify" , {} ] "#), Some("{}"));
        // The call tier's sealed word, a read, another module's Notify, a reply: not one.
        assert_eq!(notify_event(r#"["event","notify","Sealed",{"acc":"a@x"}]"#), None);
        assert_eq!(notify_event(r#"["event","notify","SealedRead",{"acc":"a@x"}]"#), None);
        assert_eq!(notify_event(r#"["event","notify","Notifyx",{}]"#), None);
        assert_eq!(notify_event(r#"["event","message","Notify",{}]"#), None);
        assert_eq!(notify_event(r#"["event","notifyx","Notify",{}]"#), None);
        assert_eq!(notify_event(r#"["event","notify","Notify","not an object"]"#), None);
        assert_eq!(notify_event(r#"["result","t",{}]"#), None);
        // and it is none of the others
        assert_eq!(sealed_event(r#"["event","notify","Notify",{}]"#), None);
        assert_eq!(read_event(r#"["event","notify","Notify",{}]"#), None);
        assert_eq!(NOTIFY, "notify.Notify");
    }

    #[test]
    fn a_session_up_is_the_connected_state_alone() {
        let up = r#"{"acc":"a@x","state":"connected"}"#;
        assert_eq!(up_event(&format!(r#"["event","conn","State",{up}]"#)), Some(up));
        assert_eq!(up_event(r#"["event","conn","State",{ "state" : "connected" }]"#), Some(r#"{ "state" : "connected" }"#));
        assert_eq!(up_event(r#"["event","conn","State",{"acc":"a@x","state":"connecting"}]"#), None);
        assert_eq!(up_event(r#"["event","conn","Disconnected",{"state":"connected"}]"#), None);
        assert_eq!(up_event(r#"["event","message","State",{"state":"connected"}]"#), None);
        assert_eq!(up_event(r#"["event","conn","State",{}]"#), None);
    }

    #[test]
    fn a_chat_read_elsewhere_is_its_name_and_its_object() {
        assert_eq!(
            read_event(r#"["event","notify","SealedRead",{"acc":"a@x","chat":"b@x","timestamp":1}]"#),
            Some((SEALED_READ, r#"{"acc":"a@x","chat":"b@x","timestamp":1}"#))
        );
        assert_eq!(
            read_event(r#"["event","message","OwnRead",{"acc":"a@x","jid":"b@x","timestamp":1}]"#),
            Some((OWN_READ, r#"{"acc":"a@x","jid":"b@x","timestamp":1}"#))
        );
        assert_eq!(read_event(r#"["event","notify","Sealed",{"acc":"a@x"}]"#), None);
        assert_eq!(read_event(r#"["event","message","New",{"acc":"a@x"}]"#), None);
        assert_eq!(read_event(r#"["event","calls","OwnRead",{}]"#), None);
        assert_eq!(read_event(r#"["event","chatlist","SealedRead",{}]"#), None);
        assert_eq!(read_event(r#"["result","t",{}]"#), None);
        // the sealed message's own reading is untouched
        assert_eq!(sealed_event(r#"["event","notify","SealedRead",{}]"#), None);
    }

    #[test]
    fn a_caller_turned_away_is_its_object_and_nothing_else_is() {
        assert_eq!(
            blocked_event(r#"["event","message","Blocked",{"acc":"a@x","from":"s@y","reason":"stranger"}]"#),
            Some(r#"{"acc":"a@x","from":"s@y","reason":"stranger"}"#)
        );
        assert_eq!(blocked_event(r#"["event","message","OwnRead",{"acc":"a@x"}]"#), None);
        assert_eq!(blocked_event(r#"["event","block","Blocked",{}]"#), None);
        assert_eq!(read_event(r#"["event","message","Blocked",{}]"#), None);
    }

    #[test]
    fn a_group_calls_state_is_its_object_and_nothing_else_is() {
        let state = r#"{"acc":"a@x","jid":"r@y","phase":"live","participants":[{"nick":"b"}]}"#;
        assert_eq!(group_event(&format!(r#"["event","groupcall","State",{state}]"#)), Some(state));
        assert_eq!(group_event(r#"["event","groupcall","AudioLevels",{"acc":"a@x"}]"#), None);
        assert_eq!(group_event(r#"["event","groupcall","Changed",{}]"#), None);
        assert_eq!(group_event(r#"["event","conn","State",{"state":"connected"}]"#), None);
        assert_eq!(group_event(r#"["result","t",{}]"#), None);
        // and it is none of the others
        assert_eq!(up_event(r#"["event","groupcall","State",{"state":"connected"}]"#), None);
        assert_eq!(wanted_call_event(r#"["event","groupcall","State",{}]"#), None);
    }

    #[test]
    fn only_the_life_of_a_call_is_wanted() {
        for name in WANTED {
            assert!(wanted_call_event(&format!(r#"["event","calls","{name}",{{}}]"#)).is_some(), "{name}");
        }
        assert_eq!(wanted_call_event(r#"["event","calls","Ringing",{}]"#), None);
        assert_eq!(wanted_call_event(r#"["event","calls","MediaOpen",{}]"#), None);
        assert_eq!(wanted_call_event(r#"["event","calls","Security",{}]"#), None);
    }
}
