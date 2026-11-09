/**
 * No pinch-zoom of the page (the user: "we need to disable multitouch zoom
 * at least in the desktop but I guess that everywhere"). A pinch blew the
 * whole app up, header and composer with it, with no way back but the
 * reverse gesture; the interface scale is Preferences' (state/scale.ts).
 * Each engine is stopped where it takes the gesture:
 *
 * - a touchscreen's pinch: `touch-action: pan-x pan-y` on the root
 *   (styles/app.css), so a finger pans and never zooms; the media viewer's
 *   stage has `touch-action: none` and does its own pinch (WebKitGTK, which
 *   ignores `touch-action`, below);
 * - Android's WebView and a phone's browser: the viewport's
 *   `user-scalable=no` (index.html);
 * - a touchpad's pinch in Chromium and WebView2 (the Windows shell) is a
 *   `wheel` with `ctrlKey`, as Ctrl+wheel itself is: its default is
 *   cancelled here, which leaves the event to whoever listens -- the media
 *   viewer zooms its picture with it -- and only the page's zoom goes;
 * - Safari's and WKWebView's `gesturestart`/`gesturechange`: cancelled;
 * - WebKitGTK (the Linux shell) zooms on a touchpad pinch natively, out of
 *   the page's reach: the shell keeps those gestures from the webview
 *   (src-tauri/src/app.rs, `no_pinch_zoom`). On a touchscreen it ignores
 *   `touch-action` and zooms on two fingers with its own GtkGestureZoom
 *   (the user, 0.8.0-rc7 Flatpak), unless the page took the touches: one
 *   cancelled `touchstart` or `touchmove` denies the gesture for the rest of
 *   the sequence (WebKitWebViewBase.cpp, `pageGrabbedTouch`). So a touch of
 *   two fingers or more is cancelled here, the media viewer's stage too:
 *   its pinch is pointer events, which a cancelled touch leaves alone,
 *   while an uncancelled one would zoom the page under the picture. One
 *   finger is left be, or WebKitGTK would make no click of a tap. Only
 *   in WebKitGTK (`webKitGtk`): the other engines keep `touch-action` and
 *   `user-scalable=no`, and a non-passive `touchstart`/`touchmove` on the
 *   window would make Chromium (Android's WebView, WebView2) wait for the
 *   page before every scroll and keep two fingers from scrolling a list.
 *
 * Ctrl with + and - is not touched here: in a browser tab it is the browser's
 * own zoom, and the shells have none (Tauri's zoomHotkeysEnabled is off).
 */
export function installNoZoom(win: Window = window, userAgent: string = win.navigator.userAgent): void {
    win.addEventListener(
        'wheel',
        (e) => {
            if (e.ctrlKey) e.preventDefault();
        },
        { passive: false, capture: true },
    );
    for (const type of webKitGtk(userAgent) ? ['touchstart', 'touchmove'] : []) {
        win.addEventListener(
            type,
            (e) => {
                if ((e as TouchEvent).touches.length > 1 && e.cancelable) e.preventDefault();
            },
            { passive: false, capture: true },
        );
    }
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
        win.addEventListener(type, (e) => e.preventDefault(), { passive: false, capture: true });
    }
}

/**
 * Whether the engine is WebKitGTK (the Linux shell, Epiphany), by its user
 * agent: WebKit on `X11`/`Linux`, not Android's, nor Chromium's, which
 * names AppleWebKit too.
 */
export function webKitGtk(userAgent: string): boolean {
    return /\b(X11|Linux)\b/.test(userAgent) && /\bAppleWebKit\//.test(userAgent) && !/\b(Android|Chrome|Chromium|Edg)\b/.test(userAgent);
}
