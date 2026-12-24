//! The plain-`std` half of raising a window with a startup token
//! (`activation.rs` is the GTK half): which token a
//! second launch carries, how it travels to the instance already running,
//! and the X11 time inside one. `make test-shell` compiles this file alone.
//!
//! GNOME and KDE on Wayland give a window the focus only with an
//! xdg-activation token: a notice's click brings one (the notification
//! server's `ActivationToken` signal, just before `ActionInvoked`), a launch
//! from the dock or a file manager brings one in `XDG_ACTIVATION_TOKEN`
//! (X11's startup notification: `DESKTOP_STARTUP_ID`). A second launch ends
//! in the instance already running (tauri-plugin-single-instance), which is
//! handed only the second one's arguments and directory; so the second one
//! adds its token to the arguments as `--activation-token=<token>`, over the
//! plug-in's own D-Bus method, and the first raises its window with it.

/// The argument a second launch adds for the instance already running.
pub const TOKEN_ARG: &str = "--activation-token=";

/// Longer than any token a desktop makes (GNOME's are a path and a time,
/// KDE's a UUID); anything past it is not one.
const MAX_TOKEN: usize = 512;

/// Whether `t` can be a token: printable ASCII, no spaces, bounded.
fn is_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= MAX_TOKEN && t.bytes().all(|b| b.is_ascii_graphic())
}

/// The token this process was launched with: Wayland's, else X11's.
pub fn startup_token(xdg_activation: Option<&str>, desktop_startup_id: Option<&str>) -> Option<String> {
    [xdg_activation, desktop_startup_id].into_iter().flatten().map(str::trim).find(|t| is_token(t)).map(str::to_owned)
}

/// The token a second launch added to its arguments, if any.
pub fn token_in<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .filter_map(|a| a.as_ref().strip_prefix(TOKEN_ARG).map(str::to_owned))
        .filter(|t| is_token(t))
        .last()
}

/// The time an X11 startup id carries (`…_TIME<ms>`), for
/// `gtk_window_present_with_time`; none without one.
pub fn x11_time(startup_id: &str) -> Option<u32> {
    let at = startup_id.rfind("_TIME")?;
    startup_id[at + "_TIME".len()..].parse().ok()
}

/// tauri-plugin-single-instance's bus name and object path on Linux for
/// the app `identifier` (its `init`, without the `semver` feature).
pub fn single_instance_bus(identifier: &str) -> (String, String) {
    let name = format!("{identifier}.SingleInstance");
    let mut path = name.replace('.', "/").replace('-', "_");
    if !path.starts_with('/') {
        path.insert(0, '/');
    }
    (name, path)
}

/// Who makes the whole app, once: the start itself, or a push start's
/// notice or second launch. On Windows a second launch is heard while the
/// start is still making its window (WebView2 is made in a message loop of
/// its own, on the main thread), so the start takes the making before the
/// window: taken after it, both made one, with two windows and two icons.
#[derive(Debug, Default)]
pub struct Making {
    taken: std::sync::atomic::AtomicBool,
    launched: std::sync::atomic::AtomicBool,
}

impl Making {
    pub const fn new() -> Self {
        Making { taken: std::sync::atomic::AtomicBool::new(false), launched: std::sync::atomic::AtomicBool::new(false) }
    }

    /// Whether the caller is the one to make the app.
    pub fn take(&self) -> bool {
        !self.taken.swap(true, std::sync::atomic::Ordering::SeqCst)
    }

