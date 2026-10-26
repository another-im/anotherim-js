// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PushRecord } from '../src/push/keystore.js';
import { Store } from '../src/state/store.js';
import { KEY_NODE, Push, WEBPUSH_NS, androidEnv, browserEnv, type PushEnv } from '../src/state/push.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Push registrations that end oddly -- the account removed while the target
 * was being declared or as the run failed, a fresh service sweep that fails
 * -- and the two environments' own corners: the Android shell's status that
 * is not JSON and its switch, the browser's support test, its X25519 probe,
 * its switch in a private window, and the service worker's word that the
 * subscription changed.
 */

const VAPID = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
const ANN = 'ann@another.im';

function registration() {
    let current: string | null = null;
    const sub = () => ({
        endpoint: current!,
        options: { applicationServerKey: null },
        toJSON: () => ({ endpoint: current!, keys: { p256dh: 'BP256', auth: 'AUTH' } }),
        unsubscribe: async () => ((current = null), true),
    });
    return {
        pushManager: {
            subscribe: async () => ((current = 'https://push.example.net/wpush/abc'), sub()),
            getSubscription: async () => (current ? sub() : null),
        },
    } as unknown as ServiceWorkerRegistration;
}

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const records = new Map<string, PushRecord>();
    const env: PushEnv = {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => registration(),
        x25519: async () => true,
        keystore: {
            get: async (acc) => records.get(acc),
            put: async (r) => (records.set(r.acc, r), r.acc),
            remove: async (acc) => void records.delete(acc),
            all: async () => [...records.values()],
        },
        enabled: { get: () => false, set: () => undefined },
    };
    return { transport, push: new Push(store, env), records };
}

async function settle(n = 20) {
    for (let i = 0; i < n; i++) await flush();
}

const SERVICES = [{ jid: 'push.another.im', features: [WEBPUSH_NS] }];
const KEY_FORM = { status: 'completed', form: { fields: [{ var: 'vapid-public-key', value: [VAPID] }] } };

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('a registration that outlives its account', () => {
    it('withdraws the target it had just declared, and keeps nothing', async () => {
        const { transport, push, records } = await setup();
        expect(push.mirror).toBeNull();
        const done = push.register(ANN);
        await settle();
        transport.answer('search', 'services', SERVICES);
        await settle();
        expect(transport.calls('adhoc', 'execute')[0]?.[0]).toMatchObject({ node: KEY_NODE });
        transport.answer('adhoc', 'execute', KEY_FORM);
        await settle();
        const [declared] = transport.calls('push', 'set_target').at(-1)!;
        void push.forget(ANN);
        await settle();
        transport.answer('push', 'set_target', '');
        await done;
        expect(transport.calls('push', 'remove_target').map(([a]) => a)).toEqual([{ acc: ANN, serviceJid: 'push.another.im', node: declared.node }]);
        expect(records.has(ANN)).toBe(false);
        expect(push.state.accounts[ANN]).toBeUndefined();
    });

    it('says no error for a run that failed after its account went', async () => {
        const { transport, push, records } = await setup();
        const done = push.register(ANN);
        await settle();
        transport.answer('search', 'services', SERVICES);
        await settle();
        void push.forget(ANN);
        await settle();
        transport.fail('adhoc', 'execute', 'service-unavailable');
        await done;
        expect(push.state.accounts[ANN]).toBeUndefined();
        expect(records.has(ANN)).toBe(false);
        expect(transport.calls('push', 'set_target')).toEqual([]);
    });
});

describe('the service search', () => {
    it('ends the registration in error when the fresh sweep fails', async () => {
        const { transport, push } = await setup();
        const done = push.register(ANN);
        await settle();
        // Nothing cached: a fresh sweep is asked for, and it fails.
        transport.answer('search', 'services', []);
        await settle();
        expect(transport.calls('search', 'services').at(-1)?.[0]).toEqual({ acc: ANN, refresh: 1 });
        transport.fail('search', 'services', 'item-not-found');
        await done;
        expect(push.state.accounts[ANN]).toMatchObject({ status: 'error' });
        expect(push.state.accounts[ANN]!.detail).toContain('item-not-found');
    });
});

describe("the Android app's environment", () => {
    it('reads a status that is not JSON as nothing, and keeps the switch where the browser would', async () => {
        const shell = fakeAndroidShell({ pushStatus: () => 'not json' });
        const env = androidEnv(shell);
        expect(env.supported()).toBe(false);
        expect(env.shell!.via!()).toBe('');
        env.enabled.set(true);
        expect(env.enabled.get()).toBe(true);
        expect(localStorage.getItem('anotherim.push')).toBe('1');
        env.enabled.set(false);
        expect(env.enabled.get()).toBe(false);
        expect(localStorage.getItem('anotherim.push')).toBe('0');
    });
});

describe("the browser's environment", () => {
    function supportedWindow() {
        const listeners: Array<(e: MessageEvent) => void> = [];
        const worker = {
            getRegistration: async () => registration(),
            addEventListener: (_: string, fn: (e: MessageEvent) => void) => void listeners.push(fn),
        };
        Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
        Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
        vi.stubGlobal('PushManager', class {});
        vi.stubGlobal('Notification', { permission: 'default', requestPermission: async () => 'granted' });
        return listeners;
    }

    afterEach(() => {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
        Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    });

    it('is supported in a secure page with a service worker, and hears the subscription change', async () => {
        const listeners = supportedWindow();
        const env = browserEnv();
        expect(env.supported()).toBe(true);
        expect(env.permission()).toBe('default');
        expect(await env.requestPermission()).toBe('granted');
        expect(await env.registration()).not.toBeNull();
        const changed = vi.fn();
        env.onSubscriptionChange!(changed);
        listeners[0]!({ data: { type: 'something-else' } } as MessageEvent);
        listeners[0]!({ data: null } as MessageEvent);
        expect(changed).not.toHaveBeenCalled();
        listeners[0]!({ data: { type: 'anotherim:push-changed' } } as MessageEvent);
        expect(changed).toHaveBeenCalledOnce();
    });

    it('is not supported in the desktop shell, and hears nothing there', async () => {
        const listeners = supportedWindow();
        (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
        try {
            const env = browserEnv();
            expect(env.supported()).toBe(false);
            expect(await env.registration()).toBeNull();
            env.onSubscriptionChange!(() => undefined);
            expect(listeners).toEqual([]);
        } finally {
            delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
        }
    });

    it('tells whether this browser has X25519', async () => {
        const env = browserEnv();
        vi.spyOn(crypto.subtle, 'generateKey').mockResolvedValueOnce({} as CryptoKeyPair);
        expect(await env.x25519()).toBe(true);
        vi.spyOn(crypto.subtle, 'generateKey').mockRejectedValueOnce(new DOMException('no', 'NotSupportedError'));
        expect(await env.x25519()).toBe(false);
    });

    it('has no switch in a private window, and push goes on regardless', () => {
        const env = browserEnv();
        const refuse = () => {
            throw new DOMException('denied', 'SecurityError');
        };
        vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
        expect(env.enabled.get()).toBeNull();
        expect(() => env.enabled.set(true)).not.toThrow();
    });
});
