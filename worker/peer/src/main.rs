//! Run one `FakePeer` over a WebSocket and keep it alive.
//!
//! Prints `url <ws url>` on stdout as soon as it is listening, then reports
//! what the client does -- one line per event -- and blocks until stdin
//! reaches end of file, which happens when the test that spawned it exits,
//! however it exits. There is no port argument and no shutdown protocol on
//! purpose: a test that has to clean up a server is a test that leaves one
//! behind on the day it fails.
//!
//! The event lines are what makes the test's assertions about *sending*
//! non-vacuous. "The unacked queue is empty" is also true of a stanza that was
//! never sent; "the peer received this stanza" is not.

use std::io::{BufRead, Write};

use tacky_xmpp::fakepeer::{FakePeer, PeerConfig, PeerEvent, PeerTransport};

fn main() {
    let mut cfg = PeerConfig {
        username: "me".to_owned(),
        password: "secret".to_owned(),
        domain: "example.test".to_owned(),
        ..PeerConfig::default()
    };
    // Plain `ws://`, because a test certificate would have to be trusted by
    // whatever runs the JavaScript, and what is under test here is the session
    // driver rather than anybody's TLS.
    cfg.transport = PeerTransport::WebSocket { secure: false };
    cfg.answer_r = true;

    let peer = FakePeer::spawn(cfg);
    println!("url {}", peer.ws_url());
    let _ = std::io::stdout().flush();

    // Report events until the parent closes stdin. One thread each, because
    // the peer's channel and stdin are both blocking and neither is worth a
    // runtime.
    std::thread::spawn(move || {
        loop {
            let Some(ev) = peer.recv(std::time::Duration::from_secs(3600)) else {
                continue;
            };
            let line = match ev {
                PeerEvent::Connected => "connected".to_owned(),
                PeerEvent::Header { from } => {
                    format!("header from={}", from.unwrap_or_default())
                }
                PeerEvent::Sasl2 { mechanism, bind, fast, resume, .. } => format!(
                    "sasl2 mechanism={mechanism} bind={bind} fast={fast} resume={}",
                    resume.unwrap_or_default()
                ),
                PeerEvent::TokenIssued(token) => format!("token-issued {token}"),
                // A finished XEP-0480 upgrade task and whether its hash held.
                PeerEvent::Upgraded { task, ok } => format!("upgraded task={task} ok={ok}"),
                PeerEvent::Authenticated => "authenticated".to_owned(),
                PeerEvent::Ready { resumed } => format!("ready resumed={resumed}"),
                PeerEvent::Stanza(el) => format!("stanza {}", String::from(&el)),
                PeerEvent::Ack(h) => format!("ack {h}"),
                PeerEvent::AckRequested(h) => format!("ack-requested {h}"),
                PeerEvent::TlsEstablished => "tls".to_owned(),
                // The client's stream footer: it left politely (a hibernated
                // session is one that dropped the socket instead). `closed`
                // follows either way.
                PeerEvent::FooterReceived => "footer".to_owned(),
                PeerEvent::Pong(payload) => format!("pong {}", payload.len()),
                PeerEvent::Closed => "closed".to_owned(),
                // The peer was told to leave a resume unanswered (LIVENESS.md
                // §4's probe): the client's watchdog is what the test watches.
                PeerEvent::ResumeHung => "resume-hung".to_owned(),
                // RFC 6120 SASL, an OAuth token (only its length: it is a
                // secret even in a test), and the SCRAM binding asked for.
                PeerEvent::Auth { mechanism } => format!("auth mechanism={mechanism}"),
                PeerEvent::OAuth { mechanism, token, .. } => {
                    format!("oauth mechanism={mechanism} token={}", token.len())
                }
                PeerEvent::Scram { binding } => {
                    format!("scram binding={}", binding.unwrap_or_else(|| "none".to_owned()))
                }
            };
            println!("{line}");
            let _ = std::io::stdout().flush();
        }
    });

    let mut line = String::new();
    while std::io::stdin().lock().read_line(&mut line).unwrap_or(0) > 0 {
        line.clear();
    }
}
