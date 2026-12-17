//! The native engine's video, for the page.
//!
//! With the `webrtc` media backend libwebrtc runs inside the backend: it
//! opens the camera itself and decodes the peer's video itself, and every
//! frame -- the peer's, and our own self-view -- is published on a frame
//! stream (libtacky's tacky-media/webrtc/framestream/framestream.h): a Unix
//! socket `<cache>/frames/tv-<hex>.sock` (mode 0600), or on Windows the named
//! pipe `\\.\pipe\tv-<hex>`. `calls <VideoTrack>` names the peer's stream
//! (`-name`), `calls <VideoPreview>` ours, and the page asks this module for
//! their frames over the `tackyvideo` scheme (`app.rs`):
//!
//! ```text
//! GET tackyvideo://localhost/<name, percent-encoded>?after=<seq>
//!   200  the newest frame newer than <seq>: its 40-byte header (as the
//!        stream sends it, header_len 40) and the packed I420 planes;
//!        X-Frame-Seq: its sequence number
//!   204  none newer within a short wait (the page asks again)
//!   404  not a frame stream's name, or the stream is gone
//! ```
//!
//! Only the backend's own streams are ever connected to: on Windows a pipe
//! `\\.\pipe\tv-<hex>`, elsewhere a `tv-<hex>.sock` directly in the
//! backend's frame directory (`<cache>/frames`, `Streams::under`), never a
//! socket of that name anywhere else on the disk.
//!
//! One reader thread per stream, started by the first request for it: the
//! stream serves one reader at a time and skips a slow one to its newest
//! frame, and so does this, keeping only the newest. The thread ends when
//! the stream does (the call's media closed it) or when the page has not
//! asked for a while.
//!
//! Plain `std`, tested under `make test-shell`.

use std::collections::HashMap;
use std::io::Read;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const HEADER_BYTES: usize = 40;
pub const MAGIC: u32 = 0x3146_5654; // 'T','V','F','1'
pub const FMT_I420: u32 = 0x3032_3449; // 'I','4','2','0'
pub const MAX_PAYLOAD: u32 = 64 * 1024 * 1024;
/// How long a request waits for a frame newer than the page's.
pub const WAIT: Duration = Duration::from_millis(250);
/// A stream the page has not asked about for this long is let go.
pub const IDLE: Duration = Duration::from_secs(10);

/// One frame's header, as framestream.h lays it out (little-endian).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Header {
    pub header_len: u16,
    pub keyframe: bool,
    pub width: u32,
    pub height: u32,
    pub payload_len: u32,
    pub pts_ns: i64,
}

