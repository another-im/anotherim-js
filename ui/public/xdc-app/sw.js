// The service worker of an app's own origin (docs/webxdc.md "An origin of its
// own"): serves the app's files from this origin's cache (boot.js puts them
// there), each under the policy below whatever the cache says, since the app
// can write to it. Nothing but /xdc-app/ ever goes to the network.
'use strict';
// src/protocol/xdc-origin.ts XDC_ORIGIN_CSP.
const CSP =
    "default-src 'self'; style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'self' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; webrtc 'block'; object-src 'none'; base-uri 'self'; form-action 'self'; sandbox allow-scripts allow-forms allow-modals allow-same-origin";
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (ev) => {
    const url = new URL(ev.request.url);
    if (url.origin !== self.location.origin) {
        ev.respondWith(Response.error());
        return;
    }
    if (url.pathname.startsWith('/xdc-app/')) return;
    ev.respondWith(answer(url, ev.request));
});

async function answer(url, request) {
    const cache = await caches.open('xdc');
    const site = await (await cache.match('/xdc-app/site'))?.text();
    const headers = {
        'Content-Security-Policy': `${CSP}; frame-ancestors ${site && ORIGIN.test(site) ? `'self' ${site}` : "'none'"}`,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
    };
    let path;
    try {
        path = url.pathname.split('/').map((p) => encodeURIComponent(decodeURIComponent(p))).join('/');
    } catch {
        path = '';
    }
    if (path.endsWith('/')) path += 'index.html';
    const file = path && (request.method === 'GET' || request.method === 'HEAD') ? await cache.match(path) : undefined;
    if (!file) return new Response('', { status: 404, headers });
    headers['Content-Type'] = file.headers.get('Content-Type') || 'application/octet-stream';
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
