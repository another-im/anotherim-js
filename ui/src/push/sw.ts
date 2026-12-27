/// <reference lib="webworker" />
/**
 * The web client's service worker: what makes it an installable PWA, and
 * what shows a push while no tab is open.
 *
 * Built on its own into `sw.js` at the site root (`vite.config.ts`,
 * `serviceWorkerPlugin`), because a worker's scope is its own directory and
 * the whole app must be in it, and as one classic script, because module
 * service workers are not everywhere yet.
 *
 * A push (see `state/push.ts` and apushd's README) is JSON:
 * `{v: 2, kind: "message"|"call", t: tag, enc?: envelope}`. The tag says which
 * account, through the record the page keeps in IndexedDB; the envelope,
 * when there is one, is opened with that account's private key.
 */
import { pushNotice } from './handle.js';
import { ringsAgain, type PushBody } from './notice.js';
import { keystore, mutes, names } from './keystore.js';
import { resubscribe } from './resubscribe.js';
import { toldStore } from './told.js';

declare const self: ServiceWorkerGlobalScope;

/** Replaced at build time with the build's own id, so each release has its cache. */
declare const __BUILD_ID__: string;
const CACHE = `anotherim-shell-${typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev'}`;

self.addEventListener('install', (event) => {
    // The page itself, so an installed app opens without the network; the
    // hashed assets are cached as they are first fetched.
    event.waitUntil(
        caches
            .open(CACHE)
            .then((c) => c.addAll(['./', './manifest.webmanifest', './icons/icon-192.png']))
            .catch(() => undefined)
            .then(() => self.skipWaiting()),
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            // The old shells, and the WebXDC apps' cache a build from before
            // the feature left master (docs/STABILIZE.md) may have filled.
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((k) => (k.startsWith('anotherim-shell-') && k !== CACHE) || k === 'anotherim-webxdc')
                        .map((k) => caches.delete(k)),
                ),
            )
            .then(() => self.clients.claim()),
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    // A browser tab's OAuth callback (public/oauth/callback.html) is the
    // network's alone: kept as the shell below, it would open offline.
    if (url.pathname.startsWith('/oauth/')) return;
    // A frame (a mini app's web-frame.html above all) is no page to start
    // from: kept as the shell below, an offline start would open it.
    if (req.destination === 'iframe') return;
    // Navigations: the network first, so a new release is picked up, and the
    // cached shell when there is no network. Only a page that loaded is kept:
    // a 404, a proxy's error page or a captive portal's redirect would
    // otherwise become the app every offline start opens.
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    if (res.ok && res.type === 'basic') {
                        const copy = res.clone();
                        void caches.open(CACHE).then((c) => c.put('./', copy));
                    }
                    return res;
                })
                .catch(async () => (await caches.match('./')) ?? Response.error()),
        );
        return;
    }
    // Hashed build output never changes under its name: cache first. The
    // backend's own files (tacky/, 16MB of wasm and data) are left to the
    // HTTP cache, which already revalidates them properly.
    if (url.pathname.includes('/assets/') || url.pathname.includes('/icons/')) {
        event.respondWith(
            caches.match(req).then(
                (hit) =>
                    hit ??
                    fetch(req).then((res) => {
                        if (res.ok) {
                            const copy = res.clone();
                            void caches.open(CACHE).then((c) => c.put(req, copy));
                        }
                        return res;
                    }),
            ),
        );
    }
});

// When each chat's push last rang (ms), for ringsAgain. Lost when the browser
// stops the worker, which only means the next push rings.
const rangAt = new Map<string, number>();

self.addEventListener('push', (event) => {
    event.waitUntil(onPush(event));
});

/** When this push came, for Settings' "Last push" (state/push.ts `lastPush`, H9). */
async function heard(): Promise<void> {
    try {
        await (await caches.open('anotherim-push-meta')).put('/anotherim/last-push', new Response(String(Date.now())));
    } catch {
        // No cache storage: the figure stays unknown.
    }
}

async function onPush(event: PushEvent): Promise<void> {
    await heard();
    let body: PushBody = {};
    try {
        body = (event.data?.json() ?? {}) as PushBody;
    } catch {
        // Not ours, or damaged: still say something, since a push the reader
        // was promised a notice for must produce one (userVisibleOnly).
    }
    const rec = body.t ? await keystore.byTag(body.t).catch(() => undefined) : undefined;

    // A window that is open and in front is a live session, and the page
    // notifies for itself (state/notifications.ts); a second notice from here
    // would be the same message twice.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Every open page hears of it: the server pushes for a session it holds
    // or thinks gone, so the page's backend looks at its stream (a frozen
    // or silently dead one is replaced; state/push.ts `onPush`).
    for (const w of windows) w.postMessage?.({ type: 'anotherim:push' });
    if (windows.some((w) => w.focused && w.visibilityState === 'visible')) return;

    // Who and how many, never what was said (`notice.ts`).
    const { title, options, told } = await pushNotice(body, rec, { names, mutes });
    // A repeat inside the window (`notice.ts` ringsAgain) replaces the notice
    // without a second sound: one message pushed three times rings once.
    const tag = options.tag ?? '';
    const showing = (await self.registration.getNotifications({ tag }).catch(() => [])).length > 0;
    const now = Date.now();
    if (ringsAgain(rangAt.get(tag), showing, now)) {
        rangAt.set(tag, now);
    } else {
        options.renotify = false;
        options.silent = true;
    }
    await self.registration.showNotification(title, options);
    if (!told) return;
    // Shown: the app does not ring for it again (state/push-told.ts). A page
    // that is here, hidden, reads it now.
    await toldStore.put(told).catch(() => undefined);
    for (const w of windows) w.postMessage?.({ type: 'anotherim:push-told' });
}

// The browser rotated the subscription: renew it, mark the registrations
// stale, and wake any open page to register again (`state/push.ts`).
self.addEventListener('pushsubscriptionchange', (event) => {
    const e = event as ExtendableEvent & { oldSubscription?: PushSubscription | null };
    e.waitUntil(
        resubscribe(self.registration.pushManager, e.oldSubscription, keystore).then(async () => {
            const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            for (const w of windows) w.postMessage({ type: 'anotherim:push-changed' });
        }),
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const { acc = '', jid = '' } = (event.notification.data ?? {}) as { acc?: string; jid?: string };
    event.waitUntil(focusChat(acc, jid));
});

/** Raise a window of the app on that chat, or open one. */
async function focusChat(acc: string, jid: string): Promise<void> {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = windows[0];
    if (win) {
        win.postMessage({ type: 'anotherim:open-chat', acc, jid });
        await win.focus();
        return;
    }
    // In the fragment, which no request carries: the web server is not told
    // whose chat with whom it is (boot.ts takeNoticeChat reads it).
    const url = new URL('./', self.location.href);
    if (acc || jid) url.hash = new URLSearchParams({ ...(acc ? { acc } : {}), ...(jid ? { chat: jid } : {}) }).toString();
    await self.clients.openWindow(url.href);
}
