//! macOS's menu bar and Dock menu. Tauri's default menu bar was
//! English whatever the page's language, had no Settings… (Cmd+,), and a
//! right click on the Dock icon offered nothing of the app's own.
//!
//! - The menu bar: the app menu (About, Settings… Cmd+,, Services, Hide,
//!   Hide Others, Show All, Quit), Edit (AppKit's own items, which the
//!   webview's text fields answer), View (Enter Full Screen) and Window
//!   (Minimize, Zoom, New Window, Close Window, and AppKit's list of the
//!   app's windows). Made at start in English and again in the page's
//!   language when the page says its words (`tray_labels`, `menu`).
//! - The Dock menu: New Window and Settings…, through
//!   `applicationDockMenu:`, which the app's delegate (tao's) is given here,
//!   since neither tao nor Tauri offers one.
//!
//! Settings… and New Window are the page's to carry out: the main window's
//! page hears `app-menu://pick` with `{what}` (`tray_logic::AppMenuPick`)
//! and opens its Settings or another window on the account in front, as
//! its own menus do; for Settings… the main window comes up first. The
//! words and the ids are `tray_logic`'s, tested there. Nothing here runs
//! off macOS, where the windows have no menu bar of the app's.

use std::collections::BTreeMap;

use tauri::AppHandle;

/// A pick of the app's own menus, to the main window's page: `{what}`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const PICK_EVENT: &str = "app-menu://pick";

/// The menu bar and the Dock menu, in English until the page says its words.
pub fn setup(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let words = BTreeMap::new();
        if let Err(err) = set_menu_bar(app, &words) {
            eprintln!("anotherim: the menu bar could not be made: {err}");
        }
        app.on_menu_event(|app, event| {
            if event.id().as_ref() == crate::tray_logic::ID_APP_QUIT {
                crate::tray::quit(app);
            }
            if let Some(pick) = crate::tray_logic::app_menu_pick(event.id().as_ref()) {
                picked(app, pick);
            }
        });
        dock::install(app, &words);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// The page's words for the menus: both made again in them.
pub fn relabel(app: &AppHandle, words: &BTreeMap<String, String>) {
    #[cfg(target_os = "macos")]
    {
        if let Err(err) = set_menu_bar(app, words) {
            eprintln!("anotherim: the menu bar could not be relabelled: {err}");
        }
        dock::relabel(app, words);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, words);
}

/// A pick of Settings… or New Window: to the main window's page, which
/// carries it out; Settings… brings that window up first, as its pane
/// opens there.
#[cfg(target_os = "macos")]
fn picked(app: &AppHandle, pick: crate::tray_logic::AppMenuPick) {
    use tauri::{Emitter, Manager};
    if pick == crate::tray_logic::AppMenuPick::Settings {
        if let Some(w) = app.get_webview_window(crate::page_windows::MAIN) {
            crate::app::bring_up(&w);
            crate::tray::refresh_as(app, true);
        }
    }
    let _ = app.emit_to(crate::page_windows::MAIN, PICK_EVENT, serde_json::json!({ "what": pick.as_str() }));
}

/// The menu bar in `words` (`tray_logic::menu_word`).
#[cfg(target_os = "macos")]
fn set_menu_bar(app: &AppHandle, words: &BTreeMap<String, String>) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};

    let w = |key: &str| crate::tray_logic::menu_word(words, key);
    let info = app.package_info();
    let about = AboutMetadata { name: Some(info.name.clone()), version: Some(info.version.to_string()), ..Default::default() };
    let sep = || PredefinedMenuItem::separator(app);

    let settings = MenuItem::with_id(app, crate::tray_logic::ID_APP_SETTINGS, w("settings"), true, Some("Cmd+,"))?;
    let app_menu = Submenu::with_items(
        app,
        info.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, Some(&w("about")), Some(about))?,
            &sep()?,
            &settings,
            &sep()?,
            &PredefinedMenuItem::services(app, Some(&w("services")))?,
            &sep()?,
            &PredefinedMenuItem::hide(app, Some(&w("hide")))?,
            &PredefinedMenuItem::hide_others(app, Some(&w("hide_others")))?,
            &PredefinedMenuItem::show_all(app, Some(&w("show_all")))?,
            &sep()?,
            // Not AppKit's own Quit, which ends the app before the pages
            // have written their drafts (tray.rs `quit`).
            &MenuItem::with_id(app, crate::tray_logic::ID_APP_QUIT, w("quit"), true, Some("Cmd+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        w("edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(&w("undo")))?,
            &PredefinedMenuItem::redo(app, Some(&w("redo")))?,
            &sep()?,
            &PredefinedMenuItem::cut(app, Some(&w("cut")))?,
            &PredefinedMenuItem::copy(app, Some(&w("copy")))?,
            &PredefinedMenuItem::paste(app, Some(&w("paste")))?,
            &PredefinedMenuItem::select_all(app, Some(&w("select_all")))?,
        ],
    )?;
    let view = Submenu::with_items(app, w("view"), true, &[&PredefinedMenuItem::fullscreen(app, Some(&w("full_screen")))?])?;
    // New Window has no key of its own here: the page's Cmd+N
    // (views/account-menu.ts) is the shortcut, and a key equivalent would
    // take the key before the page sees it.
    let new_window = MenuItem::with_id(app, crate::tray_logic::ID_APP_NEW_WINDOW, w("new_window"), true, None::<&str>)?;
    let window = Submenu::with_items(
        app,
        w("window"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(&w("minimize")))?,
            &PredefinedMenuItem::maximize(app, Some(&w("zoom")))?,
            &sep()?,
            &new_window,
            &sep()?,
            &PredefinedMenuItem::close_window(app, Some(&w("close_window")))?,
        ],
    )?;
    let menu = Menu::with_items(app, &[&app_menu, &edit, &view, &window])?;
    app.set_menu(menu)?;
    // AppKit lists the app's windows under it, and adds its own items.
    window.set_as_windows_menu_for_nsapp()?;
    Ok(())
}

