//! The picture on the clipboard, for a paste the webview handed over empty.
//!
//! A screenshot copied on the desktop sits on the clipboard as `image/png`
//! (a bitmap, not a file). WebKitGTK does not always turn that into a file on
//! the page's `paste` event -- the user sees Ctrl+V do nothing -- so the page
//! asks here when a paste carried neither files nor text, and this reads the
//! same GTK clipboard the webview does and hands the image back as PNG bytes:
//! `image/png` as offered, another image type decoded (`clipboard_pick.rs`).
//! An empty body means there was no picture.
//!
//! GTK's clipboard is touched on the main thread only, the way GTK wants it,
//! through its asynchronous requests (no nested main loop there); the
//! command's own thread waits on a channel for the answer. Elsewhere (macOS, Windows,
//! Android) the webview pastes pictures itself, and this answers empty.
//!
//! The other way, `clipboard_put_image`: the media viewer's Copy. WKWebView
//! gives the page no way to put a picture on the pasteboard that works (the
//! user, 2026-10-10: "its impossible in mac copy image in a viewer"), so on
//! macOS the page hands the picture's bytes here and they go onto the
//! general pasteboard as they are, as PNG and as TIFF ("in clipboard maybe
//! not only png?"). Elsewhere this refuses, and the page puts a PNG on the
//! async clipboard (`state/clipboard.ts` `copyImage`).

use tauri::ipc::{Request, Response};
use tauri::AppHandle;

/// Async, and the reading on a blocking thread: a sync command runs on the
/// main thread, which the reads hop to and the waits between them must not
/// hold.
#[tauri::command]
pub async fn clipboard_image(app: AppHandle) -> Result<Response, String> {
    let png = tauri::async_runtime::spawn_blocking(move || read_png(&app)).await.map_err(|e| e.to_string())??;
    Ok(Response::new(png))
}

/// One read: the bytes, empty for none, and whether the clipboard offered
/// a picture at all (an empty read of one is tried again). GTK's
/// asynchronous requests, started on the main thread and answered there in
/// callbacks, with no wait on that thread: the `wait_for_*` calls spun a
/// nested main loop, inside which IPC and window events ran re-entrantly
/// (what app.rs `no_empty_paste` was written to avoid), and an owner that
/// never answered held the UI until GTK gave up. This command's own thread
/// waits for the answer instead, at most `READ_TIMEOUT_MS`.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn read_once(app: &AppHandle) -> Result<(Vec<u8>, bool), String> {
    use crate::clipboard_pick::{is_png, pick, Pick, READ_TIMEOUT_MS};
    use gtk::gdk::Atom;
    type Read = Result<(Vec<u8>, bool), String>;
    let (tx, rx) = std::sync::mpsc::channel::<Read>();
    app.run_on_main_thread(move || {
        let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        clipboard.request_contents(&Atom::intern("TARGETS"), move |clipboard, data| {
            let targets: Vec<String> = data.targets().unwrap_or_default().into_iter().map(|a| a.name().to_string()).collect();
            match pick(&targets) {
                None => {
                    let _ = tx.send(Ok((Vec::new(), false)));
                }
                Some(Pick::Png(target)) => clipboard.request_contents(&Atom::intern(target), move |_, data| {
                    let bytes = data.data();
                    let _ = tx.send(Ok((if is_png(&bytes) { bytes } else { Vec::new() }, true)));
                }),
                Some(Pick::Decode) => clipboard.request_image(move |_, pixbuf| {
                    let got = match pixbuf {
                        None => Ok((Vec::new(), true)),
                        Some(pixbuf) => pixbuf.save_to_bufferv("png", &[]).map(|b| (b.to_vec(), true)).map_err(|e| e.to_string()),
                    };
                    let _ = tx.send(got);
                }),
            }
        });
    })
    .map_err(|e| e.to_string())?;
    match rx.recv_timeout(std::time::Duration::from_millis(READ_TIMEOUT_MS)) {
        Ok(got) => got,
        // The owner never answered: no picture, as GTK's own give-up would say.
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Ok((Vec::new(), false)),
        Err(e) => Err(e.to_string()),
    }
}

