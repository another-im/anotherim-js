// The OAuth callback page's one script (callback.html). The window that
// opened this popup is the app's tab, on this same origin: it gets this
// page's whole URL (the code or the token, and the state) and finishes the
// sign-in itself (oauth-signin.ts popupHost, libtacky's oauth_finish -url).
// The target origin is our own, so the URL goes nowhere else.
//
// Without an opener, the sign-in the app left in this origin's storage
// (oauth-signin.ts REDIRECT_PENDING_KEY) says what to do, when its state is
// the one this URL carries: an installed app (iOS gives a popup from it no
// opener and its own storage) or a tab whose popup was blocked went to the
// provider's page in its own window, so the URL is left in storage and the
// window goes back to the app, replacing this page in its history; a popup
// that lost its opener leaves the URL for the tab that opened it, which
// hears it (the storage event). With nothing of ours there, nobody can take
// it, and the page says so. ES5, as boot-guard.js.
(function () {
    'use strict';
    var PENDING = 'anotherim.oauth.pending';
    var BACK = 'anotherim.oauth.back';
    var TTL = 15 * 60 * 1000;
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
    function stores() {
        var out = [];
        try {
            if (window.sessionStorage) out.push(window.sessionStorage);
        } catch (e) {}
        try {
            if (window.localStorage) out.push(window.localStorage);
        } catch (e) {}
        return out;
    }
    function read(key) {
        var s = stores();
        for (var i = 0; i < s.length; i++) {
            try {
                var v = s[i].getItem(key);
                if (v) return v;
            } catch (e) {}
        }
        return null;
    }
    function write(key, value) {
        var s = stores();
        var ok = false;
        for (var i = 0; i < s.length; i++) {
            try {
                s[i].setItem(key, value);
                ok = true;
            } catch (e) {}
        }
        return ok;
    }
    function stateOf(href) {
        var m = /[?#&]state=([^&#]*)/.exec(href);
        if (!m) return '';
        try {
            return decodeURIComponent(m[1].replace(/\+/g, ' '));
        } catch (e) {
            return '';
        }
    }
    function say(text) {
        function put() {
            var p = document.getElementById('msg');
            if (p) p.textContent = text;
        }
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', put);
        else put();
    }
    var pending = null;
    try {
        pending = JSON.parse(read(PENDING) || 'null');
    } catch (e) {
        pending = null;
    }
    var href = window.location.href;
    var state = stateOf(href);
    if (pending && typeof pending.state === 'string' && pending.state && pending.state === state && Date.now() - pending.at < TTL && write(BACK, href)) {
        if (pending.mode === 'redirect') {
            // Back to the app, on this origin only.
            var app = typeof pending.app === 'string' && pending.app.charAt(0) === '/' && pending.app.charAt(1) !== '/' && pending.app.indexOf('\\') < 0 ? pending.app : '/';
            window.location.replace(app);
            return;
        }
        say('Done. You can close this window.');
        try {
            window.close();
        } catch (e) {}
        return;
    }
    say('This window has lost the app that opened it. Close it and sign in again.');
})();
