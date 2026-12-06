//! SIGTERM, SIGINT and SIGHUP end the app as Quit does: every account's
//! stream closed (`</stream:stream>`, the stream-management session ended
//! rather than left to resume) and the store closed, then the process
//! exits (interop#88).
//!
//! Without this the signal's default action ended the process on the spot:
//! no `RunEvent::Exit`, no `tacky_destroy`, so the server kept the
//! hibernated XEP-0198 session for its resumption window (some 300 s) and
//! the other devices saw the account online all that time. That is what a
//! logout or a shutdown did to the app (systemd stops the session's
//! processes with SIGTERM), and so did `systemctl --user stop` and `kill`.
//!
//! The handler only writes the signal's number into a pipe; a thread of
//! its own reads it and has the work done (`app::quit_on_signal`): the
//! backend stopped with a short bound (`app::SIGNAL_WAIT_MS`), so a logout
//! is not held up by a slow server, then the app's own exit on the main
//! thread. A second signal, or no exit within `EXIT_GRACE` of the bound,
//! ends the process by the signal's default action.
//!
//! A signal the process was started with ignored (`nohup` for SIGHUP) stays
//! ignored. Unix desktops only: Android's activity has a lifecycle of its
//! own, and Windows sends a GUI process no signals.

use std::io::Read;
use std::os::fd::IntoRawFd;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Duration;

/// The signals that quit the app.
pub(crate) const SIGNALS: [libc::c_int; 3] = [libc::SIGTERM, libc::SIGINT, libc::SIGHUP];

/// How long after the backend's bound the process may still take to exit
/// before the signal's default action ends it: a main thread that does not
/// come round to the exit (a wedged event loop) keeps no process alive.
const EXIT_GRACE: Duration = Duration::from_secs(3);

/// The pipe's writing end, for the handler; -1 until `install`.
static WRITE_FD: AtomicI32 = AtomicI32::new(-1);

/// The handler: the signal's number into the pipe, nothing else (write(2)
/// is async-signal-safe; errno is kept for the code it interrupted). A full
/// pipe drops the byte: one already waiting does the same work.
extern "C" fn on_signal(sig: libc::c_int) {
    let fd = WRITE_FD.load(Ordering::Relaxed);
    if fd < 0 {
        return;
    }
    let byte = sig as u8;
    keeping_errno(|| {
        // SAFETY: the byte is a local that outlives the call; a bad or full
        // fd only fails the write.
        unsafe { libc::write(fd, (&raw const byte).cast(), 1) };
    });
}

/// `f` with errno put back as it was, where libc says where errno is.
/// Elsewhere `f` alone: write(2) changes errno only when it fails, which
/// takes a pipe whose whole buffer is unread.
fn keeping_errno(f: impl FnOnce()) {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    // SAFETY: this thread's errno, valid for the thread's life.
    let errno = unsafe { libc::__errno_location() };
    #[cfg(any(target_vendor = "apple", target_os = "freebsd", target_os = "dragonfly"))]
    // SAFETY: as above.
    let errno = unsafe { libc::__error() };
    #[cfg(any(target_os = "openbsd", target_os = "netbsd"))]
    // SAFETY: as above.
    let errno = unsafe { libc::__errno() };
    #[cfg(any(target_os = "linux", target_os = "android", target_vendor = "apple", target_os = "freebsd", target_os = "dragonfly", target_os = "openbsd", target_os = "netbsd"))]
    {
        // SAFETY: as above.
        let saved = unsafe { *errno };
        f();
        // SAFETY: as above.
        unsafe { *errno = saved };
    }
    #[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple", target_os = "freebsd", target_os = "dragonfly", target_os = "openbsd", target_os = "netbsd")))]
    f();
}

/// Whether `sig` is ignored now (as the process was started, before `install`).
fn ignored(sig: libc::c_int) -> bool {
    // SAFETY: a null new action only reads the current one into `old`.
    unsafe {
        let mut old: libc::sigaction = std::mem::zeroed();
        libc::sigaction(sig, std::ptr::null(), &mut old) == 0 && old.sa_sigaction == libc::SIG_IGN
    }
}

