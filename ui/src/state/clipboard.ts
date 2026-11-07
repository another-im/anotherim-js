/**
 * Text to the clipboard: true when it got there. The async clipboard first;
 * WebKitGTK refuses it outside a user gesture it can see, and some
 * embeddings refuse it outright, so then a selected textarea and
 * `execCommand('copy')`, the route that works everywhere. Shared by the
 * main window's toast (`ui.ts`) and the XML console's own window, which has
 * no store.
 */
export async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
}

/**
 * The picture at `src` (an object URL the page holds) to the clipboard:
 * true when it got there. `host` is the desktop shell's own door, tried
 * first: it gets the bytes as they are and offers them in several types --
 * on macOS, where WKWebView's clipboard takes no picture, and on Linux,
 * where WebKitGTK's takes one only by encoding and re-encoding a PNG on
 * the page's own thread, which froze the app for seconds on a photo
 * (src-tauri/src/clipboard.rs). Without it, or when it refuses (Windows),
 * the async clipboard, which takes a PNG only: the picture is drawn on a
 * canvas and given as a promise, so the press that asked still counts as
 * the gesture.
 */
export async function copyImage(src: string, mime = '', host?: (bytes: Uint8Array, mime: string) => Promise<void>): Promise<boolean> {
    if (host) {
        try {
            const blob = await (await fetch(src)).blob();
            await host(new Uint8Array(await blob.arrayBuffer()), mime || blob.type);
            return true;
        } catch {
            // Not this host's (Windows), or it failed: the page's own clipboard below.
        }
    }
    try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPng(src) })]);
        return true;
    } catch {
        return false;
    }
}

async function toPng(src: string): Promise<Blob> {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d canvas');
    ctx.drawImage(img, 0, 0);
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('not encoded'))), 'image/png'));
}
