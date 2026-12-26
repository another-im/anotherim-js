//! The one opener: an address the page asked for (`links.rs` checks it) or
//! a file the shell saved (`open.rs` checks it), handed to the platform --
//! `open` on macOS, ShellExecuteExW on Windows (`rundll32` without the
//! desktop feature), and on Linux the desktop
//! portal's OpenURI or `xdg-open`. Plain `std` but for the portal, so
//! `make test-shell` compiles this file alone.
//!
//! On Linux the child must not inherit what the AppImage's AppRun set for
//! the bundle: GDK_BACKEND=x11, GTK_PATH,
//! GTK_EXE_PREFIX, GIO_MODULE_DIR, GSETTINGS_SCHEMA_DIR, the GStreamer
//! plug-in paths and the injected bundle, nor the AppImage's working
//! directory, a FUSE mount that goes when the app quits. A browser or a
//! viewer started with those loaded the bundle's modules against the
//! host's GTK, ran on XWayland and held a directory about to vanish. AppRun's
//! first hook (docker/appimage.sh, `anotherim-env.sh`) writes down each of
//! those variables as the session had it before the other hooks change it --
//! `ANOTHERIM_APPRUN_SAVED_<NAME>` for one that was set,
//! `ANOTHERIM_APPRUN_UNSET` listing those that were not -- and `child_env`
//! puts them back for the child; the AppImage runtime's own (`APPDIR`,
//! `APPIMAGE`, `ARGV0`, `OWD`) go, as do the variables this process set for
//! itself (`set_here`: NVIDIA's explicit sync, nvidia_wayland.rs) and a
//! startup token the app itself was launched with. The child starts in the
//! home directory.
//!
//! The portal (`org.freedesktop.portal.OpenURI`) is preferred for an
//! address: it works in and out of the Flatpak, and the desktop picks the
//! handler and, given the activation token (activation.rs), raises it on
//! Wayland. A file goes through the portal only inside the Flatpak, where
//! `xdg-open` is the portal anyway: outside it the portal asks "Open with"
//! for a kind of file it has not seen us open three times, which
//! `xdg-open` never does. Without a portal (a desktop with none, a bus
//! that does not answer) it is `xdg-open` with the clean environment, and
//! the token as `XDG_ACTIVATION_TOKEN`.

// macOS and Windows keep only the command: the environment is Linux's business.
#![cfg_attr(any(target_os = "macos", target_os = "windows"), allow(dead_code))]

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;

/// What is opened.
#[derive(Clone, Copy, Debug)]
pub enum Target<'a> {
    /// An address `links.rs` let through.
    Uri(&'a str),
    /// A file `open.rs` let through.
    File(&'a Path),
}

impl Target<'_> {
    fn as_os_str(&self) -> &OsStr {
        match self {
            Target::Uri(u) => OsStr::new(u),
            Target::File(p) => p.as_os_str(),
        }
    }
}

/// The prefix of a variable AppRun's first hook saved before the bundle's
/// hooks changed it: `ANOTHERIM_APPRUN_SAVED_GDK_BACKEND=wayland`.
pub const SAVED_PREFIX: &str = "ANOTHERIM_APPRUN_SAVED_";
/// The variables AppRun's first hook found unset, space-separated.
pub const UNSET_LIST: &str = "ANOTHERIM_APPRUN_UNSET";

