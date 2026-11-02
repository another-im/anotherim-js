//! The plain-`std` half of raising a window with a startup token
//! (`activation.rs` is the GTK half; linux-5, 2026-11-02): which token a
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
