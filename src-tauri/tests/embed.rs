//! Boots a real Tcl interpreter out of `libtacky.a` and speaks the protocol to
//! it. Nothing is mocked: if the archive, the link line or the threading
//! contract is wrong, this fails.

use std::sync::mpsc;
use std::time::{Duration, Instant};

use anotherim_tacky::Tacky;

/// Collect frames until `want` says one of them is the answer, or time out.
fn wait_for(rx: &mpsc::Receiver<String>, secs: u64, want: impl Fn(&str) -> bool) -> Vec<String> {
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut seen = Vec::new();
    while Instant::now() < deadline {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(frame) => {
                let hit = want(&frame);
                seen.push(frame);
                if hit {
                    return seen;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    seen
}

fn boot() -> (Tacky, mpsc::Receiver<String>) {
    let (tx, rx) = mpsc::channel();
    // `--transient 1` is what `bin/tackyd-json.tcl` is run with in a checkout:
    // no store is written to disk, so the test leaves nothing behind. A media
    // backend has to be named (taco_type assumes none, ROBOTS.md §10.80);
    // `host`, the embedding app's own media, opens with no native library
    // (the webrtc one is not built for the test, and since libtacky
    // 0.9.9-alpha6 the archive carries no other).
    let tacky = Tacky::new(&["--transient", "1", "--media-backend", "host"], move |frame| {
        // The sink runs on the backend thread; a channel is the whole point.
        let _ = tx.send(frame.to_owned());
    })
    .expect("tacky_create");
    (tacky, rx)
}

#[test]
fn answers_a_request_with_a_result_frame() {
    let (tacky, rx) = boot();
    assert!(tacky.send(r#"["account","list",{},1]"#));
    let seen = wait_for(&rx, 30, |f| f.starts_with(r#"["result",1"#) || f.starts_with(r#"["error",1"#));
    let reply = seen
        .iter()
        .find(|f| f.starts_with(r#"["result",1"#) || f.starts_with(r#"["error",1"#))
        .unwrap_or_else(|| panic!("no reply to token 1; frames seen: {seen:#?}"));
    // A fresh transient backend has no accounts, so the list is empty.
    assert_eq!(reply, r#"["result",1,[]]"#, "frames seen: {seen:#?}");
}

#[test]
fn answers_every_token_even_for_a_method_it_does_not_have() {
    // libtacky's docs/using.md, "Requests, replies, events": an unanswered token hangs the host forever with nothing
    // logged. This is the test that the rule holds from the Rust side.
    let (tacky, rx) = boot();
    assert!(tacky.send(r#"["account","list",{},1]"#));
    wait_for(&rx, 30, |f| f.starts_with(r#"["result",1"#));

    assert!(tacky.send(r#"["nosuchmodule","nosuchmethod",{},7]"#));
    let seen = wait_for(&rx, 15, |f| f.contains(r#"",7,"#) || f.starts_with(r#"["error",7"#));
    assert!(
        seen.iter().any(|f| f.starts_with(r#"["error",7"#) || f.starts_with(r#"["result",7"#)),
        "token 7 went unanswered; frames seen: {seen:#?}"
    );
}

#[test]
fn a_notify_gets_no_reply_and_the_backend_stays_up() {
    let (tacky, rx) = boot();
    assert!(tacky.send(r#"["account","list",{},1]"#));
    wait_for(&rx, 30, |f| f.starts_with(r#"["result",1"#));

    // No token, so nothing may come back for it.
    assert!(tacky.send(r#"["setting","set",{"key":"probe","value":"x"}]"#));
    // The interpreter is still answering afterwards, which is the real check.
    assert!(tacky.send(r#"["account","list",{},2]"#));
    let seen = wait_for(&rx, 15, |f| f.starts_with(r#"["result",2"#));
    assert!(
        seen.iter().any(|f| f.starts_with(r#"["result",2"#)),
        "backend stopped answering after a notify; frames seen: {seen:#?}"
    );
}

#[test]
fn refuses_a_frame_holding_a_nul() {
    let (tacky, _rx) = boot();
    assert!(!tacky.send("[\"a\",\"b\",{},\0 1]"));
}

#[test]
fn a_panicking_sink_does_not_unwind_into_c() {
    let (tx, rx) = mpsc::channel();
    let tacky = Tacky::new(&["--transient", "1", "--media-backend", "host"], move |frame| {
        let _ = tx.send(frame.to_owned());
        panic!("the host's own bug");
    })
    .expect("tacky_create");
    assert!(tacky.send(r#"["account","list",{},1]"#));
    // The frame still arrived, and the process is still here to assert it.
    let seen = wait_for(&rx, 30, |f| f.starts_with(r#"["result",1"#));
    assert!(!seen.is_empty(), "no frame reached a panicking sink");
    drop(tacky);
}

/// The UI blocks its whole window on `storage.status` before it asks for
/// anything else, so the shape of that reply is load-bearing.
///
/// It is a **bare JSON string**, not an object: `storage.tcl`'s `status`
/// returns the state directly and the `tackywire` schema table gives it no
/// shape. The web client got this wrong first time round -- it read a `.state`
/// property, which is `undefined` on a string, so the gate opened on a store
/// that might still have been locked. Hence this test rather than a comment.
#[test]
fn storage_status_is_a_bare_string() {
    let (tacky, rx) = boot();
    assert!(tacky.send(r#"["storage","status",{},1]"#));
    let seen = wait_for(&rx, 30, |f| f.starts_with(r#"["result",1"#) || f.starts_with(r#"["error",1"#));
    let reply = seen
        .iter()
        .find(|f| f.starts_with(r#"["result",1"#))
        .unwrap_or_else(|| panic!("storage.status did not answer; frames seen: {seen:#?}"));

    let payload = reply
        .strip_prefix(r#"["result",1,"#)
        .and_then(|r| r.strip_suffix(']'))
        .expect("result frame shape");
    assert!(
        payload.starts_with('"') && payload.ends_with('"'),
        "expected a bare string, got {payload}"
    );

    // And it is one of the states the gate knows. `storage.tcl` returns
    // plaintext / unlocked / locked / pending-encrypt / pending-decrypt.
    let state = payload.trim_matches('"');
    assert!(
        ["plaintext", "unlocked", "locked", "pending-encrypt", "pending-decrypt"].contains(&state),
        "unknown storage state {state:?} -- the web client's gate would not recognise it"
    );
}

/// The desktop build carries MLS (libtacky 1.3.0-beta7: WITH_MLS=1 by default,
/// `tacky::mls` registered from embed/extensions.h): a MUC2 channel that
/// requires https://ns.another.im/mls/1 has no MUC face, so a build without
/// it could not read one at all. `mls available` says so, and a channel the
/// account knows nothing of reads `off`.
#[test]
fn the_desktop_build_carries_mls() {
    let (tacky, rx) = boot();
    assert!(tacky.send(r#"["account","add",{"acc":"desk@example.test"},1]"#));
    wait_for(&rx, 30, |f| f.starts_with(r#"["result",1"#) || f.starts_with(r#"["error",1"#));
    assert!(tacky.send(r#"["mls","available",{"acc":"desk@example.test"},2]"#));
    let seen = wait_for(&rx, 30, |f| f.starts_with(r#"["result",2"#) || f.starts_with(r#"["error",2"#));
    assert!(seen.iter().any(|f| f == r#"["result",2,true]"#), "mls available is not true; frames seen: {seen:#?}");
    assert!(tacky.send(r#"["mls","channel_status",{"acc":"desk@example.test","jid":"dev.core@muc2.example.test"},3]"#));
    let seen = wait_for(&rx, 30, |f| f.starts_with(r#"["result",3"#) || f.starts_with(r#"["error",3"#));
    assert!(
        seen.iter().any(|f| f.starts_with(r#"["result",3,{"#) && f.contains(r#""state":"off""#)),
        "channel_status did not read off; frames seen: {seen:#?}"
    );
}
