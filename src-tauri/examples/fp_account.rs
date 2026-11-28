//! An account on a test server in a store of the desktop app's own
//! (tools/perf/first-picture, `desktop`): ACC signed in once with PASSWORD
//! through HOST:PORT, the server's certificate taken from CA, until it is
//! connected, caught up and has its OMEMO device; then the backend ends, and
//! the app started under the same HOME opens the same store, signed in.
//!
//!     HOME=/tmp/fp-home cargo run --release --features desktop --example fp_account -- ACC PASSWORD HOST PORT CA

use std::sync::mpsc;
use std::time::{Duration, Instant};

use anotherim_tacky::Tacky;

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let [acc, password, host, port, ca] = argv.as_slice() else {
        eprintln!("usage: fp_account ACC PASSWORD HOST PORT CA");
        std::process::exit(2);
    };
    let (tx, rx) = mpsc::channel::<String>();
    let mut args = anotherim_tacky::args::fixed_backend_args("pc");
    args.extend(["-media-backend", "host"].map(str::to_owned));
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let tacky = Tacky::new(&argv, move |frame| {
        let _ = tx.send(frame.to_owned());
    })
    .expect("tacky_create");
    let mut events: Vec<String> = Vec::new();
    let mut token = 0u64;
    let mut ask = |frame: String, events: &mut Vec<String>| -> String {
        token += 1;
        let t = token;
        assert!(tacky.send(&frame.replacen("TOKEN", &t.to_string(), 1)));
        let deadline = Instant::now() + Duration::from_secs(60);
        let head = (format!("[\"result\",{t},"), format!("[\"error\",{t},"));
        while Instant::now() < deadline {
            if let Ok(f) = rx.recv_timeout(Duration::from_millis(100)) {
                if f.starts_with(&head.0) || f.starts_with(&head.1) {
                    return f;
                }
                events.push(f);
            }
        }
        panic!("no reply to {frame}");
    };
    let q = |s: &str| serde_json::to_string(s).unwrap();
    println!("status {}", ask(r#"["storage","status",{},TOKEN]"#.to_owned(), &mut events));
    // Told, not asked, as the app's page tells them: a told frame has no answer.
    let tell = |frame: String| assert!(tacky.send(&frame));
    tell(format!(r#"["setting","set",{{"key":"tls_ca_file","value":{}}}]"#, q(ca)));
    tell(format!(r#"["account","add",{{"acc":{},"password":{},"host":{},"port":{}}}]"#, q(acc), q(password), q(host), port));
    println!("accounts {}", ask(r#"["account","list",{},TOKEN]"#.to_owned(), &mut events));
    tell(format!(r#"["account","enable",{{"acc":{}}}]"#, q(acc)));
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut caught_up = false;
    let mut device = false;
    while Instant::now() < deadline && !(caught_up && device) {
        caught_up = caught_up || events.iter().any(|f| f.contains("CatchupDone"));
        let id = ask(format!(r#"["omemo","device_id",{{"acc":{}}},TOKEN]"#, q(acc)), &mut events);
        device = id.starts_with("[\"result\"") && !id.ends_with(",0]");
        std::thread::sleep(Duration::from_millis(200));
    }
    println!("caught up {caught_up}, device {device}");
    // Settled: the store's writes behind the sign-in land before the end.
    std::thread::sleep(Duration::from_secs(2));
    drop(tacky);
    if !(caught_up && device) {
        std::process::exit(1);
    }
}