/// What AppRun's hooks set for the bundle (linuxdeploy's gtk and gstreamer
/// plug-ins, our webkit.sh), and what a future hook might: the first hook
/// saves every one of these (docker/appimage.sh; a test holds the two
/// lists together).
pub const APPRUN_VARS: &[&str] = &[
    "GDK_BACKEND",
    "GTK_DATA_PREFIX",
    "GTK_THEME",
    "XDG_DATA_DIRS",
    "GSETTINGS_SCHEMA_DIR",
    "GI_TYPELIB_PATH",
    "GTK_EXE_PREFIX",
    "GTK_PATH",
    "GTK_IM_MODULE_FILE",
    "GDK_PIXBUF_MODULE_FILE",
    "GIO_EXTRA_MODULES",
    "GIO_MODULE_DIR",
    "GTK_MODULES",
    "GNUTLS_SYSTEM_PRIORITY_FILE",
    "GST_REGISTRY_REUSE_PLUGIN_SCANNER",
    "GST_PLUGIN_SYSTEM_PATH_1_0",
    "GST_PLUGIN_PATH_1_0",
    "GST_PLUGIN_SCANNER_1_0",
    "GST_PTP_HELPER_1_0",
    "WEBKIT_INJECTED_BUNDLE_PATH",
    "LD_LIBRARY_PATH",
    "LD_PRELOAD",
];

/// The AppImage runtime's own; another AppImage started with `APPDIR` set
/// takes it for its own (linuxdeploy's gtk hook: `${APPDIR:-…}`).
const RUNTIME_VARS: &[&str] = &["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

/// The startup tokens this process was launched with: used up, and not the
/// child's.
const TOKEN_VARS: &[&str] = &["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"];

/// The variables this process set for itself, which no child should get.
static SET_HERE: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

/// Say that this process set `name` for itself (nvidia_wayland.rs's
/// `__NV_DISABLE_EXPLICIT_SYNC`): an opened program does not inherit it.
pub fn set_here(name: &'static str) {
    if let Ok(mut v) = SET_HERE.lock() {
        if !v.contains(&name) {
            v.push(name);
        }
    }
}

/// One change to the child's environment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    Set(OsString, OsString),
    Remove(OsString),
}

/// The child's environment, as changes to this process's `env`: the
/// session's values back for what AppRun changed, the runtime's variables,
/// the record itself, `set_here` and the used-up startup tokens gone.
pub fn child_env(env: &[(OsString, OsString)], set_here: &[&str]) -> Vec<Change> {
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v);
    let mut out = Vec::new();
    for (name, value) in env {
        let Some(var) = name.to_str().and_then(|n| n.strip_prefix(SAVED_PREFIX)) else { continue };
        if !var.is_empty() {
            out.push(Change::Set(var.into(), value.clone()));
        }
        out.push(Change::Remove(name.clone()));
    }
    if let Some(list) = get(UNSET_LIST) {
        for var in list.to_string_lossy().split_whitespace() {
            out.push(Change::Remove(var.into()));
        }
        out.push(Change::Remove(UNSET_LIST.into()));
    }
    if in_appimage(env) {
        out.extend(RUNTIME_VARS.iter().map(|v| Change::Remove((*v).into())));
    }
    // What a package's wrapper names as the app's launcher (autostart_entry.rs):
    // the app's own business, not a viewer's.
    if get(LAUNCHER_VAR).is_some() {
        out.push(Change::Remove(LAUNCHER_VAR.into()));
    }
    out.extend(set_here.iter().chain(TOKEN_VARS).map(|v| Change::Remove((*v).into())));
    out
}

/// The wrapper's launcher list (autostart_entry::launcher).
const LAUNCHER_VAR: &str = "ANOTHERIM_LAUNCHER";

/// Whether `env` is an AppImage's (the runtime sets `APPIMAGE`).
fn in_appimage(env: &[(OsString, OsString)]) -> bool {
    env.iter().any(|(n, v)| n == "APPIMAGE" && !v.is_empty())
}

/// `xdg-open`'s (Linux) command for `target`, with the clean environment,
/// the home directory and the activation token; the platform's own
/// opener elsewhere.
pub fn command(target: &OsStr, token: Option<&str>) -> Command {
    platform_command(target, token)
}

#[cfg(target_os = "macos")]
fn platform_command(target: &OsStr, _token: Option<&str>) -> Command {
    let mut c = Command::new("open");
    c.arg(target);
    c
}

