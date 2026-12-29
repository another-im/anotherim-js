//! A closed window's web view is freed, and WebKit's process for its page
//! ends with it. Linux only, for every webview of the app: run from a
//! plugin's `on_webview_ready` (app.rs).
//!
//! wry's IPC handler sits on the view's own `WebKitUserContentManager` and
//! holds the view, which holds the manager: a circle, so a destroyed view was
//! never freed. WebKitGTK ends the web process of a view only once the view is
//! freed, not when it is destroyed, so every call, page, console and app
//! window left one behind until the app quit. The handler is taken off as the
//! view is destroyed, when its page is gone and can send nothing more.
//!
//! wry 0.57.3 holds the view weakly there (tauri-apps/wry#1939): with that
//! version or a later one this file can go; app_tests' `pages_let_go` says
//! whether it may.

/// wry's IPC handler off `webview`'s content manager once the view is destroyed.
pub(crate) fn apply<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    let label = webview.label().to_owned();
    let done = webview.with_webview(|wv| {
        use gtk::prelude::WidgetExt;
        wv.inner().connect_destroy(no_handler);
    });
    if let Err(err) = done {
        eprintln!("anotherim: {label}: its web process will stay after its window, the webview was not reached: {err}");
    }
}

/// Every `script-message-received` handler of `view`'s own manager, off. The
/// manager is the view's alone (wry makes one for each).
fn no_handler(view: &webkit2gtk::WebView) {
    use gtk::glib::gobject_ffi;
    use gtk::glib::translate::ToGlibPtr;
    use webkit2gtk::WebViewExt;
    let Some(manager) = view.user_content_manager() else { return };
    let raw: *mut webkit2gtk::ffi::WebKitUserContentManager = manager.to_glib_none().0;
    // SAFETY: the manager is alive for the call, `manager` holding it, on
    // GTK's thread; the signal is looked up on its class, which its instance
    // keeps loaded, and 0 (no such signal) is left alone.
    unsafe {
        let signal = gobject_ffi::g_signal_lookup(c"script-message-received".as_ptr(), webkit2gtk::ffi::webkit_user_content_manager_get_type());
        if signal != 0 {
            gobject_ffi::g_signal_handlers_disconnect_matched(raw.cast(), gobject_ffi::G_SIGNAL_MATCH_ID, signal, 0, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
        }
    }
}