/// The Dock menu: `applicationDockMenu:` added to the class of the app's
/// delegate (tao's), answering a menu kept on the main thread, whose items
/// call two more methods added beside it.
#[cfg(target_os = "macos")]
mod dock {
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::sync::OnceLock;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{MainThreadMarker, sel};
    use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
    use objc2_foundation::NSString;
    use tauri::AppHandle;

    use crate::tray_logic::AppMenuPick;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    thread_local! {
        /// The menu the Dock is handed, made on the main thread and kept there.
        static MENU: RefCell<Option<Retained<NSMenu>>> = const { RefCell::new(None) };
    }

    unsafe extern "C-unwind" fn dock_menu(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> *mut NSMenu {
        // Not retained for the caller (no method family): the menu stays
        // alive in MENU, which only the main thread touches.
        MENU.with(|m| m.borrow().as_ref().map_or(std::ptr::null_mut(), |m| Retained::as_ptr(m).cast_mut()))
    }

    unsafe extern "C-unwind" fn dock_new_window(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) {
        if let Some(app) = APP.get() {
            super::picked(app, AppMenuPick::NewWindow);
        }
    }

    unsafe extern "C-unwind" fn dock_settings(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) {
        if let Some(app) = APP.get() {
            super::picked(app, AppMenuPick::Settings);
        }
    }

    /// Give the app's delegate the Dock menu. Called from setup, on the
    /// main thread, once tao has made and set its delegate.
    pub(super) fn install(app: &AppHandle, words: &BTreeMap<String, String>) {
        let _ = APP.set(app.clone());
        let Some(mtm) = MainThreadMarker::new() else { return };
        let ns_app = NSApplication::sharedApplication(mtm);
        let Some(delegate) = ns_app.delegate() else {
            eprintln!("anotherim: no app delegate, so no Dock menu");
            return;
        };
        let object: &AnyObject = delegate.as_ref();
        let class: &AnyClass = object.class();
        type Method = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject);
        // SAFETY: each function has the signature its type encoding says
        // (an object or nothing back; self, _cmd, the sender), and the
        // class is the delegate's, registered; class_addMethod leaves a
        // method the class already has alone.
        unsafe {
            let menu_imp: Imp = std::mem::transmute::<unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut NSMenu, Imp>(dock_menu);
            let new_imp: Imp = std::mem::transmute::<Method, Imp>(dock_new_window);
            let settings_imp: Imp = std::mem::transmute::<Method, Imp>(dock_settings);
            let cls = class as *const AnyClass as *mut AnyClass;
            objc2::ffi::class_addMethod(cls, sel!(applicationDockMenu:), menu_imp, c"@@:@".as_ptr());
            objc2::ffi::class_addMethod(cls, sel!(anotherimDockNewWindow:), new_imp, c"v@:@".as_ptr());
            objc2::ffi::class_addMethod(cls, sel!(anotherimDockSettings:), settings_imp, c"v@:@".as_ptr());
        }
        build(mtm, object, words);
        // Set again, so AppKit asks the delegate anew what it answers to.
        ns_app.setDelegate(Some(&delegate));
    }

    /// The Dock menu made again in the page's words, on the main thread.
    pub(super) fn relabel(app: &AppHandle, words: &BTreeMap<String, String>) {
        let words = words.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else { return };
            let ns_app = NSApplication::sharedApplication(mtm);
            let Some(delegate) = ns_app.delegate() else { return };
            build(mtm, delegate.as_ref(), &words);
        });
    }

    fn build(mtm: MainThreadMarker, target: &AnyObject, words: &BTreeMap<String, String>) {
        let menu = NSMenu::new(mtm);
        for (key, action) in [("new_window", sel!(anotherimDockNewWindow:)), ("settings", sel!(anotherimDockSettings:))] {
            let title = NSString::from_str(&crate::tray_logic::menu_word(words, key));
            // SAFETY: a fresh item with a title, an action the delegate
            // answers (added in `install`) and no key equivalent; its
            // target is the delegate, which lives as long as the app.
            let item = unsafe { NSMenuItem::initWithTitle_action_keyEquivalent(mtm.alloc(), &title, Some(action), &NSString::from_str("")) };
            unsafe { item.setTarget(Some(target)) };
            menu.addItem(&item);
        }
        MENU.with(|m| *m.borrow_mut() = Some(menu));
    }
}
