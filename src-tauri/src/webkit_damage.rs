//! WebKitGTK's damaged-region compositing off, so the compositor draws
//! every frame whole.
//!
//! WebKitGTK 2.52 turned on damage propagation by default (the features
//! `PropagateDamagingInformation` and `UseDamagingInformationForCompositing`,
//! both still "testable", not stable): the page reports the rectangles that
//! changed, and the compositor redraws only those, into a swap chain of
//! two or three buffers. On NVIDIA under Wayland (explicit sync off,
//! nvidia_wayland.rs) the chat header blinked between the chat open and
//! the one before it, the two frames taking turns while the line under
//! the name changed (the user, 2026-10-31: "when the chat header bar is
//! redraws ... it may start blinking with old content"), and before that
//! the typing dots stayed drawn over the status line (b0890d0a): damage
//! applied to one buffer and not the other, the page's own paint being
//! right.
//!
//! Only the second feature is turned off: the compositor then composites
//! whole frames, which is what cured the blink, while the web process
//! still sends only the damaged tiles. With both off (20d53159) WebKit
//! repainted the whole transparent window for a caret's blink or a
//! spinner, 30 % of a core at idle and all of one at full screen on
//! Intel and AMD (the user, 2026-11-02, "lags at full screen").
//!
//! `ANOTHERIM_WEBKIT_DAMAGE=1` keeps WebKit's default, to compare;
//! `ANOTHERIM_WEBKIT_DAMAGE=all` turns both off as 20d53159 did, for a
//! blink that comes back on some driver. A WebKitGTK without the feature
//! API (before 2.42) is left as it is; so is one whose list lacks them.
//!
//! The features are read once, when the page's layer tree is first built,
//! so they are turned off as soon as a window's view exists (app.rs
//! page_window_made), before its page has loaded.

use std::ffi::{CStr, c_char, c_void};

/// The variable that keeps WebKit's default (`1`) or turns both off (`all`).
pub const KEEP_VAR: &str = "ANOTHERIM_WEBKIT_DAMAGE";

/// The feature turned off by default, by WebKit's identifier.
pub const COMPOSITING: [&str; 1] = ["UseDamagingInformationForCompositing"];

/// Both features, turned off under `ANOTHERIM_WEBKIT_DAMAGE=all`.
pub const ALL: [&str; 2] = ["PropagateDamagingInformation", "UseDamagingInformationForCompositing"];

/// The features to turn off for a value of `ANOTHERIM_WEBKIT_DAMAGE`:
/// unset, empty or 0 the compositing one, `all` both, anything else none
/// (WebKit's default kept).
pub fn features(keep: Option<&str>) -> &'static [&'static str] {
    match keep.map(str::trim) {
        None | Some("") | Some("0") => &COMPOSITING,
        Some(v) if v.eq_ignore_ascii_case("all") => &ALL,
        Some(_) => &[],
    }
}

/// Whether a feature of WebKit's list is one of `features`.
pub fn targeted(features: &[&str], identifier: &str) -> bool {
    features.contains(&identifier)
}

/// What `apply` did.
#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    /// The WebKitGTK has no feature API (before 2.42); nothing changed.
    NoApi,
    /// The features turned off, by identifier; empty when the list has none of them.
    Off(Vec<String>),
}

