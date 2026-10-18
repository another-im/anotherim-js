// The OAuth callback page's one script (callback.html). The window that
// opened this popup is the app's tab, on this same origin: it gets this
// page's whole URL (the code or the token, and the state) and finishes the
// sign-in itself (oauth-signin.ts popupHost, libtacky's oauth_finish -url).
// The target origin is our own, so the URL goes nowhere else. Without an
// opener (the tab was closed, or the popup came apart from it) there is
// nobody to hand it to, and the page says so. ES5, as boot-guard.js.
(function () {
    'use strict';
    var opener = null;
    try {
        opener = window.opener;
    } catch (e) {
        opener = null;
    }
    if (opener && !opener.closed) {
        opener.postMessage(window.location.href, window.location.origin);
        window.close();
        return;
    }
    function say() {
        var p = document.getElementById('msg');
        if (p) p.textContent = 'This window has lost the app that opened it. Close it and sign in again.';
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', say);
    else say();
})();