#[cfg(target_os = "windows")]
fn platform_command(target: &OsStr, _token: Option<&str>) -> Command {
    // Not `cmd /c start`, which reads `&` in a query as a command separator.
    let mut c = Command::new("rundll32");
    c.arg("url.dll,FileProtocolHandler").arg(target);
    c
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn platform_command(target: &OsStr, token: Option<&str>) -> Command {
    let mut c = tool("xdg-open");
    c.arg(target);
    if let Some(t) = token.filter(|t| !t.is_empty()) {
        c.env("XDG_ACTIVATION_TOKEN", t);
    }
    c
}

/// A program of the desktop's, with the session's own environment.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn tool(program: &str) -> Command {
    let mut c = Command::new(program);
    let env: Vec<(OsString, OsString)> = std::env::vars_os().collect();
    let here = SET_HERE.lock().map(|v| v.clone()).unwrap_or_default();
    for change in child_env(&env, &here) {
        match change {
            Change::Set(k, v) => {
                c.env(k, v);
            }
            Change::Remove(k) => {
                c.env_remove(k);
            }
        }
    }
    if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
        c.current_dir(home);
    }
    c
}

/// Open `target`. `token`: an xdg-activation token for the program that
/// opens it (activation.rs; Wayland only). Through the portal where that is
/// the way (see the module's note), on a thread of its own since the
/// portal may have to be started first; else the opener's process, reaped
/// on a thread of its own, since `xdg-open` may wait for the program it
/// started.
pub fn open(target: Target<'_>, token: Option<String>) -> Result<(), String> {
    // Windows: the shell's own ShellExecuteExW (shell_exec_windows.rs), so a
    // failure comes back to the page rather than dying with a rundll32
    // child; a file with the path as the person would write it
    // (open.rs `plain`), its error said as open.rs `windows_error` says it.
    // It waits a quarter of a second at most on this (the main) thread: a
    // handler's slow start goes on without it, its failure to the log.
    #[cfg(all(target_os = "windows", feature = "desktop"))]
    {
        let _ = token;
        match target {
            Target::Uri(url) => crate::shell_exec_windows::open(url).map_err(|code| format!("could not open the link: Windows error {code}")),
            Target::File(file) => {
                let path = file.to_string_lossy();
                let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                crate::shell_exec_windows::open(&crate::open::plain(&path)).map_err(|code| crate::open::windows_error(code, &name))
            }
        }
    }
    #[cfg(not(all(target_os = "windows", feature = "desktop")))]
    {
        #[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
        if portal::wanted(&target) {
            let owned = match target {
                Target::Uri(u) => Owned::Uri(u.to_owned()),
                Target::File(p) => Owned::File(p.to_owned()),
            };
            std::thread::Builder::new()
                .name("opener".into())
                .spawn(move || {
                    let t = owned.target();
                    if let Err(e) = portal::open(&t, token.as_deref()) {
                        eprintln!("anotherim: the portal did not open it ({e}); xdg-open instead");
                        if let Err(e) = spawn(t, token.as_deref()) {
                            eprintln!("anotherim: {e}");
                        }
                    }
                })
                .map_err(|e| format!("could not open it: {e}"))?;
            return Ok(());
        }
        spawn(target, token.as_deref())
    }
}

