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
 * A push (see `state/push.ts` and another-fpush's fpush-webpush) is JSON:
 * `{v: 1, kind: "alert"|"voip", t: tag, enc?: envelope}`. The tag says which
 * account, through the record the page keeps in IndexedDB; the envelope,
 * when there is one, is opened with that account's private key.
 */
import { openEnvelope, summaryOf, type Summary } from './envelope.js';
import { mutedNow, notice, type PushBody } from './notice.js';
import { keystore, mutes, names, type PushRecord } from './keystore.js';
import { resubscribe } from './resubscribe.js';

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
            .then((keys) => Promise.all(keys.filter((k) => k.startsWith('anotherim-shell-') && k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim()),
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    // A WebXDC app's document (state/webxdc.ts put it in its own cache, with
    // the policy that sandboxes it in its headers): never the network, which
    // has no such path, and never the shell's cache.
    if (/\/xdc\/[^/]+\/index\.html$/.test(url.pathname)) {
        event.respondWith(
            caches
                .open('anotherim-webxdc')
                .then((c) => c.match(url.toString()))
                .then((hit) => hit ?? new Response('This app is no longer running.', { status: 404, headers: { 'Content-Type': 'text/plain' } })),
        );
        return;
    }
    // Navigations: the network first, so a new release is picked up, and the
    // cached shell when there is no network.
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    const copy = res.clone();
                    void caches.open(CACHE).then((c) => c.put('./', copy));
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

self.addEventListener('push', (event) => {
    event.waitUntil(onPush(event));
});

async function onPush(event: PushEvent): Promise<void> {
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
    if (windows.some((w) => w.focused && w.visibilityState === 'visible')) return;

    const summary = await open(body, rec);
    // The roster name and the mute list the page mirrored (NOTIFY.md §2, push.md).
    const acc = rec?.acc ?? '';
    const sender = summary?.sender ?? '';
    const name = acc && sender ? (await names.get(acc, sender).catch(() => undefined))?.name : undefined;
    const mute = acc && sender ? await mutes.get(acc, sender).catch(() => undefined) : undefined;
    const { title, options } = notice(body, rec, summary, { name, muted: mutedNow(mute?.until) });
    await self.registration.showNotification(title, options);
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

async function open(body: PushBody, rec: PushRecord | undefined): Promise<Summary | null> {
    if (!body.enc || !rec?.privateKey) return null;
    try {
        return summaryOf(await openEnvelope(body.enc, rec.privateKey));
    } catch {
        return null;
    }
}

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
    const url = new URL('./', self.location.href);
    if (acc) url.searchParams.set('acc', acc);
    if (jid) url.searchParams.set('chat', jid);
    await self.clients.openWindow(url.href);
}
