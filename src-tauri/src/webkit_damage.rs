//! WebKitGTK's compositor paints whole frames again, while the page still
//! tracks and reports what changed in each frame.
//!
//! WebKitGTK 2.52 turned on damage propagation by default, two features,
//! both still "testable", not stable. `PropagateDamagingInformation` has
//! the page collect the rectangles that changed and hand them on with
//! each frame. The UI process uses them only on GTK4, as the update region
//! of the frame's texture; on GTK3, which the shell runs on, WebKitGTK 2.54's
//! AcceleratedBackingStore queues a redraw of the whole view
//! (gtk_widget_queue_draw) when a frame's fence signals and paints the whole
//! buffer under the widget's clip (gdk_cairo_draw_from_gl), the rectangles
//! unused.
//! `UseDamagingInformationForCompositing` has the compositor itself draw
//! only those rectangles into its swap chain of two or three buffers,
//! scissored, each buffer patched with what changed since it was last
//! used. That second one is where frames went stale: the chat header
//! blinked between the chat open and the one before it, the two buffers
//! taking turns while the line under the name changed (the user,
//! 2026-10-31: "when the chat header bar is redraws ... it may start
//! blinking with old content"), and before that the typing dots stayed
//! drawn over the status line (b0890d0a); seen on NVIDIA under Wayland
//! first and on other drivers too (the user, 2026-11-02).
//!
//! 0.7.20 (20d53159) turned both off, and the window was then redrawn
//! whole for any change -- the reconnect notice's pulsing dot, the
//! catch-up spinner, the composer's caret -- at the frame rate, which on
//! Intel under Wayland showed as a third of a core idle, more while reconnecting or catching up, and a whole core
//! with the window full screen (the user, 2026-11-02). Since then only the
//! compositing one is turned off: the compositor paints each frame
//! whole, as 2.50 and earlier did, so no buffer keeps a stale corner,
//! and the web process keeps tracking the damage and reporting it with
//! each frame. The GTK3 UI process still redraws the view whole for every
//! frame, kept propagation or not: what this keeps is WebKit's own
//! damage path on the web process's side, not a smaller redraw of the
//! window.
//!
//! `ANOTHERIM_WEBKIT_DAMAGE=1` keeps WebKit's default, both on, to
//! compare; `ANOTHERIM_WEBKIT_DAMAGE=0` (or `all`, develop's word for it)
//! turns both off, as 0.7.20 did.
//! A WebKitGTK without the feature API (before 2.42) is left as it is;
//! so is one whose list has none of the two.
//!
//! The web process takes the preferences as they are when its page is
//! made, at the view's first load, which wry issues while the window is
//! built; so they are turned off from an emission hook on GtkWidget's
//! `parent-set`, which wry emits as it packs a new view into its window,
//! before that load (app.rs `DAMAGE_HOOKED`, L-9 of the audit of
//! 2026-11-03). The line on stderr says whether the first view had begun
//! to load when they were set.

use std::ffi::{CStr, c_char, c_void};

/// The variable that picks the features (`off_features`).
pub const KEEP_VAR: &str = "ANOTHERIM_WEBKIT_DAMAGE";

/// The compositor's use of the damage, off by default: the stale frames.
pub const COMPOSITING: &str = "UseDamagingInformationForCompositing";
/// The propagation of the damage to the UI process, kept by default: the
/// web process's damage tracking (the GTK3 UI process redraws the view
/// whole regardless).
pub const PROPAGATION: &str = "PropagateDamagingInformation";

/// Both, by WebKit's identifiers, for `ANOTHERIM_WEBKIT_DAMAGE=0`.
pub const BOTH: [&str; 2] = [COMPOSITING, PROPAGATION];
/// The compositing one alone: the default.
pub const DEFAULT: [&str; 1] = [COMPOSITING];

/// The features to turn off, from `ANOTHERIM_WEBKIT_DAMAGE`: unset or
/// empty, the compositor's use alone; `0` or `all`, both (0.7.20's whole
/// frames everywhere); anything else, none (WebKit's default).
pub fn off_features(keep: Option<&str>) -> &'static [&'static str] {
    match keep.map(str::trim) {
        Some("0") => &BOTH,
        Some(v) if v.eq_ignore_ascii_case("all") => &BOTH,
        Some(v) if !v.is_empty() => &[],
        _ => &DEFAULT,
    }
}

/// Whether a feature of WebKit's list is one of `off`.
pub fn targeted(identifier: &str, off: &[&str]) -> bool {
    off.contains(&identifier)
}

/// What `apply` did.
#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    /// The WebKitGTK has no feature API (before 2.42); nothing changed.
    NoApi,
    /// The features turned off, by identifier; empty when the list has none of them.
    Off(Vec<String>),
}

/// Turns the features `off` off on `settings`, a `WebKitSettings*`. The
/// feature API is looked up rather than linked, for a WebKitGTK older
/// than 2.42.
///
/// # Safety
/// `settings` is a live `WebKitSettings*`, and this runs on GTK's thread.
pub unsafe fn apply(settings: *mut c_void, off: &[&str]) -> Applied {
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
        let mut turned = Vec::new();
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
            if targeted(&id, off) {
                set(settings, feature, 0);
                turned.push(id.into_owned());
            }
        }
        unref(list);
        Applied::Off(turned)
    }
}

#[cfg(test)]
mod tests {
    use super::{Applied, BOTH, COMPOSITING, DEFAULT, PROPAGATION, apply, off_features, targeted};

    #[test]
    fn the_compositing_one_alone_unless_told() {
        assert_eq!(off_features(None), &DEFAULT);
        assert_eq!(off_features(Some("")), &DEFAULT, "an empty value is none");
        assert_eq!(off_features(Some("0")), &BOTH, "0: whole frames everywhere, as 0.7.20");
        assert!(off_features(Some("1")).is_empty(), "the user keeps WebKit's default");
        assert!(off_features(Some("yes")).is_empty());
        assert_eq!(off_features(Some("all")), &BOTH, "develop's word for the same");
        assert_eq!(off_features(Some("ALL")), &BOTH);
    }

    #[test]
    fn the_two_damage_features_and_no_other() {
        assert_eq!(COMPOSITING, "UseDamagingInformationForCompositing");
        assert_eq!(PROPAGATION, "PropagateDamagingInformation");
        assert!(targeted(COMPOSITING, &DEFAULT));
        assert!(!targeted(PROPAGATION, &DEFAULT), "the damage propagation stays");
        assert!(targeted(PROPAGATION, &BOTH));
        assert!(!targeted("UnifyDamagedRegions", &BOTH), "a refinement of the propagation, left to it");
        assert!(!targeted("AsyncFrameScrollingEnabled", &BOTH));
        assert!(!targeted("", &BOTH));
    }

    // Under `make test-shell` alone (rustc, no WebKitGTK linked); the
    // crate's own tests link it, and a null settings must not reach it.
    #[cfg(not(feature = "desktop"))]
    #[test]
    fn without_webkit_nothing_is_touched() {
        // The test binary links no WebKitGTK: the lookup finds no feature
        // API and says so, calling nothing with the null settings.
        // SAFETY: with no API found no pointer is used.
        assert_eq!(unsafe { apply(std::ptr::null_mut(), &BOTH) }, Applied::NoApi);
    }
}
