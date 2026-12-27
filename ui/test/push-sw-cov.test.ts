import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PushRecord } from '../src/push/keystore.js';
import { WAIT } from './timing.js';

/*
 * The service worker (push/sw.ts) as the browser drives it: install caches
 * the shell, activate drops the old shells, fetch serves the network or the
 * cache, a push becomes a notice (unless a window is in front), a rotated
 * subscription is renewed and the pages told, and a notice's click opens
 * the chat.
 */

const { rec, store } = vi.hoisted(() => {
    const rec: PushRecord = { acc: 'ann@another.im', tag: 'T1', privateKey: null, publicKey: '', node: 'n1', service: 'push.another.im' };
    const store = {
        byTag: vi.fn(async (_t: string): Promise<PushRecord | undefined> => rec),
        all: vi.fn(async () => [rec]),
        put: vi.fn(async (_r: PushRecord) => undefined),
    };
    return { rec, store };
});
const told = vi.hoisted(() => ({ rows: [] as unknown[], put: vi.fn() }));
vi.mock('../src/push/told.js', async (orig) => ({ ...(await orig<typeof import('../src/push/told.js')>()), toldStore: { put: told.put } }));
const summary = vi.hoisted(() => ({ now: null as unknown }));
vi.mock('../src/push/envelope.js', async (orig) => ({
    ...(await orig<typeof import('../src/push/envelope.js')>()),
    openEnvelope: async () => JSON.stringify(summary.now),
}));
vi.mock('../src/push/keystore.js', () => ({
    keystore: store,
    names: { get: async () => undefined },
    mutes: { get: async () => undefined },
}));

type Listener = (e: unknown) => void;

interface FakeCache {
    addAll: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
}

function setup(opts: { windows?: unknown[]; showing?: Notification[] | 'fail'; addAllFails?: boolean; cacheKeys?: string[] } = {}) {
    const listeners = new Map<string, Listener>();
    const cache: FakeCache = {
        addAll: vi.fn(async () => {
            if (opts.addAllFails) throw new Error('offline');
        }),
        put: vi.fn(async () => undefined),
    };
    const cached = new Map<string, Response>();
    const caches = {
        open: vi.fn(async () => cache),
        keys: vi.fn(async () => opts.cacheKeys ?? []),
        delete: vi.fn(async (_name: string) => true),
        match: vi.fn(async (req: unknown) => cached.get(typeof req === 'string' ? req : (req as { url: string }).url)),
    };
    const shown: { title: string; options: NotificationOptions & { renotify?: boolean; silent?: boolean } }[] = [];
    const subscribe = vi.fn(async () => ({}));
    const self = {
        location: { origin: 'https://web.example', href: 'https://web.example/app/sw.js' },
        addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
        skipWaiting: vi.fn(async () => undefined),
        registration: {
            showNotification: vi.fn(async (title: string, options: NotificationOptions & { renotify?: boolean; silent?: boolean }) => {
                shown.push({ title, options });
            }),
            getNotifications: vi.fn(async () => {
                if (opts.showing === 'fail') throw new Error('no');
                return opts.showing ?? [];
            }),
            pushManager: {
                subscribe,
                getSubscription: async () => ({ options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer } }),
            },
        },
        clients: {
            claim: vi.fn(async () => undefined),
            matchAll: vi.fn(async () => opts.windows ?? []),
            openWindow: vi.fn(async () => null),
        },
    };
    vi.stubGlobal('self', self);
    vi.stubGlobal('caches', caches);
    return { listeners, cache, cached, caches, self, shown, subscribe };
}

async function load(opts?: Parameters<typeof setup>[0]) {
    const w = setup(opts);
    vi.resetModules();
    await import('../src/push/sw.js');
    return w;
}

/** Fire an extendable event and wait for what it handed to waitUntil. */
async function fire(listener: Listener | undefined, extra: object = {}): Promise<void> {
    let waited: Promise<unknown> | undefined;
    listener!({ waitUntil: (p: Promise<unknown>) => (waited = p), ...extra });
    await waited;
}

