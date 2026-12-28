// xdc-relay.html's script (docs/webxdc.md "An origin of its own"): one app's
// frame on its own origin, its messages passed between it and our page
// (src/apphost/chrome.ts, src/state/xdc-origin.ts).
(function () {
    'use strict';
    var own = location.origin;
    var frame = null;
    var app = '';
    // `<instance>.<the deployment's apps host>`, https (http on *.localhost); src/protocol/xdc-origin.ts says the same.
    var ok = function (origin) {
        return (
            typeof origin === 'string' &&
            origin !== own &&
            (/^https:\/\/[0-9a-f]{32}(\.[a-z0-9-]+)+(:\d{1,5})?$/.test(origin) || /^http:\/\/[0-9a-f]{32}(\.[a-z0-9-]+)*\.localhost(:\d{1,5})?$/.test(origin))
        );
    };
    // A place in the app (`index.html?day=5#x`), never another origin; src/protocol/webxdc.ts appHref made it.
    var place = function (path, origin) {
        try {
            var u = new URL('/' + (typeof path === 'string' && path ? path : 'index.html'), origin);
            if (u.origin === origin && u.pathname.indexOf('/xdc-app/') !== 0) return u.href;
        } catch (e) {}
        return origin + '/index.html';
    };
    addEventListener('message', function (ev) {
        var d = ev.data;
        if (frame && ev.source === frame.contentWindow) {
            if (ev.origin === app) parent.postMessage({ xdcRelay: 'from', data: d }, own);
            return;
        }
        if (ev.source !== parent || ev.origin !== own || !d || typeof d !== 'object') return;
        if (d.xdcRelay === 'open' && !frame && ok(d.origin)) {
            app = d.origin;
            var meta = document.createElement('meta');
            meta.httpEquiv = 'Content-Security-Policy';
            meta.content = 'frame-src ' + app;
            document.head.appendChild(meta);
            frame = document.createElement('iframe');
            frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-same-origin');
            frame.setAttribute('allow', '');
            frame.setAttribute('referrerpolicy', 'no-referrer');
            frame.src = d.boot === true ? app + '/xdc-app/boot.html' : place(d.path, app);
            document.body.appendChild(frame);
        } else if (d.xdcRelay === 'to' && frame && frame.contentWindow) {
            frame.contentWindow.postMessage(d.data, app);
        }
    });
    if (parent !== window) parent.postMessage({ xdcRelay: 'ready' }, own);
})();
