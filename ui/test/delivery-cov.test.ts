// @vitest-environment happy-dom
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Delivery, androidDeliveryEnv, androidPushAvailable, desktopDeliveryEnv, seenFlag, type DeliveryEnv, type PushLike } from '../src/state/delivery.js';
import type { PushState } from '../src/state/push.js';
import { Store } from '../src/state/store.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { fakeBackend } from './fake-transport.js';

/*
 * The delivery controller's remaining levers -- the Android service turned
 * off again, the notification permission asked alone -- and the
 * environments' edges: a shell status that is not JSON, a browser whose
 * storage cannot even be reached, and the desktop shell's two background
 * commands.
 */

/** The shell's commands, through Tauri's own IPC mock. */
const invoke = vi.fn();

const ACC = 'ann@another.im';

function fakePush(state: PushState = { enabled: false, permission: 'unsupported', accounts: {} }): PushLike {
    return { state, subscribe: () => () => undefined, enable: async () => undefined, register: async () => undefined };
}

async function plainStore() {
    const { backend } = await fakeBackend();
    return new Store(backend);
}

afterEach(() => {
    invoke.mockReset();
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('Android', () => {
    it('turns the background service off again, and asks for notifications alone', async () => {
        const store = await plainStore();
        let service = true;
        let allowed = false;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => false,
            android: {
                status: () => ({ exempt: true, service }),
                requestExemption: () => undefined,
                setService: (on) => void (service = on),
                notificationsAllowed: () => allowed,
                requestNotifications: async () => (allowed = true),
            },
            seen: seenFlag(null),
        };
        const d = new Delivery(store, fakePush(), env);
        expect(d.platform).toBe('android');
        expect(d.assessment.path).toBe('background');
        const told: string[] = [];
        d.subscribe(() => told.push(d.assessment.path));
        d.stopBackground();
        expect(service).toBe(false);
        expect(d.assessment.path).toBe('none');
        expect(told).toEqual(['none']);
        expect(await d.allowNotifications()).toBe(true);
        expect(d.assessment.notifications).toBe(true);
    });

    it('has no notification permission to ask for off Android', async () => {
        const store = await plainStore();
        const d = new Delivery(store, fakePush(), { platform: 'browser', pushSupported: () => true, seen: seenFlag(null) });
        expect(await d.allowNotifications()).toBe(false);
        d.stopBackground();
        expect(d.platform).toBe('browser');
    });

    it('reads a push status that is not JSON as no distributor', () => {
        const shell = fakeAndroidShell({ pushStatus: () => '<html>' });
        expect(androidPushAvailable(shell)).toBe(false);
        expect(androidDeliveryEnv(shell, seenFlag(null)).pushSupported()).toBe(false);
    });
});

describe('the one-time flag', () => {
    it('lives in memory where the storage cannot be reached', () => {
        const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            get() {
                throw new DOMException('denied', 'SecurityError');
            },
        });
        try {
            const seen = seenFlag();
            expect(seen.get()).toBe(false);
            seen.set();
            expect(seen.get()).toBe(true);
        } finally {
            if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
        }
    });
});

describe('the desktop shell', () => {
    beforeEach(() => mockIPC((cmd, args) => invoke(cmd, args)));
    const wire = (over: Record<string, boolean> = {}) => ({
        hide_on_close: false,
        hide_on_close_available: true,
        autostart: false,
        autostart_available: true,
        ...over,
    });

    it("reads the background settings from the shell, and sets one at a time, the other left as it is", async () => {
        invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
            if (cmd === 'background_status') return wire();
            if (cmd === 'background_set') return wire({ hide_on_close: args?.hideOnClose === true, autostart: args?.autostart === true });
            throw new Error(`no ${cmd}`);
        });
        const store = await plainStore();
        const env = await desktopDeliveryEnv(() => fakePush({ enabled: true, permission: 'granted', accounts: {} }));
        expect(env.platform).toBe('desktop');
        expect(env.pushSupported()).toBe(true);
        expect(await env.desktop!.status()).toEqual({ hideOnClose: false, hideOnCloseAvailable: true, hideOnCloseWhere: '', autostart: false, autostartAvailable: true, autostartStale: false, notificationsOff: false });
        const d = new Delivery(store, fakePush({ enabled: true, permission: 'granted', accounts: { [ACC]: { status: 'on', detail: '', service: 'p' } } }), env);
        await d.refresh();
        await d.setDesktop({ hideOnClose: true });
        expect(invoke).toHaveBeenCalledWith('background_set', { hideOnClose: true, autostart: null });
        expect(await env.desktop!.set({ autostart: true })).toMatchObject({ autostart: true, hideOnClose: false });
        expect(invoke).toHaveBeenLastCalledWith('background_set', { hideOnClose: null, autostart: true });
    });

    it("reads Windows' word that the app's notifications are off", async () => {
        invoke.mockImplementation(async (cmd: string) => {
            if (cmd === 'background_status') return { ...wire(), notifications_off: true };
            throw new Error(`no ${cmd}`);
        });
        const env = await desktopDeliveryEnv(() => fakePush());
        expect(await env.desktop!.status()).toMatchObject({ notificationsOff: true });
    });

    it('has no push where the connector is not there', async () => {
        const env = await desktopDeliveryEnv(() => fakePush());
        expect(env.pushSupported()).toBe(false);
    });
});