fn u16_at(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

/// The I420 payload of a `w`×`h` picture: Y, then U and V at half size, rounded up.
pub fn i420_len(w: u32, h: u32) -> u64 {
    let (w, h) = (w as u64, h as u64);
    w * h + 2 * w.div_ceil(2) * h.div_ceil(2)
}

/// The first 40 bytes of a frame, checked.
pub fn parse_header(b: &[u8]) -> Result<Header, String> {
    if b.len() < HEADER_BYTES {
        return Err("short header".into());
    }
    if u32_at(b, 0) != MAGIC {
        return Err("not a frame stream".into());
    }
    if u16_at(b, 4) < 1 {
        return Err("bad version".into());
    }
    let header_len = u16_at(b, 6);
    if (header_len as usize) < HEADER_BYTES {
        return Err("header too short".into());
    }
    if u32_at(b, 8) != FMT_I420 {
        return Err("not I420".into());
    }
    let width = u32_at(b, 16);
    let height = u32_at(b, 20);
    let payload_len = u32_at(b, 24);
    if width == 0 || height == 0 || payload_len > MAX_PAYLOAD || i420_len(width, height) != payload_len as u64 {
        return Err(format!("bad size {width}x{height} / {payload_len}"));
    }
    let pts_ns = i64::from_le_bytes(b[32..40].try_into().unwrap());
    Ok(Header { header_len, keyframe: u32_at(b, 12) & 1 == 1, width, height, payload_len, pts_ns })
}

/// Whether `name` is a frame stream's, as `tfs_stream_create` makes them:
/// an absolute path to `tv-<hex>.sock`, or the pipe `\\.\pipe\tv-<hex>`.
/// Nothing else is ever connected to.
pub fn valid_stream_name(name: &str) -> bool {
    let hex = |s: &str| !s.is_empty() && s.len() <= 64 && s.bytes().all(|c| c.is_ascii_hexdigit());
    if let Some(rest) = name.strip_prefix(r"\\.\pipe\tv-") {
        return hex(rest);
    }
    if !name.starts_with('/') || name.contains("/../") || name.contains('\0') {
        return false;
    }
    let file = name.rsplit('/').next().unwrap_or("");
    match file.strip_prefix("tv-").and_then(|f| f.strip_suffix(".sock")) {
        Some(h) => hex(h),
        None => false,
    }
}

/// `%XX` decoded; None for a malformed escape or bytes that are not UTF-8.
pub fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The newest frame: header (header_len 40) and payload, and its number.
#[derive(Clone)]
pub struct Frame {
    pub seq: u64,
    pub bytes: Arc<Vec<u8>>,
}

#[derive(Default)]
struct Slot {
    latest: Option<Frame>,
    closed: bool,
    asked: Option<Instant>,
}

type Shared = Arc<(Mutex<Slot>, Condvar)>;

/// Read frames off `r` into the slot until the stream ends or nobody asks;
/// the number of frames read. The slot is left closed and without its last
/// frame, which nobody can ask for any more (a waiter sees `closed`).
fn read_loop<R: Read>(mut r: R, shared: Shared) -> u64 {
    let mut seq = 0u64;
    let mut head = [0u8; HEADER_BYTES];
    let result: Result<(), String> = (|| loop {
        r.read_exact(&mut head).map_err(|e| e.to_string())?;
        let h = parse_header(&head)?;
        // A newer writer's longer header: the bytes past the 40 known are skipped.
        let extra = h.header_len as usize - HEADER_BYTES;
        if extra > 0 {
            std::io::copy(&mut (&mut r).take(extra as u64), &mut std::io::sink()).map_err(|e| e.to_string())?;
        }
        let mut bytes = Vec::with_capacity(HEADER_BYTES + h.payload_len as usize);
        bytes.extend_from_slice(&head);
        bytes[6..8].copy_from_slice(&(HEADER_BYTES as u16).to_le_bytes());
        bytes.resize(HEADER_BYTES + h.payload_len as usize, 0);
        r.read_exact(&mut bytes[HEADER_BYTES..]).map_err(|e| e.to_string())?;
        seq += 1;
        let (lock, cv) = &*shared;
        let mut slot = locked(lock);
        slot.latest = Some(Frame { seq, bytes: Arc::new(bytes) });
        cv.notify_all();
        if slot.asked.is_some_and(|t| t.elapsed() > IDLE) {
            return Ok(());
        }
    })();
    let _ = result;
    let (lock, cv) = &*shared;
    let mut slot = locked(lock);
    slot.closed = true;
    slot.latest = None;
    cv.notify_all();
    seq
}

/// Open a stream by name for reading.
#[cfg(unix)]
fn connect(name: &str) -> std::io::Result<impl Read + Send + 'static> {
    std::os::unix::net::UnixStream::connect(name)
}

#[cfg(windows)]
fn connect(name: &str) -> std::io::Result<impl Read + Send + 'static> {
    std::fs::OpenOptions::new().read(true).open(name)
}

