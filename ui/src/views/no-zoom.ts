/**
 * No pinch-zoom of the page (the user: "we need to disable multitouch zoom
 * at least in the desktop but I guess that everywhere"). A pinch blew the
 * whole app up, header and composer with it, with no way back but the
 * reverse gesture; the interface scale is Preferences' (state/scale.ts).
 * Each engine is stopped where it takes the gesture:
 *
 * - a touchscreen's pinch: `touch-action: pan-x pan-y` on the root
 *   (styles/app.css), so a finger pans and never zooms; the media viewer's
 *   stage has `touch-action: none` and does its own pinch;
 * - Android's WebView and a phone's browser: the viewport's
 *   `user-scalable=no` (index.html);
 * - a touchpad's pinch in Chromium and WebView2 (the Windows shell) is a
 *   `wheel` with `ctrlKey`, as Ctrl+wheel itself is: its default is
 *   cancelled here, which leaves the event to whoever listens -- the media
 *   viewer zooms its picture with it -- and only the page's zoom goes;
 * - Safari's and WKWebView's `gesturestart`/`gesturechange`: cancelled;
 * - WebKitGTK (the Linux shell) zooms on a touchpad pinch natively, out of
 *   the page's reach: the shell keeps those gestures from the webview
 *   (src-tauri/src/app.rs, `no_pinch_zoom`).
 *
 * Ctrl with + and - is not touched here: in a browser tab it is the browser's
 * own zoom, and the shells have none (Tauri's zoomHotkeysEnabled is off).
 */
export function installNoZoom(win: Window = window): void {
    win.addEventListener(
        'wheel',
        (e) => {
            if (e.ctrlKey) e.preventDefault();
        },
        { passive: false, capture: true },
    );
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
        win.addEventListener(type, (e) => e.preventDefault(), { passive: false, capture: true });
    }
}
