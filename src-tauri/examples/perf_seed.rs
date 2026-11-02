//! A store to time the start against (tools/perf/startup-webkit.py, `shell`):
//! one account on a server that is not there (127.0.0.1, refused at once)
//! and CHATS chats of MESSAGES messages each, sent by us -- stored first,
//! then waiting in the outbox, as a store kept offline would hold them. Made
//! with the desktop app's own backend arguments under the HOME it is run
//! with, so the app started under that HOME opens the same store.
//!
//!     HOME=/tmp/perf-home cargo run --release --features desktop --example perf_seed -- 60 40

use std::sync::mpsc;
use std::time::{Duration, Instant};

use anotherim_tacky::Tacky;

fn main() {
    let mut argv = std::env::args().skip(1);
    let chats: usize = argv.next().and_then(|a| a.parse().ok()).unwrap_or(60);
    let messages: usize = argv.next().and_then(|a| a.parse().ok()).unwrap_or(40);
    let (tx, rx) = mpsc::channel::<String>();
    let mut args = anotherim_tacky::args::fixed_backend_args("pc");
    args.extend(["-media-backend", "host"].map(str::to_owned));
    // PERF_TRANSIENT=1: no store on disk, to tell the interpreter's own start from the store's opening.
    if std::env::var("PERF_TRANSIENT").is_ok_and(|v| v == "1") {
        args[1] = "1".to_owned();
    }
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let booted = Instant::now();
    let tacky = Tacky::new(&argv, move |frame| {
        let _ = tx.send(frame.to_owned());
    })
    .expect("tacky_create");
    let mut token = 0u64;
    let mut ask = |frame: String| -> String {
        token += 1;
        let t = token;
        assert!(tacky.send(&frame.replacen("TOKEN", &t.to_string(), 1)));
        let deadline = Instant::now() + Duration::from_secs(60);
        let head = (format!("[\"result\",{t},"), format!("[\"error\",{t},"));
        while Instant::now() < deadline {
            if let Ok(f) = rx.recv_timeout(Duration::from_millis(250)) {
                if f.starts_with(&head.0) || f.starts_with(&head.1) {
                    return f;
                }
                if std::env::var_os("PERF_FRAMES").is_some() {
                    println!("  {} ms event {}", booted.elapsed().as_millis(), &f[..f.len().min(160)]);
                }
            }
        }
        panic!("no reply to {frame}");
    };
    let made = booted.elapsed();
    let status = ask(r#"["storage","status",{},TOKEN]"#.to_owned());
    // The backend's own start, which the app's first answer waits for.
    println!("tacky_create {} ms, first answer {} ms: {status}", made.as_millis(), booted.elapsed().as_millis());
    if chats == 0 {
        // `perf_seed 0 0` on a seeded store: what the start's own reads cost
        // the backend, each asked alone, five times.
        let acc = "perf@127.0.0.1";
        for frame in [
            r#"["account","list",{},TOKEN]"#.to_owned(),
            format!(r#"["chatlist","get",{{"acc":"{acc}"}},TOKEN]"#),
            r#"["setting","get",{"key":"chat_avatars"},TOKEN]"#.to_owned(),
            format!(r#"["message","history",{{"acc":"{acc}","chat":"friend5@127.0.0.1","limit":50}},TOKEN]"#),
        ] {
            let times: Vec<u128> = (0..5)
                .map(|_| {
                    let t = Instant::now();
                    ask(frame.clone());
                    t.elapsed().as_micros()
                })
                .collect();
            println!("{}: {:?} us", &frame[..frame.find(",{").unwrap_or(frame.len())], times);
        }
        return;
    }
    let acc = "perf@127.0.0.1";
    tacky.send(&format!(r#"["account","add",{{"acc":"{acc}","password":"perf","host":"127.0.0.1"}}]"#));
    println!("accounts: {}", ask(r#"["account","list",{},TOKEN]"#.to_owned()));
    for c in 0..chats {
        for m in 0..messages {
            let body = format!("message {m} to chat {c}: the quick brown fox jumps over the lazy dog");
            let r = ask(format!(r#"["message","send",{{"acc":"{acc}","chat":"friend{c}@127.0.0.1","body":"{body}"}},TOKEN]"#));
            if m == 0 && c == 0 {
                println!("first send: {r}");
            }
        }
    }
    println!("chats: {}", ask(format!(r#"["chatlist","get",{{"acc":"{acc}"}},TOKEN]"#)).len());
    drop(tacky);
}
