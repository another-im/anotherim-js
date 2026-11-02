//! The taskbar button's flash for a new message (the shell audit of
//! 2026-11-02, windows-14): as Signal and Telegram do on Windows, a message
//! that puts up a notice while the app's windows are shown but none has the
//! focus flashes the button of the window used last a few times and leaves
//! it lit until that window is brought forward, where the overlay badge
//! (#52) only says how many. Windows only; a quiet notice (sent silently,
//! or a chat the page keeps quiet) does not flash, and nothing flashes for
//! a window hidden to the tray, which has no button. Bringing any page
//! window forward stops it (`app.rs`'s focus event).
//!
//! Plain `std`, tested under `make test-shell`; the calls are notify.rs's
//! `notify_show` (Tauri's `request_user_attention`, FlashWindowEx with
//! FLASHW_TRAY, four times) and app.rs (FLASHW_STOP).

/// One page window as the shell sees it: shown (minimised counts as
/// shown: its button is on the taskbar), and whether it has the focus.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shown {
    pub visible: bool,
    pub focused: bool,
}

/// Whether a notice going up now flashes the taskbar button: not a quiet
/// one, some page window shown, and none of them in front.
pub fn flash_for_notice(windows: &[Shown], silent: bool) -> bool {
    !silent && windows.iter().any(|w| w.visible) && !windows.iter().any(|w| w.focused)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BACK: Shown = Shown { visible: true, focused: false };
    const FRONT: Shown = Shown { visible: true, focused: true };
    const HIDDEN: Shown = Shown { visible: false, focused: false };

    #[test]
    fn a_message_flashes_only_while_the_app_is_shown_but_not_in_front() {
        assert!(flash_for_notice(&[BACK], false));
        assert!(flash_for_notice(&[HIDDEN, BACK], false), "another page window is shown");
        assert!(!flash_for_notice(&[FRONT], false), "the person is looking at it");
        assert!(!flash_for_notice(&[BACK, FRONT], false), "one of the windows is in front");
        assert!(!flash_for_notice(&[HIDDEN], false), "hidden to the tray: no button");
        assert!(!flash_for_notice(&[], false));
    }

    #[test]
    fn a_quiet_notice_never_flashes() {
        assert!(!flash_for_notice(&[BACK], true));
    }
}