/// Whether the stream `name` is the backend's own: on Windows the pipe
/// form; elsewhere a socket whose directory is `dir`, the backend's frame
/// directory, as the file system resolves both (a link to it counts, a
/// directory of the same name elsewhere does not). Nothing without `dir`.
pub fn in_frame_dir(name: &str, dir: Option<&std::path::Path>) -> bool {
    if !valid_stream_name(name) {
        return false;
    }
    let pipe = name.starts_with(r"\\.\pipe\");
    if cfg!(windows) {
        return pipe;
    }
    if pipe {
        return false;
    }
    let (Some(dir), Some(parent)) = (dir, std::path::Path::new(name).parent()) else {
        return false;
    };
    match (dir.canonicalize(), parent.canonicalize()) {
        (Ok(dir), Ok(parent)) => dir == parent,
        _ => false,
    }
}

/// Every stream the page is reading, by name.
#[derive(Default)]
pub struct Streams {
    map: Mutex<HashMap<String, Shared>>,
    /// The backend's frame directory; none takes no socket at all.
    dir: Option<std::path::PathBuf>,
}

impl Streams {
    /// The streams of a backend whose frame directory is `dir`.
    pub fn under(dir: Option<std::path::PathBuf>) -> Self {
        Streams { map: Mutex::default(), dir }
    }

    /// The reader for `name`, started now if there is none (or the last one ended).
    /// Every ended stream is swept from the map first: a call's streams are
    /// never asked for again by name once it is over.
    fn slot(&self, name: &str) -> Option<Shared> {
        let mut map = locked(&self.map);
        map.retain(|_, s| !locked(&s.0).closed);
        if let Some(s) = map.get(name) {
            return Some(s.clone());
        }
        let reader = connect(name).ok()?;
        let shared: Shared = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
        let worker = shared.clone();
        std::thread::Builder::new().name("tackyvideo".into()).spawn(move || read_loop(reader, worker)).ok()?;
        map.insert(name.to_owned(), shared.clone());
        Some(shared)
    }

    /// The newest frame of `name` newer than `after`, waiting up to `wait`
    /// for one; `Ok(None)` when none came, `Err` when there is no such stream.
    pub fn newer(&self, name: &str, after: u64, wait: Duration) -> Result<Option<Frame>, ()> {
        if !in_frame_dir(name, self.dir.as_deref()) {
            return Err(());
        }
        let shared = self.slot(name).ok_or(())?;
        let (lock, cv) = &*shared;
        let mut slot = locked(lock);
        slot.asked = Some(Instant::now());
        let deadline = Instant::now() + wait;
        loop {
            if let Some(f) = slot.latest.as_ref().filter(|f| f.seq > after) {
                return Ok(Some(f.clone()));
            }
            if slot.closed {
                return Err(());
            }
            let now = Instant::now();
            if now >= deadline {
                return Ok(None);
            }
            slot = cv.wait_timeout(slot, deadline - now).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
    }
}

/// A lock whose holder panicked is still the slot's: a frame or a flag,
/// never half-written state (AUD-N C-3).
fn locked<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// How many `tackyvideo` requests run at once (`Pool`): a call's streams,
/// a group call's included, with room; more wait their turn.
pub const REQUEST_THREADS: usize = 32;

/// A fixed set of threads the `tackyvideo` requests run on (app.rs), each
/// waiting up to `WAIT` for a frame: a thread per request had no bound
/// (AUD-N C-3). A job that panics does not take its thread with it.
pub struct Pool {
    jobs: std::sync::mpsc::Sender<Box<dyn FnOnce() + Send>>,
}

impl Pool {
    pub fn new(threads: usize) -> Self {
        let (jobs, rx) = std::sync::mpsc::channel::<Box<dyn FnOnce() + Send>>();
        let rx = Arc::new(Mutex::new(rx));
        for i in 0..threads.max(1) {
            let rx = rx.clone();
            let _ = std::thread::Builder::new().name(format!("tackyvideo-{i}")).spawn(move || {
                loop {
                    let Ok(job) = locked(&rx).recv() else { return };
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
                }
            });
        }
        Pool { jobs }
    }

    /// Run `job` on the next free thread.
    pub fn run(&self, job: impl FnOnce() + Send + 'static) {
        let _ = self.jobs.send(Box::new(job));
    }
}

/// What a `tackyvideo` request is answered with: status, body, frame number.
pub fn respond(streams: &Streams, path: &str, query: Option<&str>, wait: Duration) -> (u16, Vec<u8>, u64) {
    let Some(name) = percent_decode(path.trim_start_matches('/')) else {
        return (404, Vec::new(), 0);
    };
    let after = query
        .unwrap_or("")
        .split('&')
        .find_map(|kv| kv.strip_prefix("after="))
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    match streams.newer(&name, after, wait) {
        Ok(Some(f)) => (200, f.bytes.as_ref().clone(), f.seq),
        Ok(None) => (204, Vec::new(), after),
        Err(()) => (404, Vec::new(), 0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_run_on_a_bounded_pool_and_a_panic_keeps_its_thread() {
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
        let pool = Pool::new(3);
        let (now, most, done) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        for _ in 0..3 {
            pool.run(|| panic!("a job that fails"));
        }
        let (tx, rx) = std::sync::mpsc::channel();
        for _ in 0..24 {
            let (now, most, done, tx) = (now.clone(), most.clone(), done.clone(), tx.clone());
            pool.run(move || {
                most.fetch_max(now.fetch_add(1, SeqCst) + 1, SeqCst);
                std::thread::sleep(Duration::from_millis(5));
                now.fetch_sub(1, SeqCst);
                done.fetch_add(1, SeqCst);
                let _ = tx.send(());
            });
        }
        for _ in 0..24 {
            rx.recv_timeout(Duration::from_secs(10)).expect("every job runs");
        }
        assert_eq!(done.load(SeqCst), 24);
        assert!(most.load(SeqCst) <= 3, "{}", most.load(SeqCst));
    }

    #[test]
    fn a_header_of_version_0_or_shorter_than_40_bytes_is_refused() {
        let f = frame(4, 2, 0, 40);
        let mut v0 = f.clone();
        v0[4] = 0;
        assert_eq!(parse_header(&v0).unwrap_err(), "bad version");
        let mut short = f.clone();
        short[6] = 39;
        assert_eq!(parse_header(&short).unwrap_err(), "header too short");
        assert_eq!(respond(&Streams::default(), "/%zz", None, WAIT).0, 404, "a path that does not decode");
    }

    #[test]
    fn a_reader_nobody_asks_for_stops_after_the_frame_it_has() {
        let mut two = frame(4, 2, 1, 48);
        two.extend(frame(4, 2, 2, 40));
        let shared: Shared = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
        shared.0.lock().unwrap().asked = Instant::now().checked_sub(IDLE + Duration::from_secs(1));
        assert_eq!(read_loop(std::io::Cursor::new(two), shared.clone()), 1, "the second frame was never read");
        let slot = shared.0.lock().unwrap();
        assert!(slot.closed);
        assert!(slot.latest.is_none(), "an ended stream keeps no frame");
    }

    #[test]
    fn an_ended_stream_is_swept_with_its_frame() {
        let streams = Streams::default();
        let ended: Shared = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
        read_loop(std::io::Cursor::new(frame(4, 2, 1, 40)), ended.clone());
        let live: Shared = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
        streams.map.lock().unwrap().insert("/tmp/tv-0a.sock".into(), ended.clone());
        streams.map.lock().unwrap().insert("/tmp/tv-0b.sock".into(), live.clone());
        assert!(ended.0.lock().unwrap().latest.is_none());
        // Any request sweeps: here one for a stream that cannot be opened.
        assert!(streams.slot("/tmp/tv-0c-absent.sock").is_none());
        let map = streams.map.lock().unwrap();
        assert!(!map.contains_key("/tmp/tv-0a.sock"), "the ended stream is gone");
        assert!(map.contains_key("/tmp/tv-0b.sock"), "a live one stays");
    }

    #[cfg(unix)]
    #[test]
    fn a_stream_that_ends_while_a_request_waits_answers_404() {
        use std::os::unix::net::UnixListener;
        let dir = std::env::temp_dir().join(format!("tackyvideo-end-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("tv-0e0d.sock");
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let writer = std::thread::spawn(move || {
            let (conn, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_millis(100));
            drop(conn);
        });
        let encoded = path.to_str().unwrap().replace('/', "%2F");
        let started = Instant::now();
        assert_eq!(respond(&Streams::under(Some(dir.clone())), &format!("/{encoded}"), None, Duration::from_secs(5)).0, 404);
        assert!(started.elapsed() < Duration::from_secs(4), "answered as the stream ended, not at the wait's end");
        writer.join().unwrap();
        let _ = std::fs::remove_file(&path);
    }

    fn frame(w: u32, h: u32, fill: u8, header_len: u16) -> Vec<u8> {
        let payload = i420_len(w, h) as u32;
        let mut b = Vec::new();
        b.extend_from_slice(&MAGIC.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&header_len.to_le_bytes());
        b.extend_from_slice(&FMT_I420.to_le_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&w.to_le_bytes());
        b.extend_from_slice(&h.to_le_bytes());
        b.extend_from_slice(&payload.to_le_bytes());
        b.extend_from_slice(&0u32.to_le_bytes());
        b.extend_from_slice(&123i64.to_le_bytes());
        b.resize(header_len as usize, 0xee);
        b.extend(std::iter::repeat_n(fill, payload as usize));
        b
    }

    #[test]
    fn reads_a_header_and_refuses_what_is_not_one() {
        let f = frame(5, 3, 0, 40);
        let h = parse_header(&f).unwrap();
        assert_eq!(h, Header { header_len: 40, keyframe: true, width: 5, height: 3, payload_len: 15 + 2 * 3 * 2, pts_ns: 123 });
        assert!(parse_header(&f[..39]).is_err());
        let mut bad = f.clone();
        bad[0] = 0;
        assert!(parse_header(&bad).is_err());
        let mut bad = f.clone();
        bad[24] = 1; // payload length not w×h I420
        assert!(parse_header(&bad).is_err());
        let mut bad = f.clone();
        bad[8] = b'N';
        assert!(parse_header(&bad).is_err());
    }

    #[test]
    fn connects_to_frame_streams_only() {
        assert!(valid_stream_name("/home/u/.cache/libtacky/x/frames/tv-0a1b2c.sock"));
        assert!(valid_stream_name(r"\\.\pipe\tv-0a1b2c"));
        assert!(!valid_stream_name("/run/user/1000/bus"));
        assert!(!valid_stream_name("tv-0a1b.sock"));
        assert!(!valid_stream_name("/tmp/tv-.sock"));
        assert!(!valid_stream_name("/tmp/tv-zz.sock"));
        assert!(!valid_stream_name(r"\\.\pipe\other"));
        assert!(!valid_stream_name("/tmp/../etc/tv-aa.sock"));
    }

    #[cfg(unix)]
    #[test]
    fn a_stream_outside_the_backends_frame_directory_is_never_dialled() {
        use std::os::unix::net::UnixListener;
        let base = std::env::temp_dir().join(format!("tackyvideo-dir-{}", std::process::id()));
        let frames = base.join("frames");
        let planted = base.join("elsewhere");
        std::fs::create_dir_all(&frames).unwrap();
        std::fs::create_dir_all(&planted).unwrap();
        let path = planted.join("tv-0bad.sock");
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let encoded = path.to_str().unwrap().replace('/', "%2F");
        // Another directory, a walk out of the frame directory, no frame
        // directory known, the Windows pipe's spelling on Unix.
        assert_eq!(respond(&Streams::under(Some(frames.clone())), &format!("/{encoded}"), None, WAIT).0, 404);
        let walk = format!("{}/../elsewhere/tv-0bad.sock", frames.display()).replace('/', "%2F");
        assert_eq!(respond(&Streams::under(Some(frames.clone())), &format!("/{walk}"), None, WAIT).0, 404);
        assert_eq!(respond(&Streams::default(), &format!("/{encoded}"), None, WAIT).0, 404);
        assert!(!in_frame_dir(r"\\.\pipe\tv-0a1b", Some(&frames)));
        assert!(listener.accept().is_err(), "nothing connected to the planted socket");
        // The frame directory itself, also through a link to it.
        let own = frames.join("tv-0a.sock");
        assert!(!in_frame_dir(own.to_str().unwrap(), None));
        assert!(in_frame_dir(own.to_str().unwrap(), Some(&frames)));
        let link = base.join("link");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&frames, &link).unwrap();
        assert!(in_frame_dir(own.to_str().unwrap(), Some(&link)));
        assert!(!in_frame_dir(planted.join("frames").join("tv-0a.sock").to_str().unwrap(), Some(&frames)));
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn decodes_the_path() {
        assert_eq!(percent_decode("%2Ftmp%2Ftv-ab.sock").unwrap(), "/tmp/tv-ab.sock");
        assert_eq!(percent_decode("%5C%5C.%5Cpipe%5Ctv-ab").unwrap(), r"\\.\pipe\tv-ab");
        assert!(percent_decode("%zz").is_none());
        assert!(percent_decode("%2").is_none());
    }

    #[test]
    fn answers_unknown_names_with_404() {
        let s = Streams::default();
        assert_eq!(respond(&s, "/%2Fetc%2Fpasswd", None, WAIT).0, 404);
        assert_eq!(respond(&s, "/%2Ftmp%2Ftv-dead.sock", None, WAIT).0, 404);
    }

    #[cfg(unix)]
    #[test]
    fn serves_the_newest_frame_and_waits_for_the_next() {
        use std::io::Write;
        use std::os::unix::net::UnixListener;
        let dir = std::env::temp_dir().join(format!("tackyvideo-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("tv-00ff.sock");
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let writer = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            for chunk in rx {
                conn.write_all(&chunk).unwrap();
            }
        });
        let streams = Streams::under(Some(dir.clone()));
        let name = path.to_str().unwrap().to_owned();
        let encoded = name.replace('/', "%2F");
        // Nothing yet: 204 after the wait.
        assert_eq!(respond(&streams, &format!("/{encoded}"), Some("after=0"), Duration::from_millis(50)).0, 204);
        // A longer header from a newer writer is cut to the 40 known bytes.
        tx.send(frame(4, 2, 7, 48)).unwrap();
        let (status, body, seq) = respond(&streams, &format!("/{encoded}"), Some("after=0"), Duration::from_secs(2));
        assert_eq!((status, seq), (200, 1));
        assert_eq!(body.len(), 40 + 8 + 2 + 2);
        assert_eq!(u16_at(&body, 6), 40);
        assert!(body[40..].iter().all(|&b| b == 7));
        // Already seen: nothing newer.
        assert_eq!(respond(&streams, &format!("/{encoded}"), Some("after=1"), Duration::from_millis(50)).0, 204);
        // The next one arrives while the request waits.
        let t = std::thread::spawn({
            let tx = tx.clone();
            move || {
                std::thread::sleep(Duration::from_millis(30));
                tx.send(frame(4, 2, 9, 40)).unwrap();
            }
        });
        let (status, body, seq) = respond(&streams, &format!("/{encoded}"), Some("after=1"), Duration::from_secs(2));
        t.join().unwrap();
        assert_eq!((status, seq), (200, 2));
        assert!(body[40..].iter().all(|&b| b == 9));
        // The stream ends: gone.
        drop(tx);
        writer.join().unwrap();
        let mut gone = 0;
        for _ in 0..50 {
            if respond(&streams, &format!("/{encoded}"), Some("after=2"), Duration::from_millis(20)).0 == 404 {
                gone += 1;
                break;
            }
        }
        assert_eq!(gone, 1);
        let _ = std::fs::remove_file(&path);
    }
}
