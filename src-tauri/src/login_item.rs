//! Open at Login on macOS (macos-11): the app registered as its own login
//! item through `SMAppService.mainAppService` (macOS 13 and later), the
//! same "Start with the system" setting Linux's XDG autostart entry is
//! (background.rs). Without push on a Mac the app has to run to receive
//! anything, and every start after a reboot was the person's to remember.
//!
//! A login item gets no arguments, so the `--background` that hides an
//! autostarted Linux window is not there: the start is told by its Apple
//! Event instead, the `oapp` event whose `keyAEPropData` says
//! `keyAELaunchedAsLogInItem`, read while the launch is handled (the app's
//! setup). The calls themselves are background.rs's; this is the plain-std
//! half, tested alone under `make test-shell`.

/// `kAEOpenApplication`, the event a launch sends: 'oapp'.
pub const OPEN_APPLICATION: u32 = u32::from_be_bytes(*b"oapp");
/// `keyAEPropData`: 'prdt'.
pub const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
/// `keyAELaunchedAsLogInItem`: 'lgit'.
pub const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");

/// Whether the launch's Apple Event (its id, and its `keyAEPropData`
/// parameter's enum code when it has one) says the system started the app
/// as a login item.
pub fn launched_as_login_item(event_id: Option<u32>, prop: Option<u32>) -> bool {
    event_id == Some(OPEN_APPLICATION) && prop == Some(LAUNCHED_AS_LOGIN_ITEM)
}

/// `SMAppServiceStatus`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    NotRegistered,
    Enabled,
    /// Registered, waiting for the person's approval in System Settings,
    /// General, Login Items.
    RequiresApproval,
    NotFound,
}

impl Status {
    pub fn from_raw(raw: isize) -> Self {
        match raw {
            1 => Self::Enabled,
            2 => Self::RequiresApproval,
            3 => Self::NotFound,
            _ => Self::NotRegistered,
        }
    }
}

/// What turning the setting on or off asks of SMAppService now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Nothing,
    Register,
    Unregister,
    /// Registered already, the person has not approved it: System
    /// Settings' Login Items is opened for them.
    OpenSettings,
}

pub fn step(on: bool, now: Status) -> Step {
    match (on, now) {
        (true, Status::Enabled) | (false, Status::NotRegistered | Status::NotFound) => Step::Nothing,
        (true, Status::RequiresApproval) => Step::OpenSettings,
        (true, _) => Step::Register,
        (false, _) => Step::Unregister,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_four_char_codes_are_apples() {
        assert_eq!(OPEN_APPLICATION, 0x6F61_7070);
        assert_eq!(PROP_DATA, 0x7072_6474);
        assert_eq!(LAUNCHED_AS_LOGIN_ITEM, 0x6C67_6974);
    }

    #[test]
    fn only_an_open_marked_as_a_login_item_is_one() {
        assert!(launched_as_login_item(Some(OPEN_APPLICATION), Some(LAUNCHED_AS_LOGIN_ITEM)));
        assert!(!launched_as_login_item(Some(OPEN_APPLICATION), None), "a launch from the Finder or the Dock");
        assert!(!launched_as_login_item(Some(u32::from_be_bytes(*b"odoc")), Some(LAUNCHED_AS_LOGIN_ITEM)));
        assert!(!launched_as_login_item(None, None), "no event at all");
    }

    #[test]
    fn the_setting_asks_only_what_is_missing() {
        assert_eq!(Status::from_raw(0), Status::NotRegistered);
        assert_eq!(Status::from_raw(1), Status::Enabled);
        assert_eq!(Status::from_raw(2), Status::RequiresApproval);
        assert_eq!(Status::from_raw(3), Status::NotFound);
        assert_eq!(Status::from_raw(9), Status::NotRegistered);
        assert_eq!(step(true, Status::NotRegistered), Step::Register);
        assert_eq!(step(true, Status::NotFound), Step::Register);
        assert_eq!(step(true, Status::Enabled), Step::Nothing);
        assert_eq!(step(true, Status::RequiresApproval), Step::OpenSettings);
        assert_eq!(step(false, Status::Enabled), Step::Unregister);
        assert_eq!(step(false, Status::RequiresApproval), Step::Unregister);
        assert_eq!(step(false, Status::NotRegistered), Step::Nothing);
    }
}
