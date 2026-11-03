//! The unread count on the app's launcher (`unread_badge`, called by the page,
//! ui/src/state/unread.ts): the sum the window's title shows, `(N) another.im`.
//!
//! - **Linux**: the `com.canonical.Unity.LauncherEntry.Update` broadcast,
//!   sent here over zbus for every desktop ID this copy may be known by
//!   (`launcher.rs`). Tauri's own `set_badge_count` speaks the same API, but
//!   through libunity, dlopened, and only while a Unity shell owns
//!   `com.canonical.Unity` -- neither of which a dock or a Flatpak runtime
//!   has -- and for `<productName>.desktop` only. A broadcast signal needs no
//!   `--talk-name` in the Flatpak (the proxy filters the calls an app makes
//!   and the broadcasts it receives, not the ones it sends; Telegram's
//!   Flatpak has none for this either). The count is sent when it changes
//!   and again whenever a dock takes `com.canonical.Unity` on the bus, as
//!   libunity does: Dash to Dock and Ubuntu Dock own that name, keep no
//!   counts across a restart, and GNOME restarts them with every unlock of
//!   the screen (extensions are off on the lock screen).
//! - **macOS**: the Dock's label, through Tauri.
//! - **Windows**: the taskbar button's overlay icon (#52), a red disc with
//!   the count drawn in (`overlay_badge.rs`, "99+" past 99), through
//!   `ITaskbarList3::SetOverlayIcon` on the window that asked, cleared at
//!   0. Tauri's `set_badge_count` does nothing there. The taskbar forgets
//!   an overlay when it makes the button again (the window shown after
//!   hiding to the tray, Explorer restarted), so the window is subclassed
//!   once and its last count put back on `TaskbarButtonCreated`.
//! - **Android**: nothing; the launcher counts the app's notices itself.

#[tauri::command]
pub fn unread_badge(window: tauri::WebviewWindow, count: i64) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let _ = &window;
        linux::post(count);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window.set_badge_count((count > 0).then_some(count));
    }
    #[cfg(windows)]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || win::set(&target, count));
    }
    #[cfg(target_os = "android")]
    {
        let _ = (window, count);
    }
}

