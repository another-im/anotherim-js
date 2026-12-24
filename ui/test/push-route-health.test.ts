// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { Push, androidEnv, lastPushWords, pushRoute, type PushEnv } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import { androidCallbacks, type AndroidShell } from '../src/state/android-shell.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Whether push works, as the page can tell (push review H9, M9, M15, PL4):
 * libtacky's word that a registration was refused or taken again, when a
 * push last came, which way pushes come, a re-registration the Android
 * shell asks for after a push it could not decrypt, and the switch turned
 * in another tab.
 */

const ACC = 'ann@example.org';

function env(over: Partial<PushEnv> = {}) {
    const records = new Map<string, PushRecord>();
    let enabled: boolean | null = true;
    const e: PushEnv = {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => null,
        x25519: async () => false,
        keystore: {
            get: async (acc) => records.get(acc),
            put: async (r) => (records.set(r.acc, r), r.acc),
            remove: async (acc) => void records.delete(acc),
            all: async () => [...records.values()],
        },
        enabled: { get: () => enabled, set: (on) => (enabled = on) },
        ...over,
    };
    return e;
}

async function settle(n = 10) {
    for (let i = 0; i < n; i++) await flush();
}

afterEach(() => {
    vi.useRealTimers();
    delete androidCallbacks().__anotherPushChanged;
});

describe("libtacky's word on a registration (push <Refused>, <Accepted>)", () => {
    it('a definitive refusal is the account\'s error, a transient one keeps it on and says it retries, an acceptance clears both', async () => {
        const { transport, backend } = await fakeBackend();
        const push = new Push(new Store(backend), env());
        transport.event('push', '<Refused>', { acc: ACC, serviceJid: 'push.example.org', public: false, step: 'enable', condition: 'forbidden', reason: 'Not allowed here', definitive: true, retry: 0 });
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'error', detail: 'Not allowed here', service: 'push.example.org' });
        transport.event('push', 'Accepted', { acc: ACC, serviceJid: 'push.example.org', public: false });
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'on', detail: '' });
        transport.event('push', 'Refused', { acc: ACC, serviceJid: 'push.example.org', public: false, step: 'enable', condition: 'remote-server-timeout', reason: 'timeout', definitive: false, retry: 120 });
        expect(push.state.accounts[ACC]).toMatchObject({ status: 'on', detail: 'Registration failed, retrying' });
        // Another account's, or one with no account: nothing here.
        transport.event('push', 'Refused', { serviceJid: 'push.example.org', definitive: true, reason: 'x' });
        expect(Object.keys(push.state.accounts)).toEqual([ACC]);
    });
});

describe('when a push last came', () => {
    it('is read from the shell and moves on with each push the worker tells of', async () => {
        let heard: (() => void) | undefined;
        const { backend } = await fakeBackend();
        const push = new Push(new Store(backend), env({ lastPush: async () => 1_000, onPush: (cb) => (heard = cb) }));
        await settle();
        expect(push.state.lastPush).toBe(1_000);
        const before = Date.now();
        heard!();
        expect(push.state.lastPush).toBeGreaterThanOrEqual(before);
    });

    it('is said in words, never a bare zero', () => {
        const now = 10 * 86_400_000;
        expect(lastPushWords(0, now)).toBe('No push received yet');
        expect(lastPushWords(now - 20_000, now)).toBe('Last push: just now');
        expect(lastPushWords(now - 5 * 60_000, now)).toBe('Last push: 5 minutes ago');
        expect(lastPushWords(now - 3 * 3_600_000, now)).toBe('Last push: 3 hours ago');
        expect(lastPushWords(now - 2 * 86_400_000, now)).toBe('Last push: 2 days ago');
    });
});

describe('which way pushes come (M9)', () => {
    it('names Google, the UnifiedPush app, or the browser vendor', () => {
        expect(pushRoute({ route: 'fcm', distributor: '' })).toBe('Google push');
        expect(pushRoute({ route: 'unifiedpush', distributor: 'ntfy' })).toBe('ntfy');
        expect(pushRoute({ route: 'unifiedpush', distributor: '' })).toBe('UnifiedPush');
        expect(pushRoute({ route: '', vendor: 'Mozilla' })).toBe('Mozilla');
        expect(pushRoute({ route: '' })).toBe('');
    });

    it("the Android shell's way is the page's state", async () => {
        const shell: AndroidShell = fakeAndroidShell({ pushStatus: () => JSON.stringify({ available: true, via: 'fcm', last_push: 7 }) });
        const e = androidEnv(shell);
        expect(e.route?.()).toBe('fcm');
        await expect(e.lastPush!()).resolves.toBe(7);
        const { backend } = await fakeBackend();
        const push = new Push(new Store(backend), e);
        expect(push.state.route).toBe('fcm');
    });
});

describe("the Android shell's word that every account registers again (M15)", () => {
    it('reregisters once at start when the shell asks', async () => {
        const shell: AndroidShell = fakeAndroidShell({ pushStatus: () => JSON.stringify({ available: true, reregister: true }) });
        const e = androidEnv(shell);
        const cb = vi.fn();
        e.onSubscriptionChange!(cb);
        await settle();
        expect(cb).toHaveBeenCalledOnce();
    });
});

describe('the push switch turned in another tab (PL4)', () => {
    it('is followed here', async () => {
        let turned: ((on: boolean) => void) | undefined;
        const { backend } = await fakeBackend();
        const push = new Push(new Store(backend), env({ onEnabledChange: (cb) => (turned = cb) }));
        expect(push.state.enabled).toBe(true);
        turned!(false);
        expect(push.state).toMatchObject({ enabled: false, off: true });
        turned!(true);
        expect(push.state).toMatchObject({ enabled: true, off: false });
    });
});
