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
//! gives the page no way to put a picture on the pasteboard that works, so on
//! macOS the page hands the picture's bytes here and they go onto the
//! general pasteboard as they are, as PNG and as TIFF.
//!
//! On Linux too. The page's own way there,
//! `navigator.clipboard.write` with a PNG drawn on a canvas, holds the web
//! process's main thread -- the whole page -- for seconds on a photo: the
//! canvas's PNG is encoded there, and WebKitGTK then decodes that PNG and
//! encodes it once more, synchronously, before the clipboard sees it
//! (WebCore `ClipboardItemTypeLoader::sanitizeDataIfNeeded`, 2.54.0); 4.7 s
//! for a 12 MP picture, 9.4 s for 24 MP, measured under WebKitGTK 2.54. So
//! the shell takes the bytes, makes the PNG on a blocking thread (a PNG is
//! taken as it is), and puts them on the GTK clipboard from the main thread
//! with `gtk_clipboard_set_with_data`, which only claims the selection: the
//! bytes are handed out when another app asks, and nothing waits for a
//! clipboard manager (no `gtk_clipboard_store`). Windows and Android
//! refuse, and the page puts a PNG on the async clipboard
//! (`state/clipboard.ts` `copyImage`).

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

/// macOS: the request's picture on the general pasteboard, its type in
/// `x-mime`. Async (B1-L3): only a PNG, JPEG, GIF or WebP within
/// `clipboard_pick::size_ok` (read off its header, nothing decoded) is
/// decoded at all, by AppKit on a blocking thread; only the pasteboard
/// write runs on the main thread, so a large picture never freezes the UI.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn clipboard_put_image(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let bytes = crate::files::body(&request)?;
    let mime = request.headers().get("x-mime").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let offers = tauri::async_runtime::spawn_blocking(move || mac_offers(bytes, &mime)).await.map_err(|e| e.to_string())??;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(mac_put(offers));
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

/// Windows and Android: the page copies the picture itself.
#[cfg(not(any(target_os = "macos", all(unix, not(target_os = "android")))))]
#[tauri::command]
pub fn clipboard_put_image(_request: Request<'_>) -> Result<(), String> {
    Err("unsupported".into())
}

/// Whether `bytes` may be handed to a platform decoder to be copied: one
/// of the four kinds (`clipboard_pick::sniff`), whose header says a size
/// within bounds (`clipboard_pick::size_ok`).
#[cfg(all(unix, not(target_os = "android")))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn gate(bytes: &[u8]) -> Result<(), String> {
    use crate::clipboard_pick::{size_ok, sniff};
    sniff(bytes).ok_or("not a PNG, JPEG, GIF or WebP picture")?;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().map_err(|e| e.to_string())?;
    let (w, h) = reader.into_dimensions().map_err(|e| e.to_string())?;
    if size_ok(w, h) { Ok(()) } else { Err(format!("a picture of {w} x {h} is too large to copy")) }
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

/// macOS, off the main thread: the picture gated (`gate`), decoded by
/// AppKit, and its offers made, best first -- its own bytes (`own_type`),
/// PNG, TIFF -- so each app pastes the richest it reads (Office and older
/// apps look for TIFF). The pasteboard type and the bytes of each.
#[cfg(target_os = "macos")]
fn mac_offers(bytes: Vec<u8>, mime: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
    use objc2_foundation::{NSData, NSDictionary};
    gate(&bytes)?;
    let data = NSData::with_bytes(&bytes);
    let rep = NSBitmapImageRep::imageRepWithData(&data).ok_or("not a picture AppKit can read")?;
    // SAFETY: an empty dictionary is a valid properties argument.
    let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) };
    let tiff = rep.TIFFRepresentation();
    // SAFETY: AppKit constants, there for the process's whole life.
    let (png_type, tiff_type) = unsafe { (NSPasteboardTypePNG.to_string(), NSPasteboardTypeTIFF.to_string()) };
    let mut offers = Vec::new();
    if let Some(own) = own_type(mime) {
        offers.push((own.to_owned(), bytes));
    }
    if let Some(png) = png {
        offers.push((png_type, png.to_vec()));
    }
    if let Some(tiff) = tiff {
        offers.push((tiff_type, tiff.to_vec()));
    }
    Ok(offers)
}

/// macOS, on the main thread: the offers on the general pasteboard.
#[cfg(target_os = "macos")]
fn mac_put(offers: Vec<(String, Vec<u8>)>) -> Result<(), String> {
    use objc2_app_kit::NSPasteboard;
    use objc2_foundation::{NSData, NSString};
    let board = NSPasteboard::generalPasteboard();
    board.clearContents();
    let mut put = false;
    for (kind, bytes) in offers {
        put |= board.setData_forType(Some(&NSData::with_bytes(&bytes)), &NSString::from_str(&kind));
    }
    if put { Ok(()) } else { Err("the pasteboard refused the picture".into()) }
}

