// The service worker of an app's own origin (docs/webxdc.md "An origin of its
// own"): serves the app's files from this origin's cache (boot.js puts them
// there), each under the policy below and each page behind the seal, whatever
// the cache says, since the app can write to it. Nothing but the loader's own
// three files ever goes to the network.
'use strict';
// src/protocol/xdc-origin.ts XDC_ORIGIN_CSP.
const CSP =
    "default-src 'self'; style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'self' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; webrtc 'block'; object-src 'none'; base-uri 'self'; form-action 'self'; sandbox allow-scripts allow-forms allow-modals allow-same-origin";
// src/protocol/webxdc.ts SEAL_SCRIPT.
const SEAL = String.raw`(function seal(window) {
  var Navigator = window.Navigator, document = window.document, own = document.currentScript;
  if (own) own.remove();
  (function () {
  var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription",
    "RTCIceCandidate", "RTCRtpSender", "RTCRtpReceiver", "RTCRtpTransceiver", "RTCDtlsTransport",
    "RTCIceTransport", "RTCSctpTransport", "RTCCertificate", "RTCDTMFSender", "RTCPeerConnectionIceEvent",
    "RTCTrackEvent", "RTCDataChannelEvent", "RTCError", "RTCErrorEvent"];
  for (var i = 0; i < names.length; i++) {
    try { Object.defineProperty(window, names[i], { value: undefined, writable: false, configurable: false }); }
    catch (e) { try { delete window[names[i]]; } catch (e2) {} }
  }
  try { Object.defineProperty(Navigator.prototype, "mediaDevices", { get: function () { return undefined; }, configurable: false }); } catch (e) {}
})();
  try {
    document.cookie;
    Object.defineProperty(window.Document.prototype, "cookie", { get: function () { return ""; }, set: function () {}, configurable: false });
  } catch (e) {}
  // The natives as they are before the app can put its own in their place.
  var call = window.Reflect.apply, element = window.Element.prototype;
  var all = [document.querySelectorAll, window.DocumentFragment.prototype.querySelectorAll];
  var get = element.getAttribute, set = element.setAttribute, find = window.String.prototype.indexOf, attach = element.attachShadow;
  var win = Object.getOwnPropertyDescriptor(window.HTMLIFrameElement.prototype, "contentWindow").get;
  var first = "<script>(" + seal + ")(window)<" + "/script>";
  function frame(f) {
    var text = call(get, f, ["srcdoc"]);
    if (text !== null && call(find, text, [first]) !== 0) call(set, f, ["srcdoc", first + text]);
    try {
      var w = call(win, f, []);
      if (w && w.document && w.RTCPeerConnection) seal(w);
    } catch (e) {}
  }
  function watch(root) {
    var scan = function () {
      var list = call(all[root === document ? 0 : 1], root, ["iframe"]);
      for (var i = 0; i < list.length; i++) frame(list[i]);
    };
    new window.MutationObserver(scan).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["srcdoc"] });
  }
  watch(document);
  element.attachShadow = function () {
    var root = call(attach, this, arguments);
    watch(root);
    return root;
  };
  ["contentWindow", "contentDocument"].forEach(function (name) {
    var proto = window.HTMLIFrameElement.prototype, was = Object.getOwnPropertyDescriptor(proto, name).get;
    Object.defineProperty(proto, name, { get: function () { frame(this); return call(was, this, []); }, enumerable: true, configurable: false });
  });
})(window);`;
const LOADER = ['/xdc-app/boot.html', '/xdc-app/boot.js', '/xdc-app/sw.js'];
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (ev) => {
    const url = new URL(ev.request.url);
    if (url.origin !== self.location.origin) {
        ev.respondWith(Response.error());
        return;
    }
    if (LOADER.includes(url.pathname) && !url.search && ev.request.method === 'GET') return;
    ev.respondWith(answer(url, ev.request));
});

// src/protocol/webxdc.ts sealHtml.
function sealHtml(html) {
    const doctype = /^(?:\s|<!--(?:(?!-->)[^])*-->)*(<!doctype[^>]*>)/i.exec(html)?.[1] ?? '';
    return `${doctype}<script>${SEAL}</script>${html}`;
}

async function answer(url, request) {
    const cache = await caches.open('xdc');
    const site = await (await cache.match('/xdc-app/site'))?.text();
    const headers = {
        'Content-Security-Policy': `${CSP}; frame-ancestors ${site && ORIGIN.test(site) ? `'self' ${site}` : "'none'"}`,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
    };
    // A document of another kind (a picture, XML, nothing at all) takes no seal: no script and no origin instead.
    const page = request.mode === 'navigate';
    const plain = page ? { ...headers, 'Content-Security-Policy': `${headers['Content-Security-Policy']}, sandbox` } : headers;
    let path;
    try {
        path = url.pathname.split('/').map((p) => encodeURIComponent(decodeURIComponent(p))).join('/');
    } catch {
        path = '';
    }
    if (path.endsWith('/')) path += 'index.html';
    const file = path && (request.method === 'GET' || request.method === 'HEAD') ? await cache.match(path) : undefined;
    if (!file) return new Response('', { status: 404, headers: plain });
    const type = /^(?:application|audio|font|image|text|video)\/[a-z0-9.+-]+/i.exec(file.headers.get('Content-Type') || '')?.[0].toLowerCase() || 'application/octet-stream';
    headers['Content-Type'] = type.startsWith('text/') ? `${type}; charset=utf-8` : type;
    if (page && type === 'text/html') return new Response(sealHtml(await file.text()), { headers });
    if (page) headers['Content-Security-Policy'] = plain['Content-Security-Policy'];
    headers['Accept-Ranges'] = 'bytes';
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
    if (!range || (!range[1] && !range[2])) return new Response(file.body, { headers });
    // Media: Safari plays nothing without a 206.
    const body = await file.blob();
    const from = range[1] ? Number(range[1]) : Math.max(0, body.size - Number(range[2]));
    const to = range[1] && range[2] ? Math.min(Number(range[2]), body.size - 1) : body.size - 1;
    if (from > to) return new Response('', { status: 416, headers: { ...headers, 'Content-Range': `bytes */${body.size}` } });
    headers['Content-Range'] = `bytes ${from}-${to}/${body.size}`;
    return new Response(body.slice(from, to + 1), { status: 206, headers });
}
