// web-frame.html's script (docs/webapps.md): one web app's frame, its
// messages passed between it and the chrome (src/apphost/chrome.ts).
(function () {
    'use strict';
    var SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-same-origin allow-pointer-lock';
    var frame = null;
    var own = location.origin;
    // The hosts a plain-http page may be on: none in a release. The mock and
    // dev builds name their loopback here (src/protocol/web-frame-mock.ts).
    var HTTP_HOSTS = [];
    var ok = function (url, loopback) {
        if (typeof url !== 'string' || url.length > 16384 || /[\s\\\u0000-\u001f\u007f]/.test(url)) return false;
        try {
            var u = new URL(url);
            if (u.username || u.password || !u.hostname || u.origin === own) return false;
            if (u.protocol === 'https:') return true;
            return loopback === true && u.protocol === 'http:' && HTTP_HOSTS.indexOf(u.hostname) >= 0;
        } catch (e) {
            return false;
        }
    };
    addEventListener('message', function (ev) {
        var d = ev.data;
        if (frame && ev.source === frame.contentWindow) {
            if (typeof d === 'string') parent.postMessage({ webFrame: 'from', data: d, origin: ev.origin }, own);
            return;
        }
        if (ev.source !== parent || ev.origin !== own || !d || typeof d !== 'object') return;
        if (d.webFrame === 'open' && !frame && ok(d.url, d.loopback)) {
            frame = document.createElement('iframe');
            frame.setAttribute('sandbox', SANDBOX);
            frame.setAttribute('allow', '');
            frame.setAttribute('referrerpolicy', 'no-referrer');
            frame.src = d.url;
            document.body.appendChild(frame);
        } else if (d.webFrame === 'to' && frame && frame.contentWindow && typeof d.data === 'string') {
            frame.contentWindow.postMessage(d.data, typeof d.target === 'string' && d.target ? d.target : '*');
        }
    });
    if (parent !== window) parent.postMessage({ webFrame: 'ready' }, own);
})();