#[cfg(windows)]
mod win {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};

    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    use windows::Win32::UI::Shell::{DefSubclassProc, ITaskbarList3, RemoveWindowSubclass, SetWindowSubclass, TaskbarList};
    use windows::Win32::Graphics::Gdi::{BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateBitmap, CreateDIBSection, DIB_RGB_COLORS, DeleteObject};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIconIndirect, DestroyIcon, GetSystemMetrics, HICON, ICONINFO, RegisterWindowMessageW, SM_CXSMICON, WM_NCDESTROY,
    };
    use windows::core::{HSTRING, w};

    use crate::overlay_badge;

    /// This module's id among a window's subclasses.
    const SUBCLASS_ID: usize = 0x0BAD_6E52;

    /// The last count per window (its HWND as an integer): what goes back
    /// on when the taskbar makes the window's button again. A window in
    /// here is subclassed.
    fn counts() -> &'static Mutex<HashMap<isize, i64>> {
        static COUNTS: OnceLock<Mutex<HashMap<isize, i64>>> = OnceLock::new();
        COUNTS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// The message Explorer sends a window whose taskbar button it made.
    fn button_created() -> u32 {
        static MSG: OnceLock<u32> = OnceLock::new();
        // SAFETY: a constant, NUL-terminated string.
        *MSG.get_or_init(|| unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) })
    }

    /// On the window's own (the main) thread.
    pub fn set(window: &tauri::WebviewWindow, count: i64) {
        let Ok(handle) = window.hwnd() else { return };
        let hwnd = HWND(handle.0 as *mut c_void);
        let key = hwnd.0 as isize;
        let fresh = match counts().lock() {
            Ok(mut map) => map.insert(key, count).is_none(),
            Err(_) => return,
        };
        if fresh {
            let _ = button_created();
            // SAFETY: the window's own handle, on its thread; the procedure
            // is 'static and only reads its arguments.
            if !unsafe { SetWindowSubclass(hwnd, Some(proc_), SUBCLASS_ID, 0) }.as_bool() {
                eprintln!("anotherim: the window could not be subclassed; its taskbar badge may go when the button is made again");
            }
        }
        if let Err(err) = apply(hwnd, count) {
            eprintln!("anotherim: the taskbar badge: {err}");
        }
    }

    /// Put `count` on the window's taskbar button, or clear it at 0.
    fn apply(hwnd: HWND, count: i64) -> windows::core::Result<()> {
        // SAFETY: COM is up on the main thread (the webview's); the list is
        // released when it drops, the icon destroyed once the taskbar has
        // taken its copy.
        unsafe {
            let list: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
            list.HrInit()?;
            let Some(text) = overlay_badge::label(count) else {
                return list.SetOverlayIcon(hwnd, HICON::default(), w!(""));
            };
            let size = GetSystemMetrics(SM_CXSMICON).clamp(16, 64) as u32;
            let icon = icon(&overlay_badge::render(&text, size), size)?;
            let done = list.SetOverlayIcon(hwnd, icon, &HSTRING::from(text.as_str()));
            let _ = DestroyIcon(icon);
            done
        }
    }

    /// `bgra` (`size`×`size`, rows top first, straight alpha) as an icon,
    /// the documented way to an icon with per-pixel alpha (the shell audit
    /// of 2026-11-03, D-3): a 32-bpp top-down DIB section for the colour,
    /// a 1-bpp mask beside it (all clear; with an alpha channel the mask is
    /// not what draws), CreateIconIndirect, the two bitmaps deleted after
    /// (the icon holds copies). `CreateIcon` made a device-dependent bitmap
    /// whose alpha bytes the taskbar need not honour: the corners black.
    unsafe fn icon(bgra: &[u8], size: u32) -> windows::core::Result<HICON> {
        let side = size as i32;
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: side,
                biHeight: -side,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        // SAFETY: `info` describes the bitmap; `bits` receives its pixels.
        let colour = unsafe { CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) }?;
        if bits.is_null() {
            // SAFETY: the bitmap made just above, not used again.
            let _ = unsafe { DeleteObject(colour.into()) };
            return Err(windows::core::Error::from_thread());
        }
        let len = (size as usize) * (size as usize) * 4;
        // SAFETY: a 32-bpp DIB section of size×size has exactly `len` bytes
        // at `bits`, rows unpadded (a 4-byte pixel keeps every row aligned).
        unsafe { std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits.cast::<u8>(), len.min(bgra.len())) };
        let mask_bits = overlay_badge::and_mask(size);
        // SAFETY: `mask_bits` holds size rows padded to 16 bits, as
        // CreateBitmap reads a monochrome bitmap's.
        let mask = unsafe { CreateBitmap(side, side, 1, 1, Some(mask_bits.as_ptr().cast())) };
        let made = if mask.is_invalid() {
            Err(windows::core::Error::from_thread())
        } else {
            let parts = ICONINFO { fIcon: true.into(), xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: colour };
            // SAFETY: both bitmaps alive across the call, which copies them.
            unsafe { CreateIconIndirect(&parts) }
        };
        // SAFETY: the bitmaps made above, which the icon no longer needs.
        unsafe {
            let _ = DeleteObject(colour.into());
            if !mask.is_invalid() {
                let _ = DeleteObject(mask.into());
            }
        }
        made
    }

    unsafe extern "system" fn proc_(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _data: usize) -> LRESULT {
        let key = hwnd.0 as isize;
        if msg == button_created() {
            let count = counts().lock().ok().and_then(|map| map.get(&key).copied());
            if let Some(count) = count.filter(|n| *n > 0) {
                let _ = apply(hwnd, count);
            }
        } else if msg == WM_NCDESTROY {
            if let Ok(mut map) = counts().lock() {
                map.remove(&key);
            }
            // SAFETY: our own subclass of this window, going with it.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(proc_), id) };
        }
        // SAFETY: the next procedure in the chain, with what came.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::mpsc::{self, Sender};
    use std::sync::{Mutex, OnceLock};

    use zbus::blocking::Connection;
    use zbus::zvariant::Value;

    use crate::launcher;

    /// The bus and the IDs, found once; `None` when there is no session bus.
    fn target() -> &'static Option<(Connection, Vec<String>)> {
        static TARGET: OnceLock<Option<(Connection, Vec<String>)>> = OnceLock::new();
        TARGET.get_or_init(|| {
            let conn = crate::bus::session().ok()?;
            let var = |k: &str| std::env::var(k).ok();
            let dirs = launcher::data_dirs(var("XDG_DATA_HOME").as_deref(), var("HOME").as_deref(), var("XDG_DATA_DIRS").as_deref());
            let appimage = var("APPIMAGE").map(PathBuf::from);
            let ids = launcher::desktop_ids(var("FLATPAK_ID").as_deref(), appimage.as_deref(), &dirs);
            Some((conn, ids))
        })
    }

    /// What the sending thread is told: a new count, or that a dock came
    /// and the last one is to be sent again.
    enum Post {
        Count(i64),
        Again,
    }

    fn worker() -> &'static Mutex<Sender<Post>> {
        static WORKER: OnceLock<Mutex<Sender<Post>>> = OnceLock::new();
        WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<Post>();
            std::thread::spawn(move || {
                let mut last: Option<i64> = None;
                // A burst is one send, of its newest count; `Again` alone
                // sends the last one once more.
                while let Ok(first) = rx.recv() {
                    for post in std::iter::once(first).chain(rx.try_iter()) {
                        if let Post::Count(n) = post {
                            last = Some(n);
                        }
                    }
                    if let Some(count) = last {
                        update(count);
                    }
                }
            });
            watch_docks();
            Mutex::new(tx)
        })
    }

    fn send(post: Post) {
        if let Ok(tx) = worker().lock() {
            let _ = tx.send(post);
        }
    }

    /// Hand the count to the one thread that sends them: off the main
    /// thread, where a sync command runs and the first send connects to the
    /// session bus, and in order, the newest of a burst only.
    pub fn post(count: i64) {
        send(Post::Count(count));
    }

    /// Follow `com.canonical.Unity`'s owner (on the process's session
    /// connection, bus.rs), and have the count sent again each time a dock
    /// takes it.
    fn watch_docks() {
        const UNITY: &str = "com.canonical.Unity";
        let spawned = std::thread::Builder::new().name("launcher-docks".into()).spawn(|| {
            let Ok(conn) = crate::bus::session() else { return };
            let Ok(changes) = crate::bus::signals(&conn, crate::bus::owner_changes(UNITY)) else { return };
            for msg in changes {
                let Ok(msg) = msg else { continue };
                if let Ok((name, _old, new)) = msg.body().deserialize::<(String, String, String)>() {
                    if name == UNITY && !new.is_empty() {
                        send(Post::Again);
                    }
                }
            }
        });
        if let Err(err) = spawned {
            eprintln!("anotherim: docks are not followed for the launcher badge: {err}");
        }
    }

    fn update(count: i64) {
        let Some((conn, ids)) = target() else { return };
        let (count, visible) = launcher::count_props(count);
        for id in ids {
            let mut props: HashMap<&str, Value<'_>> = HashMap::new();
            props.insert("count", Value::I64(count));
            props.insert("count-visible", Value::Bool(visible));
            let _ = conn.emit_signal(
                None::<&str>,
                launcher::OBJECT_PATH,
                launcher::INTERFACE,
                launcher::SIGNAL,
                &(launcher::app_uri(id), props),
            );
        }
    }
}
