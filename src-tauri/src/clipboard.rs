//! The picture on the clipboard, for a paste the webview handed over empty.
//!
//! A screenshot copied on the desktop sits on the clipboard as `image/png`
//! (a bitmap, not a file). WebKitGTK does not always turn that into a file on
//! the page's `paste` event -- the user sees Ctrl+V do nothing -- so the page
//! asks here when a paste carried neither files nor text, and this reads the
//! same GTK clipboard the webview does and hands the image back as PNG bytes.
//! An empty body means there was no picture.
//!
//! GTK's clipboard is touched on the main thread only, the way GTK wants it;
//! the command waits on a channel for that hop. Elsewhere (macOS, Windows,
//! Android) the webview pastes pictures itself, and this answers empty.

use tauri::ipc::Response;
use tauri::AppHandle;

#[tauri::command]
pub fn clipboard_image(app: AppHandle) -> Result<Response, String> {
    Ok(Response::new(read_png(&app)?))
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn read_png(app: &AppHandle) -> Result<Vec<u8>, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    app.run_on_main_thread(move || {
        let got = (|| {
            let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
            let Some(pixbuf) = clipboard.wait_for_image() else {
                return Ok(Vec::new());
            };
            pixbuf.save_to_bufferv("png", &[]).map(|b| b.to_vec()).map_err(|e| e.to_string())
        })();
        let _ = tx.send(got);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
fn read_png(_app: &AppHandle) -> Result<Vec<u8>, String> {
    Ok(Vec::new())
}