/// Linux: the request's picture on the GTK clipboard, its bytes with
/// their type in `x-mime`. Async: the PNG is made on a blocking thread, and only the
/// claim on the selection runs on the main thread, which nothing then
/// holds.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
#[tauri::command]
pub async fn clipboard_put_image(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let bytes = crate::files::body(&request)?;
    let mime = request.headers().get("x-mime").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    // This copy's turn: one asked for after it may be ready first, and the
    // later one keeps the clipboard.
    let turn = PUT_TURN.fetch_add(1, Ordering::SeqCst) + 1;
    let offers = tauri::async_runtime::spawn_blocking(move || offers(bytes, &mime)).await.map_err(|e| e.to_string())??;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(if PUT_TURN.load(Ordering::SeqCst) == turn { offer(offers) } else { Ok(()) });
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

/// The last copy asked for (`clipboard_put_image`).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
static PUT_TURN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// What a copied picture is offered as, target and bytes, best first
/// (`clipboard_pick::put_targets`): a PNG as it is; anything else its own
/// bytes beside a PNG made of them. Off the main thread.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn offers(bytes: Vec<u8>, mime: &str) -> Result<Vec<(&'static str, Vec<u8>)>, String> {
    use crate::clipboard_pick::{is_png, put_targets, PNG};
    if bytes.is_empty() {
        return Err("no picture".into());
    }
    let png = is_png(&bytes);
    let targets = put_targets(mime, png);
    if png {
        return Ok(vec![(PNG, bytes)]);
    }
    let made = to_png(&bytes)?;
    Ok(match targets[..] {
        [own, _] => vec![(own, bytes), (PNG, made)],
        _ => vec![(PNG, made)],
    })
}

/// `bytes` (a JPEG, a GIF's first frame, a WebP) as a PNG, upright as the
/// page shows it (the EXIF orientation applied); the size is read from the
/// header and bounded before a pixel is decoded.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use crate::clipboard_pick::{PUT_MAX_ALLOC, PUT_MAX_SIDE};
    use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
    use std::io::Cursor;
    let mut limits = Limits::default();
    limits.max_image_width = Some(PUT_MAX_SIDE);
    limits.max_image_height = Some(PUT_MAX_SIDE);
    limits.max_alloc = Some(PUT_MAX_ALLOC);
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|e| e.to_string())?;
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let orientation = decoder.orientation().ok();
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

/// The offers on the clipboard, on the main thread: GTK claims the
/// selection and hands each app the bytes of the target it asks for, when
/// it asks. Like WebKitGTK's own copy, the clipboard may be stored by a
/// clipboard manager when the app quits (`gtk_clipboard_set_can_store`);
/// nothing stores it now.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn offer(offers: Vec<(&'static str, Vec<u8>)>) -> Result<(), String> {
    use gtk::glib::translate::ToGlibPtr;
    use gtk::{TargetEntry, TargetFlags};
    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    let targets: Vec<TargetEntry> = offers.iter().enumerate().map(|(i, (t, _))| TargetEntry::new(t, TargetFlags::empty(), i as u32)).collect();
    let set = clipboard.set_with_data(&targets, move |_, selection, info| {
        if let Some((target, bytes)) = offers.get(info as usize) {
            selection.set(&gtk::gdk::Atom::intern(target), 8, bytes);
        }
    });
    if !set {
        return Err("the clipboard refused the picture".into());
    }
    // SAFETY: the clipboard is GTK's own, alive for the display's life; no
    // targets means all of them.
    unsafe { gtk::ffi::gtk_clipboard_set_can_store(clipboard.to_glib_none().0, std::ptr::null(), 0) };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::own_type;

    #[cfg(all(unix, not(target_os = "android")))]
    #[test]
    fn only_a_picture_of_the_four_kinds_within_bounds_reaches_a_decoder() {
        use super::gate;
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::new(3, 2).write_to(&mut png, image::ImageFormat::Png).unwrap();
        assert_eq!(gate(png.get_ref()), Ok(()));
        // A GIF whose header claims 20000 x 20000: refused before decoding.
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&20_000u16.to_le_bytes());
        gif.extend_from_slice(&20_000u16.to_le_bytes());
        gif.extend_from_slice(&[0, 0, 0, b',', 0, 0, 0, 0]);
        gif.extend_from_slice(&20_000u16.to_le_bytes());
        gif.extend_from_slice(&20_000u16.to_le_bytes());
        gif.extend_from_slice(&[0, 2, 2, 0x4c, 0x01, 0, b';']);
        assert!(gate(&gif).is_err());
        // TIFF and PDF are never handed over.
        assert!(gate(b"II*\0\x08\0\0\0").is_err());
        assert!(gate(b"%PDF-1.7").is_err());
        assert!(gate(b"").is_err());
    }

    #[test]
    fn own_type_keeps_a_jpeg_and_a_gif_and_leaves_png_to_the_png() {
        assert_eq!(own_type("image/jpeg"), Some("public.jpeg"));
        assert_eq!(own_type("IMAGE/GIF; foo=bar"), Some("com.compuserve.gif"));
        assert_eq!(own_type("image/png"), None);
        assert_eq!(own_type(""), None);
    }
}