/// Catch `SIGNALS` (but those the process was started with ignored); the
/// returned end of the pipe reads each one caught as its number. Once per
/// process: a second call replaces the first's pipe.
pub(crate) fn install() -> std::io::Result<UnixStream> {
    let (read, write) = UnixStream::pair()?;
    write.set_nonblocking(true)?;
    let old = WRITE_FD.swap(write.into_raw_fd(), Ordering::SeqCst);
    if old >= 0 {
        // SAFETY: the previous install's writing end, ours and no longer published.
        unsafe { libc::close(old) };
    }
    for sig in SIGNALS {
        if ignored(sig) {
            continue;
        }
        // SAFETY: a plain handler (no SA_SIGINFO) that is async-signal-safe;
        // SA_RESTART, so no other thread's call fails with EINTR for it.
        let set = unsafe {
            let mut sa: libc::sigaction = std::mem::zeroed();
            sa.sa_sigaction = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
            sa.sa_flags = libc::SA_RESTART;
            libc::sigemptyset(&mut sa.sa_mask);
            libc::sigaction(sig, &sa, std::ptr::null_mut())
        };
        if set != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(read)
}

/// The next signal caught, waiting at most `within` (None: for good);
/// None when none came in time or the pipe failed.
pub(crate) fn next(pipe: &mut UnixStream, within: Option<Duration>) -> Option<libc::c_int> {
    pipe.set_read_timeout(within).ok()?;
    let mut byte = [0u8; 1];
    loop {
        match pipe.read(&mut byte) {
            Ok(1) => return Some(libc::c_int::from(byte[0])),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            _ => return None,
        }
    }
}

/// End the process by `sig`'s default action, as if it had not been caught.
fn die_by(sig: libc::c_int) -> ! {
    // SAFETY: the default action back, and the signal raised again.
    unsafe {
        libc::signal(sig, libc::SIG_DFL);
        libc::raise(sig);
    }
    // Not reached for SIGNALS, whose default action ends the process.
    std::process::exit(128 + sig);
}

/// The signal's name, for the line on stderr.
fn name(sig: libc::c_int) -> &'static str {
    match sig {
        libc::SIGTERM => "SIGTERM",
        libc::SIGINT => "SIGINT",
        libc::SIGHUP => "SIGHUP",
        _ => "a signal",
    }
}

/// Catch `SIGNALS` for the app: the first quits it as Quit does, with the
/// backend's stop bounded (`app::quit_on_signal`); a second one, or an exit
/// that does not follow, ends it by the signal's default action.
pub(crate) fn watch(app: tauri::AppHandle) {
    let mut pipe = match install() {
        Ok(pipe) => pipe,
        Err(e) => {
            eprintln!("anotherim: SIGTERM is not caught, a kill leaves the streams open: {e}");
            return;
        }
    };
    let spawned = std::thread::Builder::new().name("quit-signal".into()).spawn(move || {
        let Some(sig) = next(&mut pipe, None) else { return };
        eprintln!("anotherim: {}: closing the accounts' streams and quitting", name(sig));
        let quitting = std::thread::Builder::new().name("quit-on-signal".into()).spawn(move || crate::app::quit_on_signal(&app));
        if quitting.is_err() {
            die_by(sig);
        }
        let bound = Duration::from_millis(u64::from(crate::app::SIGNAL_WAIT_MS)) + EXIT_GRACE;
        let again = next(&mut pipe, Some(bound));
        if again.is_none() {
            eprintln!("anotherim: the app did not exit within {} s of {}; ending it", bound.as_secs(), name(sig));
        }
        die_by(again.unwrap_or(sig));
    });
    if let Err(e) = spawned {
        eprintln!("anotherim: SIGTERM is not caught, a kill leaves the streams open: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One test, since the handlers and the pipe are the process's: each
    /// signal raised reads back as its number, and nothing more comes than
    /// was raised.
    #[test]
    fn a_caught_signal_reads_back_as_its_number() {
        // One the test was started with ignored stays ignored; not raised.
        let caught: Vec<_> = SIGNALS.into_iter().filter(|&sig| !ignored(sig)).collect();
        let mut pipe = install().expect("install");
        for sig in caught {
            // SAFETY: raising a signal whose handler was just installed.
            assert_eq!(unsafe { libc::raise(sig) }, 0);
            assert_eq!(next(&mut pipe, Some(Duration::from_secs(5))), Some(sig), "{}", name(sig));
        }
        assert_eq!(next(&mut pipe, Some(Duration::from_millis(100))), None);
    }
}
