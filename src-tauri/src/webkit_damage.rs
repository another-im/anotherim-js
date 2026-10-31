//! WebKitGTK's damage propagation off, so every frame is drawn whole.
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
//! right. Off, WebKit paints the whole view each frame, as 2.50 and
//! earlier did. A WebKitGTK without the feature API (before 2.42) is left
//! as it is; so is one whose list has none of the two.
//!
//! `ANOTHERIM_WEBKIT_DAMAGE=1` keeps WebKit's default, to compare.
//!
//! The features are read once, when the page's layer tree is first built,
//! so they are turned off as soon as a window's view exists (app.rs
//! page_window_made), before its page has loaded.

use std::ffi::{CStr, c_char, c_void};

/// The variable that keeps WebKit's default.
pub const KEEP_VAR: &str = "ANOTHERIM_WEBKIT_DAMAGE";

/// The features turned off, by WebKit's identifiers.
pub const FEATURES: [&str; 2] = ["PropagateDamagingInformation", "UseDamagingInformationForCompositing"];

/// Whether to turn the features off: unless `ANOTHERIM_WEBKIT_DAMAGE` is
/// set to something other than empty or 0.
pub fn wanted(keep: Option<&str>) -> bool {
    !keep.is_some_and(|v| !v.is_empty() && v != "0")
}

/// Whether a feature of WebKit's list is one of ours.
pub fn targeted(identifier: &str) -> bool {
    FEATURES.contains(&identifier)
}

/// What `apply` did.
#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    /// The WebKitGTK has no feature API (before 2.42); nothing changed.
    NoApi,
    /// The features turned off, by identifier; empty when the list has none of them.
    Off(Vec<String>),
}

/// Turns the features off on `settings`, a `WebKitSettings*`. The feature
/// API is looked up rather than linked, for a WebKitGTK older than 2.42.
///
/// # Safety
/// `settings` is a live `WebKitSettings*`, and this runs on GTK's thread.
pub unsafe fn apply(settings: *mut c_void) -> Applied {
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
            if targeted(&id) {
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
    use super::{Applied, apply, targeted, wanted};

    #[test]
    fn off_unless_kept() {
        assert!(wanted(None));
        assert!(wanted(Some("")), "an empty value is none");
        assert!(wanted(Some("0")));
        assert!(!wanted(Some("1")), "the user keeps WebKit's default");
        assert!(!wanted(Some("yes")));
    }

    #[test]
    fn the_two_damage_features_and_no_other() {
        assert!(targeted("PropagateDamagingInformation"));
        assert!(targeted("UseDamagingInformationForCompositing"));
        assert!(!targeted("UnifyDamagedRegions"), "a refinement of the first, moot with it off");
        assert!(!targeted("AsyncFrameScrollingEnabled"));
        assert!(!targeted(""));
    }

    // Under `make test-shell` alone (rustc, no WebKitGTK linked); the
    // crate's own tests link it, and a null settings must not reach it.
    #[cfg(not(feature = "desktop"))]
    #[test]
    fn without_webkit_nothing_is_touched() {
        // The test binary links no WebKitGTK: the lookup finds no feature
        // API and says so, calling nothing with the null settings.
        // SAFETY: with no API found no pointer is used.
        assert_eq!(unsafe { apply(std::ptr::null_mut()) }, Applied::NoApi);
    }
}