/// Turns `features` off on `settings`, a `WebKitSettings*`. The feature
/// API is looked up rather than linked, for a WebKitGTK older than 2.42.
///
/// # Safety
/// `settings` is a live `WebKitSettings*`, and this runs on GTK's thread.
pub unsafe fn apply(settings: *mut c_void, features: &[&str]) -> Applied {
    unsafe extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }
    type GetAll = unsafe extern "C" fn() -> *mut c_void;
    type ListLength = unsafe extern "C" fn(*mut c_void) -> usize;
    type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
    type ListUnref = unsafe extern "C" fn(*mut c_void);
    type Identifier = unsafe extern "C" fn(*mut c_void) -> *const c_char;
    type SetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void, i32);
    // SAFETY: RTLD_DEFAULT (a null handle on glibc and musl) searches the
    // libraries already loaded, WebKitGTK among them; each symbol, when
    // there, has the signature given (WebKitGTK 2.42's feature API), and
    // the list is ours to unref.
    unsafe {
        let sym = |name: &CStr| dlsym(std::ptr::null_mut(), name.as_ptr());
        let (get_all, length, get, unref, identifier, set) = (
            sym(c"webkit_settings_get_all_features"),
            sym(c"webkit_feature_list_get_length"),
            sym(c"webkit_feature_list_get"),
            sym(c"webkit_feature_list_unref"),
            sym(c"webkit_feature_get_identifier"),
            sym(c"webkit_settings_set_feature_enabled"),
        );
        if [get_all, length, get, unref, identifier, set].iter().any(|p| p.is_null()) {
            return Applied::NoApi;
        }
        let get_all: GetAll = std::mem::transmute(get_all);
        let length: ListLength = std::mem::transmute(length);
        let get: ListGet = std::mem::transmute(get);
        let unref: ListUnref = std::mem::transmute(unref);
        let identifier: Identifier = std::mem::transmute(identifier);
        let set: SetEnabled = std::mem::transmute(set);
        let list = get_all();
        if list.is_null() {
            return Applied::Off(Vec::new());
        }
        let mut off = Vec::new();
        for i in 0..length(list) {
            let feature = get(list, i);
            if feature.is_null() {
                continue;
            }
            let id = identifier(feature);
            if id.is_null() {
                continue;
            }
            let id = CStr::from_ptr(id).to_string_lossy();
            if targeted(features, &id) {
                set(settings, feature, 0);
                off.push(id.into_owned());
            }
        }
        unref(list);
        Applied::Off(off)
    }
}

#[cfg(test)]
mod tests {
    use super::{ALL, COMPOSITING, features, targeted};

    #[test]
    fn compositing_off_unless_told() {
        assert_eq!(features(None), &COMPOSITING);
        assert_eq!(features(Some("")), &COMPOSITING, "an empty value is none");
        assert_eq!(features(Some("0")), &COMPOSITING);
        assert!(features(Some("1")).is_empty(), "the user keeps WebKit's default");
        assert!(features(Some("yes")).is_empty());
        assert_eq!(features(Some("all")), &ALL, "the 20d53159 behaviour back");
        assert_eq!(features(Some("ALL")), &ALL);
    }

    #[test]
    fn propagation_stays_on_by_default() {
        let default = features(None);
        assert!(targeted(default, "UseDamagingInformationForCompositing"));
        assert!(!targeted(default, "PropagateDamagingInformation"), "the web process keeps sending damaged tiles only");
        assert!(!targeted(default, "UnifyDamagedRegions"));
        assert!(!targeted(default, ""));
    }

    #[test]
    fn all_is_the_two_damage_features_and_no_other() {
        assert!(targeted(&ALL, "PropagateDamagingInformation"));
        assert!(targeted(&ALL, "UseDamagingInformationForCompositing"));
        assert!(!targeted(&ALL, "UnifyDamagedRegions"), "a refinement of the first, moot with it off");
        assert!(!targeted(&ALL, "AsyncFrameScrollingEnabled"));
        assert!(!targeted(&ALL, ""));
    }

    // Under `make test-shell` alone (rustc, no WebKitGTK linked); the
    // crate's own tests link it, and a null settings must not reach it.
    #[cfg(not(feature = "desktop"))]
    #[test]
    fn without_webkit_nothing_is_touched() {
        use super::{Applied, apply};
        // The test binary links no WebKitGTK: the lookup finds no feature
        // API and says so, calling nothing with the null settings.
        // SAFETY: with no API found no pointer is used.
        assert_eq!(unsafe { apply(std::ptr::null_mut(), &ALL) }, Applied::NoApi);
    }
}
