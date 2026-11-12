//! No webview asks a third party about what it loads (the egress audit of
//! 2026-11-12, L2 and L3). Every webview of the app shows its own page
//! only (navigation.rs), and links open in the system browser, so the
//! engines' reputation lookups would only ever tell Microsoft or Apple's
//! list provider that the app is in use:
//!
//! - **Windows**: WebView2's SmartScreen reputation check
//!   (`ICoreWebView2Settings8::IsReputationCheckingRequired`) off on each
//!   webview. wry already starts WebView2 with
//!   `--disable-features=msSmartScreenProtection` (its default browser
//!   arguments, which the app keeps by setting none of its own), so the
//!   first load is covered before the setting lands; the setting holds
//!   whatever a WebView2 update does with that feature name.
//! - **macOS**: WKWebView's fraudulent-website warning
//!   (`WKPreferences.fraudulentWebsiteWarningEnabled`, Safe Browsing lists)
//!   off on each webview's preferences.
//!
//! Run from a plugin's `on_webview_ready` (app.rs), so the main window,
//! the call, console and page windows all get it. Android's WebView is the
//! manifest's (`android.webkit.WebView.EnableSafeBrowsing`); WebKitGTK has
//! no such lookup.

/// The lookups off on `webview`, said on stderr where it failed.
#[cfg(target_os = "windows")]
pub(crate) fn apply<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    let label = webview.label().to_owned();
    let done = webview.with_webview(move |wv| {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings8;
        use windows::core::Interface;
        // SAFETY: wry's own controller for this webview, on the thread that
        // made it, where with_webview runs the closure; a runtime before
        // Settings8 (WebView2 before 1.0.1293) fails the cast, said below.
        let set = unsafe {
            wv.controller()
                .CoreWebView2()
                .and_then(|core| core.Settings())
                .and_then(|s| s.cast::<ICoreWebView2Settings8>())
                .and_then(|s| s.SetIsReputationCheckingRequired(false))
        };
        if let Err(err) = set {
            eprintln!("anotherim: {label}: SmartScreen's reputation check left on: {err}");
        }
    });
    if let Err(err) = done {
        eprintln!("anotherim: SmartScreen's reputation check left on, the webview was not reached: {err}");
    }
}

/// The lookups off on `webview`, said on stderr where it failed.
#[cfg(target_os = "macos")]
pub(crate) fn apply<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    let label = webview.label().to_owned();
    let done = webview.with_webview(move |wv| {
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, Bool};
        use objc2::{msg_send, sel};
        // SAFETY: wry's WKWebView for this webview, alive for the call, on
        // the main thread, where with_webview runs the closure. Its
        // configuration is a copy that shares the view's WKPreferences, so
        // a preference set on it reaches the view; the selector is asked
        // for first (macOS 10.15 and later have it).
        unsafe {
            let Some(view) = (wv.inner() as *mut AnyObject).as_ref() else { return };
            let config: Option<Retained<AnyObject>> = msg_send![view, configuration];
            let prefs: Option<Retained<AnyObject>> = match &config {
                Some(c) => msg_send![&**c, preferences],
                None => None,
            };
            let Some(prefs) = prefs else {
                eprintln!("anotherim: {label}: the webview has no preferences, its fraudulent-website warning left on");
                return;
            };
            let has: Bool = msg_send![&*prefs, respondsToSelector: sel!(setFraudulentWebsiteWarningEnabled:)];
            if !has.as_bool() {
                return;
            }
            let _: () = msg_send![&*prefs, setFraudulentWebsiteWarningEnabled: Bool::NO];
        }
    });
    if let Err(err) = done {
        eprintln!("anotherim: the fraudulent-website warning left on, the webview was not reached: {err}");
    }
}

/// Nothing to turn off: WebKitGTK makes no such lookup, and Android's
/// WebView takes its switches from the manifest.
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(crate) fn apply<R: tauri::Runtime>(_webview: &tauri::Webview<R>) {}