/// The picture, tried again a moment later while one is offered and the
/// read came back empty -- cancelled by the webview's own read of the same
/// selection (`clipboard_pick.rs`). The waits are on this command's thread,
/// never the main one.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn read_png(app: &AppHandle) -> Result<Vec<u8>, String> {
    use crate::clipboard_pick::{ATTEMPTS, RETRY_MS};
    for attempt in 1..=ATTEMPTS {
        let (bytes, offered) = read_once(app)?;
        if !bytes.is_empty() || !offered || attempt == ATTEMPTS {
            return Ok(bytes);
        }
        std::thread::sleep(std::time::Duration::from_millis(RETRY_MS));
    }
    Ok(Vec::new())
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
fn read_png(_app: &AppHandle) -> Result<Vec<u8>, String> {
    Ok(Vec::new())
}

/// Put the request's picture on the clipboard: its bytes as they are, with
/// their type in `x-mime`. Sync, so on the main thread, where AppKit wants
/// the pasteboard touched.
#[tauri::command]
pub fn clipboard_put_image(request: Request<'_>) -> Result<(), String> {
    let bytes = crate::files::body(&request)?;
    let mime = request.headers().get("x-mime").and_then(|v| v.to_str().ok()).unwrap_or("");
    put_image(&bytes, mime)
}

/// The pasteboard type a picture's own bytes go under, beside the PNG and
/// TIFF made from them: a JPEG stays the camera's JPEG, a GIF keeps its
/// frames. None for a PNG (it is the PNG) or a type no app would read.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn own_type(mime: &str) -> Option<&'static str> {
    match mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => Some("public.jpeg"),
        "image/gif" => Some("com.compuserve.gif"),
        "image/webp" => Some("org.webmproject.webp"),
        "image/heic" => Some("public.heic"),
        "image/heif" => Some("public.heif"),
        "image/bmp" => Some("com.microsoft.bmp"),
        _ => None,
    }
}

/// macOS: the picture decoded by AppKit, then offered three ways, best
/// first -- its own bytes (`own_type`), PNG, TIFF -- so each app pastes
/// the richest it reads (Office and older apps look for TIFF).
#[cfg(target_os = "macos")]
fn put_image(bytes: &[u8], mime: &str) -> Result<(), String> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
    use objc2_foundation::{NSData, NSDictionary, NSString};
    let data = NSData::with_bytes(bytes);
    let rep = NSBitmapImageRep::imageRepWithData(&data).ok_or("not a picture AppKit can read")?;
    // SAFETY: an empty dictionary is a valid properties argument.
    let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) };
    let tiff = rep.TIFFRepresentation();
    let board = NSPasteboard::generalPasteboard();
    board.clearContents();
    let mut put = false;
    if let Some(own) = own_type(mime) {
        put |= board.setData_forType(Some(&data), &NSString::from_str(own));
    }
    // SAFETY: AppKit constants, there for the process's whole life.
    let (png_type, tiff_type) = unsafe { (NSPasteboardTypePNG, NSPasteboardTypeTIFF) };
    if let Some(png) = png {
        put |= board.setData_forType(Some(&png), png_type);
    }
    if let Some(tiff) = tiff {
        put |= board.setData_forType(Some(&tiff), tiff_type);
    }
    if put { Ok(()) } else { Err("the pasteboard refused the picture".into()) }
}

#[cfg(not(target_os = "macos"))]
fn put_image(_bytes: &[u8], _mime: &str) -> Result<(), String> {
    Err("unsupported".into())
}

#[cfg(test)]
mod tests {
    use super::own_type;

    #[test]
    fn own_type_keeps_a_jpeg_and_a_gif_and_leaves_png_to_the_png() {
        assert_eq!(own_type("image/jpeg"), Some("public.jpeg"));
        assert_eq!(own_type("IMAGE/GIF; foo=bar"), Some("com.compuserve.gif"));
        assert_eq!(own_type("image/png"), None);
        assert_eq!(own_type(""), None);
    }
}