function respond(listener: Listener | undefined, request: object): Promise<Response> | undefined {
    let answered: Promise<Response> | undefined;
    listener!({ request, respondWith: (p: Promise<Response>) => (answered = p) });
    return answered;
}

beforeEach(() => {
    store.byTag.mockClear();
    store.put.mockClear();
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe('the service worker’s install and activate', () => {
    it('caches the shell on install and takes over at once, the network or not', async () => {
        const w = await load();
        await fire(w.listeners.get('install'));
        expect(w.caches.open).toHaveBeenCalledWith(expect.stringMatching(/^anotherim-shell-/));
        expect(w.cache.addAll).toHaveBeenCalledWith(['./', './manifest.webmanifest', './icons/icon-192.png']);
        expect(w.self.skipWaiting).toHaveBeenCalled();

        const offline = await load({ addAllFails: true });
        await fire(offline.listeners.get('install'));
        expect(offline.self.skipWaiting).toHaveBeenCalled();
    });

    it('drops the older shells and the WebXDC cache on activate, keeping its own and others', async () => {
        const w = await load();
        await fire(w.listeners.get('install'));
        const mine = (w.caches.open.mock.calls[0] as unknown[])[0] as string;
        w.caches.keys.mockResolvedValue([mine, 'anotherim-shell-old', 'anotherim-webxdc', 'someone-else']);
        await fire(w.listeners.get('activate'));
        expect(w.caches.delete.mock.calls.map((c) => c[0]).sort()).toEqual(['anotherim-shell-old', 'anotherim-webxdc']);
        expect(w.self.clients.claim).toHaveBeenCalled();
    });
});

describe('the service worker’s fetch', () => {
    it('leaves an app’s frame to the network, never kept as the page an offline start opens', async () => {
        const w = await load();
        const get = vi.fn(async () => Object.defineProperty(new Response('page'), 'type', { value: 'basic' }));
        vi.stubGlobal('fetch', get);
        const onFetch = w.listeners.get('fetch');
        expect(respond(onFetch, { method: 'GET', url: 'https://web.example/web-frame.html', mode: 'navigate', destination: 'iframe' })).toBeUndefined();
        await respond(onFetch, { method: 'GET', url: 'https://web.example/', mode: 'navigate', destination: 'document' });
        await vi.waitFor(() => expect(w.cache.put).toHaveBeenCalledTimes(1), WAIT);
    });

    it('leaves POSTs and other origins alone', async () => {
        const w = await load();
        const onFetch = w.listeners.get('fetch');
        expect(respond(onFetch, { method: 'POST', url: 'https://web.example/assets/a.js' })).toBeUndefined();
        expect(respond(onFetch, { method: 'GET', url: 'https://elsewhere.example/assets/a.js' })).toBeUndefined();
        expect(respond(onFetch, { method: 'GET', url: 'https://web.example/tacky/tacky.wasm' })).toBeUndefined();
    });

    it('keeps a navigation that loaded as the shell, not an error page, and serves the shell offline', async () => {
        const w = await load();
        const onFetch = w.listeners.get('fetch');
        const page = new Response('<html>');
        Object.defineProperty(page, 'type', { value: 'basic' });
        vi.stubGlobal('fetch', vi.fn(async () => page));
        const res = await respond(onFetch, { method: 'GET', url: 'https://web.example/', mode: 'navigate' });
        expect(res).toBe(page);
        await vi.waitFor(() => expect(w.cache.put).toHaveBeenCalledWith('./', expect.any(Response)), WAIT);

        w.cache.put.mockClear();
        const missing = new Response('nope', { status: 404 });
        vi.stubGlobal('fetch', vi.fn(async () => missing));
        expect(await respond(onFetch, { method: 'GET', url: 'https://web.example/', mode: 'navigate' })).toBe(missing);
        expect(w.cache.put).not.toHaveBeenCalled();

        vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
        const shell = new Response('shell');
        w.cached.set('./', shell);
        expect(await respond(onFetch, { method: 'GET', url: 'https://web.example/', mode: 'navigate' })).toBe(shell);
        w.cached.clear();
        const err = { error: true } as unknown as Response;
        vi.stubGlobal('Response', { error: () => err });
        expect(await respond(onFetch, { method: 'GET', url: 'https://web.example/', mode: 'navigate' })).toBe(err);
    });

    it('serves hashed assets and icons from the cache first, caching what the network gave', async () => {
        const w = await load();
        const onFetch = w.listeners.get('fetch');
        const hit = new Response('cached');
        w.cached.set('https://web.example/assets/a.js', hit);
        expect(await respond(onFetch, { method: 'GET', url: 'https://web.example/assets/a.js' })).toBe(hit);

        const fresh = new Response('icon');
        vi.stubGlobal('fetch', vi.fn(async () => fresh));
        const req = { method: 'GET', url: 'https://web.example/icons/icon-192.png' };
        expect(await respond(onFetch, req)).toBe(fresh);
        await vi.waitFor(() => expect(w.cache.put).toHaveBeenCalledWith(req, expect.any(Response)), WAIT);

        w.cache.put.mockClear();
        const gone = new Response('', { status: 404 });
        vi.stubGlobal('fetch', vi.fn(async () => gone));
        expect(await respond(onFetch, { method: 'GET', url: 'https://web.example/assets/b.js' })).toBe(gone);
        expect(w.cache.put).not.toHaveBeenCalled();
    });
});

describe('the service worker’s push', () => {
    const pushOf = (data: unknown) => ({ data: { json: () => data } });

    it('shows a notice for the account the tag names, and rings once for a burst', async () => {
        const w = await load();
        const onPush = w.listeners.get('push');
        await fire(onPush, pushOf({ v: 2, kind: 'message', t: 'T1' }));
        expect(store.byTag).toHaveBeenCalledWith('T1');
        expect(w.shown).toHaveLength(1);
        expect(w.shown[0]!.title).toBe('another.im');
        expect(w.shown[0]!.options.body).toBe('New message (ann@another.im)');
        // Naming no sender, it is shown silent: the page's session alerts for what deserves it.
        expect(w.shown[0]!.options.silent).toBe(true);

        // The same chat again while its notice is up: replaced, silently.
        w.self.registration.getNotifications.mockResolvedValue([{} as Notification]);
        await fire(onPush, pushOf({ v: 2, kind: 'message', t: 'T1' }));
        expect(w.shown[1]!.options.silent).toBe(true);
        expect(w.shown[1]!.options.renotify).toBe(false);
    });

    it('still says something for a push it cannot read, one with no data, or an unknown tag', async () => {
        const w = await load({ showing: 'fail' });
        const onPush = w.listeners.get('push');
        await fire(onPush, {
            data: {
                json: () => {
                    throw new SyntaxError('not json');
                },
            },
        });
        await fire(onPush, {});
        store.byTag.mockRejectedValueOnce(new Error('idb'));
        await fire(onPush, pushOf({ v: 2, kind: 'call', t: 'T9' }));
        expect(w.shown.map((s) => s.title)).toEqual(['another.im', 'another.im', 'Incoming call']);
        expect(store.byTag).toHaveBeenCalledTimes(1);
    });

    it('tells every open page of the push, in front or not, so its session looks at its stream', async () => {
        const front = { focused: true, visibilityState: 'visible', postMessage: vi.fn() };
        const w = await load({ windows: [front] });
        await fire(w.listeners.get('push'), pushOf({ v: 2, t: 'T1' }));
        expect(front.postMessage).toHaveBeenCalledWith({ type: 'anotherim:push' });
        const behind = { focused: false, visibilityState: 'hidden', postMessage: vi.fn() };
        const b = await load({ windows: [behind] });
        await fire(b.listeners.get('push'), pushOf({ v: 2, t: 'T1' }));
        expect(behind.postMessage).toHaveBeenCalledWith({ type: 'anotherim:push' });
    });

    it('shows nothing while a window of the app is open and in front', async () => {
        const w = await load({ windows: [{ focused: true, visibilityState: 'visible' }] });
        await fire(w.listeners.get('push'), pushOf({ v: 2, t: 'T1' }));
        expect(w.shown).toHaveLength(0);
        const behind = await load({ windows: [{ focused: false, visibilityState: 'hidden' }] });
        await fire(behind.listeners.get('push'), pushOf({ v: 2, t: 'T1' }));
        expect(behind.shown).toHaveLength(1);
    });
});

describe('what the worker’s notices told of', () => {
    const push = { data: { json: () => ({ v: 2, kind: 'message', t: 'T1', enc: 'x' }) } };
    beforeEach(() => {
        rec.privateKey = {} as CryptoKey;
        summary.now = { v: 2, kind: 'message', account: rec.acc, chat: 'bob@another.im', id: 'm1', archive_id: 'A1', t: 7, count: 2 };
        told.put.mockReset();
    });
    afterEach(() => void (rec.privateKey = null));

    it('is kept once the notice is up, and a page that is here hidden hears of it', async () => {
        const behind = { focused: false, visibilityState: 'hidden', postMessage: vi.fn() };
        const w = await load({ windows: [behind] });
        told.put.mockImplementation(async () => void expect(w.shown).toHaveLength(1));
        await fire(w.listeners.get('push'), push);
        expect(told.put).toHaveBeenCalledWith(expect.objectContaining({ acc: rec.acc, chat: 'bob@another.im', id: 'A1', t: 7, count: 2 }));
        expect(behind.postMessage.mock.calls.map(([m]) => m)).toEqual([{ type: 'anotherim:push' }, { type: 'anotherim:push-told' }]);
        // Not kept: the notice stands all the same.
        told.put.mockRejectedValue(new Error('idb'));
        await fire(w.listeners.get('push'), push);
        expect(w.shown).toHaveLength(2);
    });

    it('is nothing where the page in front tells of it itself', async () => {
        const w = await load({ windows: [{ focused: true, visibilityState: 'visible' }] });
        await fire(w.listeners.get('push'), push);
        expect(told.put).not.toHaveBeenCalled();
    });
});

describe('the service worker’s subscription change and notice click', () => {
    it('subscribes again, marks the records stale and wakes every open page', async () => {
        const a = { postMessage: vi.fn() };
        const b = { postMessage: vi.fn() };
        const w = await load({ windows: [a, b] });
        await fire(w.listeners.get('pushsubscriptionchange'), { oldSubscription: null });
        expect(w.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) });
        expect(store.put).toHaveBeenCalledWith({ ...rec, stale: true });
        expect(a.postMessage).toHaveBeenCalledWith({ type: 'anotherim:push-changed' });
        expect(b.postMessage).toHaveBeenCalledWith({ type: 'anotherim:push-changed' });
    });

    it('raises an open window on the chat a clicked notice was for', async () => {
        const win = { postMessage: vi.fn(), focus: vi.fn(async () => undefined) };
        const w = await load({ windows: [win] });
        const close = vi.fn();
        await fire(w.listeners.get('notificationclick'), { notification: { close, data: { acc: 'ann@another.im', jid: 'bob@another.im' } } });
        expect(close).toHaveBeenCalled();
        expect(win.postMessage).toHaveBeenCalledWith({ type: 'anotherim:open-chat', acc: 'ann@another.im', jid: 'bob@another.im' });
        expect(win.focus).toHaveBeenCalled();
        expect(w.self.clients.openWindow).not.toHaveBeenCalled();
    });

    it('opens the app on the chat when no window is open, the chat in no request, or on the app alone for a notice without one', async () => {
        const w = await load();
        await fire(w.listeners.get('notificationclick'), { notification: { close: vi.fn(), data: { acc: 'ann@another.im', jid: 'bob@another.im' } } });
        expect(w.self.clients.openWindow).toHaveBeenLastCalledWith('https://web.example/app/#acc=ann%40another.im&chat=bob%40another.im');
        await fire(w.listeners.get('notificationclick'), { notification: { close: vi.fn(), data: null } });
        expect(w.self.clients.openWindow).toHaveBeenLastCalledWith('https://web.example/app/');
    });
});