    /// Whether the app is made, or being made.
    pub fn taken(&self) -> bool {
        self.taken.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Launched again with the window still being made.
    pub fn launched_early(&self) {
        self.launched.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    /// Whether a start asked to be hidden stays so: not once the app was
    /// launched again meanwhile.
    pub fn stays_hidden(&self, asked: bool) -> bool {
        asked && !self.launched.swap(false, std::sync::atomic::Ordering::SeqCst)
    }
}

/// What a second launch does in the instance already running.
#[derive(Debug, PartialEq, Eq)]
pub enum SecondLaunch {
    /// Make the app if it is not (a push start), then bring its window up.
    BringUp,
    /// A push start asked for a hidden start (`--background`, the session's
    /// autostart): the app made with its window hidden, nothing focused.
    MakeHidden,
    /// A hidden start asked of an app already made: nothing shown.
    Nothing,
}

/// The second launch's `argv` (the program first), the flag of a hidden
/// start (autostart_entry.rs's `BACKGROUND_FLAG`), and whether the whole app
/// is made already (app.rs's `RISEN`).
pub fn second_launch<I, S>(argv: I, background_flag: &str, risen: bool) -> SecondLaunch
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let hidden = argv.into_iter().skip(1).any(|a| a.as_ref() == background_flag);
    match (hidden, risen) {
        (false, _) => SecondLaunch::BringUp,
        (true, false) => SecondLaunch::MakeHidden,
        (true, true) => SecondLaunch::Nothing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_launch_during_the_start_makes_no_second_app() {
        let m = Making::new();
        assert!(m.take(), "the start makes the app");
        // The nested message loop hears the second launch here.
        assert_eq!(second_launch(["anotherim"], "--background", m.taken()), SecondLaunch::BringUp);
        assert!(!m.take(), "and the launch does not");
        m.launched_early();
        assert!(!m.stays_hidden(true), "a hidden start launched again shows its window");
        assert!(m.stays_hidden(true), "once");
        // A push start makes nothing: the launch does, once.
        let push = Making::new();
        assert_eq!(second_launch(["anotherim", "--background"], "--background", push.taken()), SecondLaunch::MakeHidden);
        assert!(push.take() && !push.take());
        assert!(!push.stays_hidden(false));
    }

    #[test]
    fn the_wayland_token_comes_first_then_x11s() {
        assert_eq!(startup_token(Some("abc"), Some("x_TIME5")).as_deref(), Some("abc"));
        assert_eq!(startup_token(None, Some("x_TIME5")).as_deref(), Some("x_TIME5"));
        assert_eq!(startup_token(Some(""), Some("x_TIME5")).as_deref(), Some("x_TIME5"));
        assert_eq!(startup_token(None, None), None);
    }

    #[test]
    fn a_token_is_printable_and_bounded() {
        assert_eq!(startup_token(Some("a b"), None), None);
        assert_eq!(startup_token(Some("a\nb"), None), None);
        assert_eq!(startup_token(Some(&"a".repeat(MAX_TOKEN + 1)), None), None);
        assert!(startup_token(Some(&"a".repeat(MAX_TOKEN)), None).is_some());
    }

    #[test]
    fn the_second_launchs_token_is_found_among_its_arguments() {
        let args = ["/usr/bin/anotherim", "xmpp:ann@example.org", "--activation-token=gnome-shell/Files/1234-5-host_TIME77"];
        assert_eq!(token_in(args).as_deref(), Some("gnome-shell/Files/1234-5-host_TIME77"));
        assert_eq!(token_in(["/usr/bin/anotherim"]), None);
        assert_eq!(token_in(["--activation-token="]), None);
        assert_eq!(token_in(["--activation-token=a", "--activation-token=b"]).as_deref(), Some("b"));
    }

    #[test]
    fn an_x11_startup_id_carries_its_time() {
        assert_eq!(x11_time("nautilus-123-host-anotherim-0_TIME4242"), Some(4242));
        assert_eq!(x11_time("abc"), None);
        assert_eq!(x11_time("abc_TIMEx"), None);
    }

    #[test]
    fn the_plugins_bus_name_and_path() {
        let (name, path) = single_instance_bus("im.another.messenger");
        assert_eq!(name, "im.another.messenger.SingleInstance");
        assert_eq!(path, "/im/another/messenger/SingleInstance");
        assert_eq!(single_instance_bus("a-b.c").1, "/a_b/c/SingleInstance");
    }

    #[test]
    fn a_second_launch_in_the_background_shows_nothing() {
        let plain = ["/usr/bin/anotherim", "--activation-token=t"];
        let hidden = ["/usr/bin/anotherim", "--background", "--activation-token=t"];
        assert_eq!(second_launch(plain, "--background", false), SecondLaunch::BringUp);
        assert_eq!(second_launch(plain, "--background", true), SecondLaunch::BringUp);
        assert_eq!(second_launch(hidden, "--background", false), SecondLaunch::MakeHidden, "a push start made hidden");
        assert_eq!(second_launch(hidden, "--background", true), SecondLaunch::Nothing, "an app in the tray stays there");
        assert_eq!(second_launch(["--background"], "--background", true), SecondLaunch::BringUp, "the program's own name is not a flag");
    }
}