/// The opener's process for `target`, reaped on a thread.
fn spawn(target: Target<'_>, token: Option<&str>) -> Result<(), String> {
    let what = match target {
        Target::Uri(_) => "the link",
        Target::File(_) => "the file",
    };
    let mut child = command(target.as_os_str(), token).spawn().map_err(|e| format!("could not open {what}: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
enum Owned {
    Uri(String),
    File(std::path::PathBuf),
}

#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
impl Owned {
    fn target(&self) -> Target<'_> {
        match self {
            Owned::Uri(u) => Target::Uri(u),
            Owned::File(p) => Target::File(p),
        }
    }
}

/// `org.freedesktop.portal.OpenURI`, over the process's kept session-bus
/// connection (bus.rs), shared with the rest of the shell: a request whose
/// sender has gone may be dropped by the portal before it has launched
/// anything, and that one lives as long.
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod portal {
    use std::collections::HashMap;
    use std::os::fd::AsFd;

    use zbus::zvariant::{Fd, Value};

    use super::Target;

    const DEST: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const IFACE: &str = "org.freedesktop.portal.OpenURI";

    /// An address always; a file only in the Flatpak (the module's note).
    pub fn wanted(target: &Target<'_>) -> bool {
        match target {
            Target::Uri(_) => true,
            Target::File(_) => std::path::Path::new("/.flatpak-info").exists(),
        }
    }

    pub fn open(target: &Target<'_>, token: Option<&str>) -> Result<(), String> {
        let conn = crate::bus::session()?;
        let mut options: HashMap<&str, Value<'_>> = HashMap::new();
        // OpenURI version 4; an older portal ignores it.
        if let Some(t) = token.filter(|t| !t.is_empty()) {
            options.insert("activation_token", Value::from(t));
        }
        let reply = match target {
            Target::Uri(uri) => conn.call_method(Some(DEST), PATH, Some(IFACE), "OpenURI", &("", *uri, options)),
            Target::File(path) => {
                let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
                conn.call_method(Some(DEST), PATH, Some(IFACE), "OpenFile", &("", Fd::from(file.as_fd()), options))
            }
        };
        reply.map(|_| ()).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        pairs.iter().map(|(k, v)| (OsString::from(k), OsString::from(v))).collect()
    }

    fn set(k: &str, v: &str) -> Change {
        Change::Set(k.into(), v.into())
    }

    fn remove(k: &str) -> Change {
        Change::Remove(k.into())
    }

    #[test]
    fn the_sessions_values_come_back_for_what_apprun_changed() {
        let e = env(&[
            ("GDK_BACKEND", "x11"),
            ("ANOTHERIM_APPRUN_SAVED_GDK_BACKEND", "wayland"),
            ("XDG_DATA_DIRS", "/tmp/.mount_x/usr/share:/usr/share"),
            ("ANOTHERIM_APPRUN_SAVED_XDG_DATA_DIRS", "/usr/share"),
            ("GTK_PATH", "/tmp/.mount_x/usr/lib/gtk-3.0"),
            ("ANOTHERIM_APPRUN_UNSET", "GTK_PATH GIO_EXTRA_MODULES"),
            ("APPIMAGE", "/home/ann/another.AppImage"),
            ("HOME", "/home/ann"),
        ]);
        let c = child_env(&e, &[]);
        assert!(c.contains(&set("GDK_BACKEND", "wayland")));
        assert!(c.contains(&set("XDG_DATA_DIRS", "/usr/share")));
        assert!(c.contains(&remove("GTK_PATH")));
        assert!(c.contains(&remove("GIO_EXTRA_MODULES")));
        // The record itself goes too.
        assert!(c.contains(&remove("ANOTHERIM_APPRUN_SAVED_GDK_BACKEND")));
        assert!(c.contains(&remove("ANOTHERIM_APPRUN_UNSET")));
        // HOME is not touched.
        assert!(!c.iter().any(|x| matches!(x, Change::Set(k, _) | Change::Remove(k) if k == "HOME")));
    }

    #[test]
    fn the_appimage_runtimes_variables_go_and_only_in_an_appimage() {
        let e = env(&[("APPIMAGE", "/a.AppImage"), ("APPDIR", "/tmp/.mount_x"), ("OWD", "/home/ann")]);
        let c = child_env(&e, &[]);
        for v in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] {
            assert!(c.contains(&remove(v)), "{v}");
        }
        let c = child_env(&env(&[("APPDIR", "/somewhere")]), &[]);
        assert!(!c.contains(&remove("APPDIR")), "APPDIR is somebody else's outside an AppImage");
    }

    #[test]
    fn what_this_process_set_and_its_used_up_tokens_are_not_inherited() {
        let e = env(&[("__NV_DISABLE_EXPLICIT_SYNC", "1"), ("XDG_ACTIVATION_TOKEN", "old")]);
        let c = child_env(&e, &["__NV_DISABLE_EXPLICIT_SYNC"]);
        assert!(c.contains(&remove("__NV_DISABLE_EXPLICIT_SYNC")));
        assert!(c.contains(&remove("XDG_ACTIVATION_TOKEN")));
        assert!(c.contains(&remove("DESKTOP_STARTUP_ID")));
    }

    #[test]
    fn a_plain_session_is_left_as_it_is() {
        let c = child_env(&env(&[("GDK_BACKEND", "wayland"), ("PATH", "/usr/bin")]), &[]);
        assert!(c.iter().all(|x| matches!(x, Change::Remove(k) if TOKEN_VARS.iter().any(|t| k == t))), "{c:?}");
    }

    #[test]
    fn apprun_saves_every_variable_the_opener_restores() {
        let script = include_str!("../../docker/appimage.sh");
        let line = script
            .lines()
            .find(|l| l.trim_start().starts_with("for v in") && l.contains("GTK_PATH"))
            .expect("appimage.sh's env hook lists the variables it saves");
        for v in APPRUN_VARS {
            assert!(line.split_whitespace().any(|w| w.trim_end_matches(';') == *v), "{v} is not saved by AppRun's first hook");
        }
        assert!(script.contains(SAVED_PREFIX) && script.contains(UNSET_LIST));
    }

    #[test]
    fn the_opener_is_the_platforms_own_and_takes_the_target_as_one_argument() {
        let cmd = command(OsStr::new("https://example.com/?a=1&b=2"), None);
        let program = cmd.get_program().to_string_lossy().into_owned();
        assert!(["xdg-open", "open", "rundll32"].contains(&program.as_str()), "{program}");
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args.last().map(String::as_str), Some("https://example.com/?a=1&b=2"));
        let cmd = command(OsStr::new("/tmp/a b&c.pdf"), None);
        assert_eq!(cmd.get_args().last(), Some(OsStr::new("/tmp/a b&c.pdf")));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    #[test]
    fn xdg_open_gets_the_token_and_starts_at_home() {
        let cmd = command(OsStr::new("/home/ann/Downloads/a.pdf"), Some("tok-1"));
        let token = cmd.get_envs().find(|(k, _)| *k == "XDG_ACTIVATION_TOKEN").and_then(|(_, v)| v);
        assert_eq!(token, Some(OsStr::new("tok-1")));
        if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
            assert_eq!(cmd.get_current_dir(), Some(Path::new(&home)));
        }
        let cmd = command(OsStr::new("/a.pdf"), None);
        let token = cmd.get_envs().find(|(k, _)| *k == "XDG_ACTIVATION_TOKEN").map(|(_, v)| v);
        assert_eq!(token, Some(None), "an inherited token is removed, none set");
    }

    #[test]
    fn the_wrappers_launcher_list_is_not_passed_on() {
        let env = vec![(OsString::from("ANOTHERIM_LAUNCHER"), OsString::from("anotherim:/nix/store/x/bin/anotherim"))];
        let c = child_env(&env, &[]);
        assert!(c.iter().any(|x| matches!(x, Change::Remove(k) if k == "ANOTHERIM_LAUNCHER")), "{c:?}");
        assert!(!child_env(&[], &[]).iter().any(|x| matches!(x, Change::Remove(k) if k == "ANOTHERIM_LAUNCHER")));
    }

    #[test]
    fn a_variable_said_set_here_is_said_once() {
        set_here("ANOTHERIM_TEST_VAR");
        set_here("ANOTHERIM_TEST_VAR");
        assert_eq!(SET_HERE.lock().unwrap().iter().filter(|v| **v == "ANOTHERIM_TEST_VAR").count(), 1);
    }
}
