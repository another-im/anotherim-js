// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import {
    Delivery,
    androidDeliveryEnv,
    androidDistributors,
    androidGoogle,
    assess,
    desktopDistributors,
    seenFlag,
    type Assessment,
    type DeliveryEnv,
    type AndroidDistributors,
    type DeliveryInput,
    type PushLike,
} from '../src/state/delivery.js';
import type { PushState } from '../src/state/push.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import '../src/views/sheets/server-info.js';
import { deliveryLine } from '../src/views/delivery-sheet.js';
import '../src/views/overlays.js';
import '../src/views/chat-list.js';
import '../src/views/preferences.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimDeliverySheet } from '../src/views/delivery-sheet.js';
import type { AndroidBackground } from '../src/state/delivery.js';
import { fakeBackend, flush } from './fake-transport.js';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * Will a message reach this device while the app is closed (state/delivery.ts)?
 * The rule as a table per platform, the controller's first-run gate, and
 * the three places the answer shows: the banner over the chat list, the
 * step it opens, and the Preferences row.
 */

const ACC = 'ann@another.im';
const ACC2 = 'ann@other.example';

function pushState(over: Partial<PushState> = {}, status: Record<string, PushState['accounts'][string]['status']> = { [ACC]: 'on' }): PushState {
    const accounts: PushState['accounts'] = {};
    for (const [acc, st] of Object.entries(status)) accounts[acc] = { status: st, detail: st === 'error' ? 'boom' : '', service: 'push.another.im' };
    return { enabled: true, permission: 'granted', accounts, ...over };
}

function input(over: Partial<DeliveryInput>): DeliveryInput {
    return { platform: 'browser', accounts: [ACC], push: pushState(), pushSupported: true, ...over };
}

const brief = (a: Assessment) => [a.path, a.pushProblem, a.warn] as const;

describe('assess: Android', () => {
    const android = (over: Partial<DeliveryInput>) => assess(input({ platform: 'android', android: { exempt: false, service: false }, notifications: true, ...over }));

    it('is push with a distributor installed and every account registered', () => {
        expect(brief(android({}))).toEqual(['push', '', false]);
    });

    it('is none without a distributor and without the background service, and warns', () => {
        const a = android({ pushSupported: false });
        expect(brief(a)).toEqual(['none', 'no-distributor', true]);
    });

    it('is background with the service on and the exemption granted; shaky without the exemption', () => {
        expect(brief(android({ pushSupported: false, android: { exempt: true, service: true } }))).toEqual(['background', 'no-distributor', false]);
        expect(brief(android({ pushSupported: false, android: { exempt: false, service: true } }))).toEqual(['background', 'no-distributor', true]);
    });

    it('is off with a distributor but no notification permission, so push never registered', () => {
        const a = android({ push: pushState({ permission: 'default', enabled: false }, {}), notifications: false });
        expect(brief(a)).toEqual(['none', 'off', true]);
        expect(a.notifications).toBe(false);
    });

    it('names the account whose server offers no push service, and the failed registration\'s detail', () => {
        const none = android({ accounts: [ACC, ACC2], push: pushState({}, { [ACC]: 'on', [ACC2]: 'no-service' }) });
        expect(brief(none)).toEqual(['none', 'no-service', true]);
        expect(none.failing).toEqual([ACC2]);
        const failed = android({ push: pushState({}, { [ACC]: 'error' }) });
        expect([failed.pushProblem, failed.detail]).toEqual(['error', 'boom']);
    });

    it('is pending while a registration is being made, and warns about nothing then', () => {
        expect(brief(android({ push: pushState({}, { [ACC]: 'working' }) }))).toEqual(['pending', '', false]);
        expect(brief(android({ accounts: [] }))).toEqual(['pending', '', false]);
    });

    // The user, 2026-10-13: "when Android app wakes from sleep it says that push is not enabled but they are".
    it('is pending, not off, for an account whose push has not answered yet in this page (the phone woke, the page started afresh)', () => {
        expect(brief(android({ push: pushState({}, {}) }))).toEqual(['pending', '', false]);
    });

    it('warns when push is on but notices may not be shown, and takes the permission from the bridge, not the push state', () => {
        // No distributor: the push permission reads `unsupported` whatever POST_NOTIFICATIONS says.
        const granted = android({ pushSupported: false, push: pushState({ permission: 'unsupported', enabled: false }, {}), android: { exempt: true, service: true }, notifications: true });
        expect(brief(granted)).toEqual(['background', 'no-distributor', false]);
        const refused = android({ android: { exempt: true, service: true }, notifications: false });
        expect(brief(refused)).toEqual(['push', '', true]);
    });

    it('has no background path on a shell older than the page', () => {
        const a = android({ pushSupported: false, android: null });
        expect(brief(a)).toEqual(['none', 'no-distributor', true]);
        expect(a.android).toBeNull();
    });
});

describe('assess: Android, the push app (the owner\'s report, 2026-12-06: Monocles beside ntfy)', () => {
    const NTFY = { id: 'io.heckel.ntfy', label: 'ntfy', embedded: false };
    const MONOCLES = { id: 'de.monocles.chat', label: 'monocles chat', embedded: true };
    const ds = (over: Partial<AndroidDistributors> = {}): AndroidDistributors => ({ list: [MONOCLES, NTFY], current: 'io.heckel.ntfy', choose: false, suggested: '', ...over });
    const android = (over: Partial<DeliveryInput>) => assess(input({ platform: 'android', android: { exempt: false, service: false }, notifications: true, ...over }));

    it('is push through the one in use, the distributors kept for the pick', () => {
        const a = android({ distributors: ds() });
        expect(brief(a)).toEqual(['push', '', false]);
        expect(a.distributors).toEqual(ds());
    });

    it('asks the reader to choose while none is settled on, and warns, whatever the accounts said', () => {
        const a = android({ distributors: ds({ current: '', choose: true }), push: pushState({}, { [ACC]: 'error' }) });
        expect(brief(a)).toEqual(['none', 'choose', true]);
        expect(brief(android({ distributors: ds({ current: '', choose: true }), android: { exempt: true, service: true } }))).toEqual(['background', 'choose', false]);
    });

    it('asks only once push is on, and never over Google push picked', () => {
        expect(android({ distributors: ds({ choose: true }), push: pushState({ permission: 'default', enabled: false }, {}) }).pushProblem).toBe('off');
        expect(android({ distributors: ds({ choose: true }), google: { offered: true, chosen: true } }).pushProblem).toBe('');
    });

    it('keeps no distributors anywhere but Android, nor an empty list', () => {
        expect(assess(input({ platform: 'browser', distributors: ds() })).distributors).toBeNull();
        expect(android({ distributors: ds({ list: [] }) }).distributors).toBeNull();
    });

    it('reads the shell\'s list, the one in use and the ask; nothing from an older shell', () => {
        const said = JSON.stringify({
            available: true,
            distributor: '',
            choose: true,
            suggested: 'io.heckel.ntfy',
            distributors: [{ id: 'de.monocles.chat', label: 'monocles chat', embedded: true }, { id: 'io.heckel.ntfy', label: '', embedded: false }, { label: 'no id' }],
        });
        expect(androidDistributors(() => said)).toEqual({
            list: [MONOCLES, { id: 'io.heckel.ntfy', label: 'io.heckel.ntfy', embedded: false }],
            current: '',
            choose: true,
            suggested: 'io.heckel.ntfy',
        });
        expect(androidDistributors(() => JSON.stringify({ available: true, distributor: 'io.heckel.ntfy' }))).toBeNull();
        expect(androidDistributors(() => 'not json')).toBeNull();
    });
});

describe('assess: the desktop', () => {
    const desktop = (over: Partial<DeliveryInput>) =>
        assess(input({ platform: 'desktop', desktop: { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true }, ...over }));

    it('is push with a distributor on the bus, none without one, background when the window hides on close', () => {
        expect(brief(desktop({}))).toEqual(['push', '', false]);
        expect(brief(desktop({ pushSupported: false }))).toEqual(['none', 'no-distributor', true]);
        expect(brief(desktop({ pushSupported: false, desktop: { hideOnClose: true, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true } }))).toEqual([
            'background',
            'no-distributor',
            false,
        ]);
        // Hiding on close is the tray's "Stay connected when closed": with no tray icon shown it does not act, closing quits.
        expect(brief(desktop({ pushSupported: false, desktop: { hideOnClose: true, hideOnCloseAvailable: false, autostart: false, autostartAvailable: true } }))).toEqual(['none', 'no-distributor', true]);
    });

    it('never asks about notifications: the shell shows its own', () => {
        expect(desktop({ push: pushState({ permission: 'default' }) }).notifications).toBe(true);
    });

    it("warns when Windows has the app's notifications off, the tray keeping it connected or not", () => {
        const off = desktop({ pushSupported: false, desktop: { hideOnClose: true, hideOnCloseAvailable: true, autostart: true, autostartAvailable: true, notificationsOff: true } });
        expect(off.notifications).toBe(false);
        expect(brief(off)).toEqual(['background', 'no-distributor', true]);
    });

    it('is none before the shell has answered, with a distributor the registration failed on', () => {
        expect(brief(desktop({ desktop: null, push: pushState({}, { [ACC]: 'error' }) }))).toEqual(['none', 'error', true]);
    });

    it('asks which distributor when several are on the bus and none was picked (B2-L1)', () => {
        const several = desktopDistributors({ available: true, distributor: '', choose: true, distributors: ['org.unifiedpush.Distributor.aaa', 'org.unifiedpush.Distributor.kde'] });
        expect(several).toEqual({
            list: [
                { id: 'org.unifiedpush.Distributor.aaa', label: 'aaa', embedded: false },
                { id: 'org.unifiedpush.Distributor.kde', label: 'kde', embedded: false },
            ],
            current: '',
            choose: true,
            suggested: '',
        });
        const a = desktop({ distributors: several, push: pushState({}, { [ACC]: 'error' }) });
        expect(brief(a)).toEqual(['none', 'choose', true]);
        expect(a.distributors).toBe(several);
        const picked = desktopDistributors({ distributor: 'org.unifiedpush.Distributor.kde', choose: false, distributors: ['org.unifiedpush.Distributor.kde'] });
        expect(brief(desktop({ distributors: picked }))).toEqual(['push', '', false]);
        // None listed, an older shell, or no answer.
        expect(desktopDistributors({ available: false, distributor: '', distributors: [] })).toBeNull();
        expect(desktopDistributors({ available: true, distributor: 'x' })).toBeNull();
        expect(desktopDistributors(null)).toBeNull();
    });
});

describe('assess: a browser', () => {
    const browser = (over: Partial<DeliveryInput>) => assess(input(over));

    it('is push with the permission granted and every account on, and none for everything else', () => {
        expect(brief(browser({}))).toEqual(['push', '', false]);
        expect(brief(browser({ pushSupported: false, push: pushState({ permission: 'unsupported', enabled: false }, {}) }))).toEqual(['none', 'unsupported', true]);
        expect(brief(browser({ push: pushState({ permission: 'denied', enabled: false }, {}) }))).toEqual(['none', 'denied', true]);
        expect(brief(browser({ push: pushState({ permission: 'default', enabled: false }, {}) }))).toEqual(['none', 'off', true]);
        expect(brief(browser({ push: pushState({}, { [ACC]: 'no-service' }) }))).toEqual(['none', 'no-service', true]);
    });

    it('carries whether the page is secure, for the sentence', () => {
        expect(browser({ secure: false }).secure).toBe(false);
        expect(browser({}).secure).toBe(true);
    });
});

/** A push controller the test steers by hand. */
function fakePush(state: PushState = pushState()): PushLike & { set(s: PushState): void; enabled: string[][]; registered: string[]; turnedOn: string[][]; disabled: number } {
    const listeners = new Set<(s: PushState) => void>();
    const p = {
        state,
        enabled: [] as string[][],
        registered: [] as string[],
        turnedOn: [] as string[][],
        disabled: 0,
        async disable() {
            p.disabled++;
            p.set({ ...p.state, enabled: false, off: true });
        },
        async turnOn(accounts: string[]) {
            p.turnedOn.push(accounts);
            p.set({ ...p.state, enabled: true, off: false });
        },
        subscribe(fn: (s: PushState) => void) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        set(s: PushState) {
            p.state = s;
            for (const fn of [...listeners]) fn(s);
        },
        async enable(accounts: string[]) {
            p.enabled.push(accounts);
            p.set({ ...p.state, permission: 'granted', enabled: true });
        },
        async register(acc: string) {
            p.registered.push(acc);
        },
    };
    return p;
}

function memorySeen(seen = false): DeliveryEnv['seen'] {
    return { get: () => seen, set: () => (seen = true) };
}

/**
 * A store over the fake transport, begun, with these accounts listed: every
 * request `begin` makes on its way to the account list answered, in order.
 */
async function storeWith(accounts = [ACC]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    const answered = new Set<number>();
    const answers: Record<string, unknown> = { 'storage.status': 'open', 'setting.get': '', 'audio.engine': 'native', 'account.list': accounts };
    for (let i = 0; i < 8; i++) {
        await flush();
        for (const f of transport.sent) {
            const token = f[3] as number | undefined;
            const key = `${f[0]}.${f[1]}`;
            if (token === undefined || answered.has(token)) continue;
            if (key === 'setting.get_many') {
                answered.add(token);
                const keys = (f[2] as { keys?: string[] }).keys ?? [];
                transport.deliver(['result', token, Object.fromEntries(keys.map((k) => [k, '']))]);
                continue;
            }
            if (!(key in answers)) continue;
            answered.add(token);
            transport.deliver(['result', token, answers[key] as never]);
        }
    }
    expect(store.state.accounts).toEqual(accounts);
    return { transport, store };
}

describe('Delivery', () => {
    afterEach(() => vi.useRealTimers());

    it('opens the step once, after the first account connects and the registration has settled, and never again', async () => {
        const { transport, store } = await storeWith();
        const push = fakePush(pushState({}, { [ACC]: 'working' }));
        const d = new Delivery(store, push, { platform: 'browser', pushSupported: () => true, seen: memorySeen() });
        d.watchFirstRun();
        expect(store.ui.state.sheets).toEqual([]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        // Still registering: the step waits rather than show "Checking…".
        expect(store.ui.state.sheets).toEqual([]);
        push.set(pushState({}, { [ACC]: 'no-service' }));
        await flush();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['delivery', { firstRun: true }]]);
        expect(d.firstRunDue).toBe(false);
        store.ui.closeAll();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('shows what it has after ten seconds of a registration that never settles', async () => {
        const { transport, store } = await storeWith();
        vi.useFakeTimers();
        const push = fakePush(pushState({}, { [ACC]: 'working' }));
        new Delivery(store, push, { platform: 'browser', pushSupported: () => true, seen: memorySeen() }).watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await vi.advanceTimersByTimeAsync(9_000);
        expect(store.ui.state.sheets).toEqual([]);
        await vi.advanceTimersByTimeAsync(1_100);
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['delivery']);
    });

    it('does not open the step on a device that has seen it', async () => {
        const { transport, store } = await storeWith();
        new Delivery(store, fakePush(), { platform: 'browser', pushSupported: () => true, seen: memorySeen(true) }).watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('re-assesses on push and store changes, and tells its listeners only when the answer changed', async () => {
        const { store } = await storeWith();
        const push = fakePush(pushState({ permission: 'default', enabled: false }, {}));
        const d = new Delivery(store, push, { platform: 'browser', pushSupported: () => true, seen: memorySeen() });
        const seen: string[] = [];
        d.subscribe(() => seen.push(d.assessment.path));
        expect(brief(d.assessment)).toEqual(['none', 'off', true]);
        push.set(pushState({ permission: 'default', enabled: false }, {}));
        expect(seen).toEqual([]);
        push.set(pushState());
        expect(seen).toEqual(['push']);
    });

    it('leaves a disabled account out: it never registers, so it no longer holds the answer at pending and hides the banner', async () => {
        const { transport, store } = await storeWith([ACC, ACC2]);
        // ACC2 was disconnected: disabled, so it never connects and push never answers for it.
        const push = fakePush(pushState({}, { [ACC]: 'error' }));
        const d = new Delivery(store, push, { platform: 'browser', pushSupported: () => true, seen: memorySeen() });
        // Until the enabled set is read every account counts, as before.
        expect(brief(d.assessment)).toEqual(['pending', '', false]);
        const ask = transport.sent.find((f) => f[0] === 'account' && f[1] === 'list' && (f[2] as { enabled?: number }).enabled === 1);
        transport.deliver(['result', ask![3] as number, [ACC] as never]);
        await flush();
        expect(brief(d.assessment)).toEqual(['none', 'error', true]);
        expect(d.assessment.failing).toEqual([ACC]);
        await d.enablePush();
        expect(push.enabled).toEqual([[ACC]]);
        // Reconnected: it counts again, and is being found out until push answers for it.
        transport.event('account', 'Enabled', { acc: ACC2 });
        await flush();
        expect(brief(d.assessment)).toEqual(['pending', '', false]);
    });

    it('warns over an account for its own registration and this device, not for another account\'s', async () => {
        const { transport, store } = await storeWith([ACC, ACC2]);
        const push = fakePush(pushState({}, { [ACC]: 'working', [ACC2]: 'error' }));
        const d = new Delivery(store, push, { platform: 'browser', pushSupported: () => true, seen: memorySeen() });
        const ask = transport.sent.find((f) => f[0] === 'account' && f[1] === 'list' && (f[2] as { enabled?: number }).enabled === 1);
        transport.deliver(['result', ask![3] as number, [ACC, ACC2] as never]);
        await flush();
        // ACC still registering holds the answer over every account at pending; ACC2's own failure warns over ACC2.
        expect(brief(d.assessment)).toEqual(['pending', '', false]);
        expect([d.warnsFor(ACC), d.warnsFor(ACC2), d.warnsFor('')]).toEqual([false, true, false]);
        let told = 0;
        d.subscribe(() => told++);
        // ACC registers: the answer over every account is now none, but over ACC it is good.
        push.set(pushState({}, { [ACC]: 'on', [ACC2]: 'error' }));
        expect(told).toBe(1);
        expect([d.warnsFor(ACC), d.warnsFor(ACC2), d.warnsFor('')]).toEqual([false, true, true]);
        // Told when only one account's own answer changed, the answer over every account staying pending.
        push.set(pushState({}, { [ACC]: 'error', [ACC2]: 'working' }));
        const before = told;
        push.set(pushState({}, { [ACC]: 'on', [ACC2]: 'working' }));
        expect(brief(d.assessment)).toEqual(['pending', '', false]);
        expect(told).toBe(before + 1);
        expect([d.warnsFor(ACC), d.warnsFor(ACC2)]).toEqual([false, false]);
        // An account not listed has the answer over every account.
        expect(d.warnsFor('nobody@another.im')).toBe(false);
    });

    it('warns over every account for this device\'s reasons, a disabled one included', async () => {
        const { transport, store } = await storeWith([ACC, ACC2]);
        const d = new Delivery(store, fakePush(pushState({}, { [ACC]: 'on' })), { platform: 'browser', pushSupported: () => false, seen: memorySeen() });
        const ask = transport.sent.find((f) => f[0] === 'account' && f[1] === 'list' && (f[2] as { enabled?: number }).enabled === 1);
        transport.deliver(['result', ask![3] as number, [ACC] as never]);
        await flush();
        expect([d.warnsFor(ACC), d.warnsFor(ACC2), d.warnsFor('')]).toEqual([true, true, true]);
    });

    it('Android: allowing the background asks for notifications first, starts the service, then opens the system dialog; the answer is a status change', async () => {
        const { store } = await storeWith();
        const calls: string[] = [];
        let exempt = false;
        let service = false;
        let allowed = false;
        let onChange: (() => void) | undefined;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => false,
            android: {
                status: () => ({ exempt, service }),
                requestExemption: () => void calls.push('exemption'),
                setService: (on) => {
                    calls.push(`service:${on}`);
                    service = on;
                },
                notificationsAllowed: () => allowed,
                requestNotifications: async () => {
                    calls.push('notifications');
                    allowed = true;
                    return true;
                },
            },
            seen: memorySeen(),
            onChange: (cb) => (onChange = cb),
        };
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), env);
        expect(brief(d.assessment)).toEqual(['none', 'no-distributor', true]);
        await d.allowBackground();
        expect(calls).toEqual(['notifications', 'service:true', 'exemption']);
        // The service is on, the exemption not yet: shaky.
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', true]);
        exempt = true;
        onChange!();
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', false]);
        // Exempt already: the dialog is not opened again.
        await d.allowBackground();
        expect(calls.filter((c) => c === 'exemption')).toHaveLength(1);
        d.stopBackground();
        expect(brief(d.assessment)).toEqual(['none', 'no-distributor', true]);
    });

    it('the desktop: reads the shell\'s settings on construction and writes them back', async () => {
        const { store } = await storeWith();
        let settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true };
        const env: DeliveryEnv = {
            platform: 'desktop',
            pushSupported: () => false,
            desktop: {
                status: async () => settings,
                set: async (part) => (settings = { ...settings, ...part }),
            },
            seen: memorySeen(),
        };
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), env);
        await flush();
        expect(brief(d.assessment)).toEqual(['none', 'no-distributor', true]);
        await d.setDesktop({ hideOnClose: true });
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', false]);
        expect(d.assessment.desktop).toEqual({ hideOnClose: true, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true });
    });

    it("the desktop: a distributor picked is the shell's to keep, then every account registers through it", async () => {
        const { store } = await storeWith([ACC, ACC2]);
        const ids = ['org.unifiedpush.Distributor.aaa', 'org.unifiedpush.Distributor.kde'];
        let ds = desktopDistributors({ distributor: '', choose: true, distributors: ids });
        const picks: string[] = [];
        const env: DeliveryEnv = {
            platform: 'desktop',
            pushSupported: () => true,
            desktop: {
                status: async () => ({ hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true }),
                set: async () => null,
                distributors: () => ds,
                chooseDistributor: async (id) => {
                    picks.push(id);
                    ds = desktopDistributors({ distributor: id, choose: false, distributors: ids });
                },
                refresh: async () => undefined,
            },
            seen: memorySeen(true),
        };
        const push = fakePush(pushState({}, { [ACC]: 'error', [ACC2]: 'error' }));
        const d = new Delivery(store, push, env);
        await flush();
        expect(d.assessment.pushProblem).toBe('choose');
        await d.chooseDistributor('org.unifiedpush.Distributor.kde');
        expect(picks).toEqual(['org.unifiedpush.Distributor.kde']);
        expect(push.enabled).toEqual([[ACC, ACC2]]);
        expect(push.registered).toEqual([]);
        expect(d.assessment.distributors!.current).toBe('org.unifiedpush.Distributor.kde');
        push.set(pushState({}, { [ACC]: 'on', [ACC2]: 'on' }));
        await flush();
        expect(d.assessment.pushProblem).toBe('');
    });

    it('enables push for every account and retries the failing ones', async () => {
        const { store } = await storeWith([ACC, ACC2]);
        const push = fakePush(pushState({}, { [ACC]: 'on', [ACC2]: 'error' }));
        const d = new Delivery(store, push, { platform: 'browser', pushSupported: () => true, seen: memorySeen() });
        await d.retryPush();
        expect(push.registered).toEqual([ACC2]);
        await d.enablePush();
        expect(push.enabled).toEqual([[ACC, ACC2]]);
    });
});

describe('the Android environment', () => {
    afterEach(() => {
        delete androidCallbacks().__anotherBackgroundChanged;
        delete androidCallbacks().__anotherNotificationPermission;
    });

    function shell(over: Partial<AndroidShell> = {}, push = { available: false }): AndroidShell & { calls: string[] } {
        const calls: string[] = [];
        return fakeAndroidShell({
            calls,
            requestNotifications: () => void calls.push('requestNotifications'),
            pushStatus: () => JSON.stringify(push),
            backgroundStatus: () => JSON.stringify({ exempt: true, service: false }),
            requestBatteryExemption: () => void calls.push('requestBatteryExemption'),
            setConnectedService: (on: boolean) => void calls.push(`setConnectedService:${on}`),
            ...over,
        });
    }

    it('reads the bridge, drives it, and hears the shell\'s change callback', async () => {
        const sh = shell();
        const env = androidDeliveryEnv(sh, memorySeen());
        expect(env.platform).toBe('android');
        expect(env.pushSupported()).toBe(false);
        expect(env.android!.status()).toEqual({ exempt: true, service: false });
        env.android!.requestExemption();
        env.android!.setService(true);
        const asked = env.android!.requestNotifications();
        androidCallbacks().__anotherNotificationPermission!(true);
        await expect(asked).resolves.toBe(true);
        expect(sh.calls).toEqual(['requestBatteryExemption', 'setConnectedService:true', 'requestNotifications']);
        let changed = 0;
        env.onChange!(() => changed++);
        androidCallbacks().__anotherBackgroundChanged!({ exempt: true, service: true });
        expect(changed).toBe(1);
    });

    it('has no background status when the shell\'s answer does not parse, and a distributor makes push supported', () => {
        const sh = shell({ backgroundStatus: () => 'not json' }, { available: true });
        const env = androidDeliveryEnv(sh, memorySeen());
        expect(env.android!.status()).toBeNull();
        expect(env.pushSupported()).toBe(true);
        // Still asked, and the status stays unknown.
        env.android!.requestExemption();
        env.android!.setService(true);
        expect(env.android!.status()).toBeNull();
        expect(sh.calls).toEqual(['requestBatteryExemption', 'setConnectedService:true']);
    });

    it('asks the bridge once, not on every store change, and again when the activity resumes', async () => {
        // pushStatus lists the UnifiedPush distributors, which the connector
        // logs each time: the controller assesses on every backend event, so
        // asking each time filled logcat with "Found distributor" lines.
        let pushReads = 0;
        let statusReads = 0;
        let push = { available: false };
        const sh = shell({
            pushStatus: () => (pushReads++, JSON.stringify(push)),
            backgroundStatus: () => (statusReads++, JSON.stringify({ exempt: false, service: false })),
        });
        const env = androidDeliveryEnv(sh, memorySeen(true));
        const { transport, store } = await storeWith();
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), env);
        const [p0, s0] = [pushReads, statusReads];
        for (let i = 0; i < 50; i++) transport.event('conn', 'State', { acc: ACC, state: i % 2 ? 'connecting' : 'waiting' });
        await flush();
        expect([pushReads, statusReads]).toEqual([p0, s0]);
        expect(d.assessment.pushProblem).toBe('no-distributor');

        // The page's own switch: the status follows without asking.
        d.stopBackground();
        env.android!.setService(true);
        // The fake shell is the build without Google: the switch turned off is kept as no.
        expect(env.android!.status()).toEqual({ exempt: false, service: true, stay: 'no' });
        expect(statusReads).toBe(s0);

        // Back from the system's settings, a distributor installed and the
        // exemption granted: the resume's callback carries the status, and
        // the distributors are listed once more.
        push = { available: true };
        androidCallbacks().__anotherBackgroundChanged!({ exempt: true, service: true });
        expect(env.pushSupported()).toBe(true);
        expect(env.android!.status()).toEqual({ exempt: true, service: true });
        expect([pushReads, statusReads]).toEqual([p0 + 1, s0]);
        expect(d.assessment.pushProblem).toBe('off');
    });

    it('reads Google push from the shell once and again from its answer to a pick', async () => {
        let status = { available: false, google_offered: true, google: false };
        let reads = 0;
        const sh = shell({
            pushStatus: () => (reads++, JSON.stringify(status)),
            pushUseGoogle: (on: boolean) => {
                status = { available: on, google_offered: true, google: on };
                return JSON.stringify(status);
            },
        } as Partial<AndroidShell>);
        const env = androidDeliveryEnv(sh, memorySeen(true));
        expect(reads).toBe(1);
        expect(env.android!.google!()).toEqual({ offered: true, chosen: false });
        expect(env.pushSupported()).toBe(false);
        env.android!.useGoogle!(true);
        expect(env.android!.google!()).toEqual({ offered: true, chosen: true });
        expect(env.pushSupported()).toBe(true);
        expect(reads).toBe(1);
        // Not offered (a distributor, the free build): no Google at all.
        expect(androidGoogle(() => JSON.stringify({ available: true }))).toBeNull();
        expect(androidGoogle(() => 'not json')).toBeNull();
        expect(assess(input({ platform: 'browser', google: { offered: true, chosen: true } })).google).toBeNull();
    });

    it('reads the distributors once, again after a registration answered, and the pick through the bridge', async () => {
        const list = [
            { id: 'de.monocles.chat', label: 'monocles chat', embedded: true },
            { id: 'io.heckel.ntfy', label: 'ntfy', embedded: false },
            { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup', embedded: false },
        ];
        let status: Record<string, unknown> = { available: true, via: 'unifiedpush', distributor: '', choose: true, suggested: 'io.heckel.ntfy', distributors: list };
        let reads = 0;
        const picks: string[] = [];
        const sh = shell({
            pushStatus: () => (reads++, JSON.stringify(status)),
            pushChooseDistributor: (id: string) => {
                picks.push(id);
                status = { ...status, distributor: id, choose: false, chosen: id };
                return JSON.stringify(status);
            },
        } as Partial<AndroidShell>);
        const env = androidDeliveryEnv(sh, memorySeen(true));
        expect(env.android!.distributors!()).toMatchObject({ current: '', choose: true, suggested: 'io.heckel.ntfy' });
        const { store } = await storeWith([ACC, ACC2]);
        const push = fakePush(pushState({}, { [ACC]: 'error', [ACC2]: 'error' }));
        const d = new Delivery(store, push, env);
        expect(d.assessment.pushProblem).toBe('choose');
        const before = reads;
        await d.chooseDistributor('org.unifiedpush.distributor.sunup');
        expect(picks).toEqual(['org.unifiedpush.distributor.sunup']);
        // Push on as from its switch: every account registers with the pick, once.
        expect(push.enabled).toEqual([[ACC, ACC2]]);
        expect(push.registered).toEqual([]);
        expect(d.assessment.distributors!.current).toBe('org.unifiedpush.distributor.sunup');
        // The push state moved: the shell's word read again with it.
        expect(reads).toBeGreaterThan(before);
        push.set(pushState({}, { [ACC]: 'on', [ACC2]: 'on' }));
        expect(d.assessment.pushProblem).toBe('');
    });

    it('drops Google push picked before a distributor is picked, its registrations withdrawn first', async () => {
        const order: string[] = [];
        let google = { offered: true, chosen: true };
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => true,
            android: {
                status: () => ({ exempt: false, service: false }),
                requestExemption: () => undefined,
                setService: () => undefined,
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
                google: () => google,
                useGoogle: (on) => (order.push(`google:${on}`), (google = { offered: true, chosen: on })),
                distributors: () => ({ list: [{ id: 'de.monocles.chat', label: 'monocles chat', embedded: true }], current: '', choose: false, suggested: '' }),
                chooseDistributor: (id) => void order.push(`choose:${id}`),
            },
            seen: memorySeen(true),
        };
        const { store } = await storeWith();
        const push = fakePush();
        push.withdraw = async () => void order.push('withdraw');
        const d = new Delivery(store, push, env);
        await d.chooseDistributor('de.monocles.chat');
        expect(order).toEqual(['withdraw', 'google:false', 'choose:de.monocles.chat']);
        expect(push.enabled).toEqual([[ACC]]);
    });

    it('registers every account again when the distributor in use changes under the page, not on a pick or with push off', async () => {
        let current = 'org.unifiedpush.distributor.sunup';
        const list = [
            { id: 'io.heckel.ntfy', label: 'ntfy', embedded: false },
            { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup', embedded: false },
        ];
        let resumed: (() => void) | undefined;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => true,
            android: {
                status: () => ({ exempt: false, service: false }),
                requestExemption: () => undefined,
                setService: () => undefined,
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
                distributors: () => ({ list, current, choose: !current, suggested: '' }),
                chooseDistributor: (id) => void (current = id),
            },
            seen: memorySeen(true),
            onChange: (cb) => void (resumed = cb),
        };
        const { store } = await storeWith([ACC, ACC2]);
        const push = fakePush(pushState({}, { [ACC]: 'on', [ACC2]: 'on' }));
        new Delivery(store, push, env);
        // Sunup uninstalled while away: nothing settled on, the reader asked; nothing to register with.
        current = '';
        resumed!();
        expect(push.registered).toEqual([]);
        // ntfy settled on (picked in the system, the only one left): every account goes again.
        current = 'io.heckel.ntfy';
        resumed!();
        expect(push.registered).toEqual([ACC, ACC2]);
        // With push off, nothing.
        push.registered.length = 0;
        push.set(pushState({ enabled: false }, {}));
        current = 'org.unifiedpush.distributor.sunup';
        resumed!();
        expect(push.registered).toEqual([]);
    });

    it('keeps the seen flag in storage, and in memory where storage refuses', () => {
        const kept = new Map<string, string>();
        const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
        const flag = seenFlag(storage);
        expect(flag.get()).toBe(false);
        flag.set();
        expect(flag.get()).toBe(true);
        expect(kept.get('anotherim.delivery.seen')).toBe('1');
        const refusing = seenFlag({
            getItem: () => {
                throw new Error('private');
            },
            setItem: () => {
                throw new Error('private');
            },
        });
        expect(refusing.get()).toBe(false);
        refusing.set();
        expect(refusing.get()).toBe(true);
    });
});

// -- the views --------------------------------------------------------------------

/** A store over the mock, opened, with the overlays drawn and a Delivery of this environment in place. */
async function opened(env: DeliveryEnv, push: PushLike = fakePush(pushState({ permission: 'unsupported', enabled: false }, {}))) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const delivery = store.feature('delivery', (s) => new Delivery(s, push, env));
    await flush();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays, delivery };
}

async function sheetOf<T extends HTMLElement & { updateComplete: Promise<unknown> }>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as T;
    await el.updateComplete;
    return el;
}

const textOf = (root: ParentNode) => root.textContent?.replace(/\s+/g, ' ').trim() ?? '';

afterEach(() => document.body.replaceChildren());

describe('the delivery warning (Settings, Notifications alone since 2026-11-29)', () => {
    /** Settings open on Notifications, drawn. */
    async function notificationsPage(store: Store, overlays: AimOverlays) {
        store.ui.open('preferences', { section: 'notifications' });
        await overlays.updateComplete;
        const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await prefs.updateComplete;
        return prefs;
    }

    it('is no banner over the chat list, but a row of the Notifications card, its Fix opening the step, and a triangle beside Notifications and calls in the list', async () => {
        const { store, overlays } = await opened({ platform: 'browser', pushSupported: () => false, seen: memorySeen() });
        const list = document.createElement('aim-chat-list') as AimChatList;
        list.store = store;
        list.acc = ACCOUNT;
        document.body.appendChild(list);
        await list.updateComplete;
        expect(list.shadowRoot!.querySelector('aim-delivery-banner')).toBeNull();
        expect(textOf(list.shadowRoot!)).not.toContain('Messages may not arrive');
        const prefs = await notificationsPage(store, overlays);
        const root = prefs.shadowRoot!;
        const warn = root.querySelector<HTMLElement>('.card.notices .delivery--warn')!;
        expect(textOf(warn)).toContain('Messages may not arrive while another.im is closed.');
        expect(root.querySelector('.category[data-section="notifications"] .warn-mark')).not.toBeNull();
        expect(root.querySelector('.category[data-section="appearance"] .warn-mark')).toBeNull();
        warn.click();
        await overlays.updateComplete;
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences', 'delivery']);
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        // Opened from Settings, not the first run: the button says Done.
        expect(sheet.shadowRoot!.querySelector('.done')!.textContent!.trim()).toBe('Done');
    });

    it('is not there while the answer is good', async () => {
        const { store, overlays } = await opened({ platform: 'browser', pushSupported: () => true, seen: memorySeen() }, fakePush(pushState({}, { [ACCOUNT]: 'on' })));
        const prefs = await notificationsPage(store, overlays);
        expect(prefs.shadowRoot!.querySelector('.delivery--warn')).toBeNull();
        expect(prefs.shadowRoot!.querySelector('.warn-mark')).toBeNull();
    });
});

describe('the delivery step', () => {
    it('Android without a distributor: the verdict, the distributor link, and Allow running in background drives the shell; Later on the first run', async () => {
        const calls: string[] = [];
        let service = false;
        const { store, overlays } = await opened({
            platform: 'android',
            pushSupported: () => false,
            android: {
                status: () => ({ exempt: false, service }),
                requestExemption: () => void calls.push('exemption'),
                setService: (on) => {
                    calls.push(`service:${on}`);
                    service = on;
                },
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
            },
            seen: memorySeen(),
        });
        store.ui.open('delivery', { firstRun: true });
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const root = sheet.shadowRoot!;
        expect(textOf(root.querySelector('.verdict')!)).toBe('Messages arrive only while another.im is open.');
        expect(root.querySelector<HTMLAnchorElement>('a.get-distributor')!.href).toContain('unifiedpush.org');
        expect(root.querySelector('.done')!.textContent!.trim()).toBe('Later');
        root.querySelector<HTMLButtonElement>('.allow-background')!.click();
        await flush();
        await sheet.updateComplete;
        expect(calls).toEqual(['service:true', 'exemption']);
        expect(root.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('true');
        expect(textOf(root.querySelector('.verdict')!)).toContain('the system may stop it to save battery');
        expect(root.querySelector('.request-exemption')).not.toBeNull();
        // Later closes the sheet and changes nothing else.
        root.querySelector<HTMLButtonElement>('.done')!.click();
        await overlays.updateComplete;
        expect(store.ui.state.sheets).toEqual([]);
    });

    it("Android's gms build with no distributor offers Google, staying connected and a push app, and picks none of them", async () => {
        const calls: string[] = [];
        let google = { offered: true, chosen: false };
        let service = false;
        const push = fakePush(pushState({ permission: 'unsupported', enabled: false }, {}));
        const withdrawn: string[] = [];
        Object.assign(push, { withdraw: async () => void withdrawn.push('withdraw') });
        const { store, overlays } = await opened(
            {
                platform: 'android',
                pushSupported: () => google.chosen,
                android: {
                    status: () => ({ exempt: false, service }),
                    requestExemption: () => void calls.push('exemption'),
                    setService: (on) => {
                        calls.push(`service:${on}`);
                        service = on;
                    },
                    notificationsAllowed: () => true,
                    requestNotifications: async () => true,
                    google: () => google,
                    useGoogle: (on) => {
                        calls.push(`google:${on}`);
                        google = { offered: true, chosen: on };
                    },
                },
                seen: memorySeen(),
            },
            push,
        );
        store.ui.open('delivery', { firstRun: true });
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const root = sheet.shadowRoot!;
        expect(textOf(root.querySelector('.use-google')!)).toBe('Use Google push Google sees when messages arrive, not what they say.');
        expect(textOf(root.querySelector('.stay-connected-choice')!)).toBe('Stay connected (no push) Uses more battery.');
        expect(textOf(root.querySelector('a.get-distributor')!)).toBe('Install a push app');
        // Staying connected is one of the three, not a card of its own.
        expect(root.querySelector('.background')).toBeNull();
        expect(calls).toEqual([]);
        expect(push.enabled).toEqual([]);

        root.querySelector<HTMLButtonElement>('.use-google')!.click();
        await flush();
        await sheet.updateComplete;
        expect(calls).toEqual(['google:true']);
        expect(push.enabled).toEqual([[ACCOUNT]]);
        // Picked: its switch, to turn it off here again.
        const sw = root.querySelector<HTMLButtonElement>('.vendor-push')!;
        expect(sw.getAttribute('aria-checked')).toBe('true');
        expect(textOf(sw.closest('.row')!)).toContain('Push through Google');
        sw.click();
        await flush();
        await sheet.updateComplete;
        expect(withdrawn).toEqual(['withdraw']);
        expect(calls).toEqual(['google:true', 'google:false']);
        expect(root.querySelector('.use-google')).not.toBeNull();

        // Staying connected instead: the background card with its switch.
        root.querySelector<HTMLButtonElement>('.stay-connected-choice')!.click();
        await flush();
        await sheet.updateComplete;
        expect(calls.slice(2)).toEqual(['service:true', 'exemption']);
        expect(root.querySelector('.stay-connected-choice')).toBeNull();
        expect(root.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('true');
    });

    it('Android with a distributor whose server has no push service says which', async () => {
        const { store, overlays } = await opened(
            {
                platform: 'android',
                pushSupported: () => true,
                android: {
                    status: () => ({ exempt: false, service: false }),
                    requestExemption: () => {},
                    setService: () => {},
                    notificationsAllowed: () => true,
                    requestNotifications: async () => true,
                },
                seen: memorySeen(),
            },
            fakePush(pushState({}, { [ACCOUNT]: 'no-service' })),
        );
        store.ui.open('delivery');
        const root = (await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet')).shadowRoot!;
        expect(textOf(root.querySelector('.no-service')!)).toBe(`The server of ${ACCOUNT} offers no push service.`);
        // Retrying cannot give a server a push service; the next connect looks again.
        expect(root.querySelector('.retry')).toBeNull();
        expect(root.querySelector('.allow-background')).not.toBeNull();
    });

    it("a browser's push is a switch naming the vendor's service, off until turned on, and a blocked one explains", async () => {
        const push = fakePush(pushState({ permission: 'default', enabled: false }, {}));
        const { store, overlays } = await opened({ platform: 'browser', pushSupported: () => true, seen: memorySeen() }, push);
        store.ui.open('delivery');
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const row = sheet.shadowRoot!.querySelector<HTMLButtonElement>('.vendor-push')!;
        expect(textOf(row.closest('.row')!)).toContain("Push through the browser's service");
        expect(row.getAttribute('aria-checked')).toBe('false');
        row.click();
        await flush();
        expect(push.enabled).toEqual([[ACCOUNT]]);
        push.set(pushState({ permission: 'denied', enabled: false }, {}));
        await sheet.updateComplete;
        expect(textOf(sheet.shadowRoot!.querySelector('.denied')!)).toContain('Blocked for this site');
    });

    it('the desktop without a distributor: the switch hides the window on close, and autostart where the shell can', async () => {
        let settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true };
        const { store, overlays } = await opened({
            platform: 'desktop',
            pushSupported: () => false,
            desktop: { status: async () => settings, set: async (part) => (settings = { ...settings, ...part }) },
            seen: memorySeen(),
        });
        store.ui.open('delivery');
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const root = sheet.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.stay-connected')!.click();
        await flush();
        await sheet.updateComplete;
        expect(settings.hideOnClose).toBe(true);
        expect(textOf(root.querySelector('.verdict')!)).toBe('another.im keeps running when its window is closed.');
        root.querySelector<HTMLButtonElement>('.autostart')!.click();
        await flush();
        expect(settings.autostart).toBe(true);
    });

    it('the desktop with several distributors and none picked lists them to pick one', async () => {
        const ids = ['org.unifiedpush.Distributor.aaa', 'org.unifiedpush.Distributor.kde'];
        let ds = desktopDistributors({ distributor: '', choose: true, distributors: ids });
        const picks: string[] = [];
        const settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true };
        const { store, overlays } = await opened(
            {
                platform: 'desktop',
                pushSupported: () => true,
                desktop: {
                    status: async () => settings,
                    set: async () => settings,
                    distributors: () => ds,
                    chooseDistributor: async (id) => {
                        picks.push(id);
                        ds = desktopDistributors({ distributor: id, choose: false, distributors: ids });
                    },
                },
                seen: memorySeen(),
            },
            fakePush(pushState({}, { [ACCOUNT]: 'error' })),
        );
        store.ui.open('delivery');
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const root = sheet.shadowRoot!;
        expect(textOf(root.querySelector('.choose-distributor')!)).toBe('Choose the app that brings push.');
        const options = [...root.querySelectorAll<HTMLButtonElement>('.distributor-option')];
        expect(options.map((o) => textOf(o.closest('.row') ?? o))).toEqual(['aaa', 'kde']);
        options[1]!.click();
        await flush();
        expect(picks).toEqual(['org.unifiedpush.Distributor.kde']);
    });

    it('the desktop without a tray icon: "Stay connected when closed" is greyed and says why', async () => {
        const settings = { hideOnClose: true, hideOnCloseAvailable: false, autostart: false, autostartAvailable: true };
        const { store, overlays } = await opened({
            platform: 'desktop',
            pushSupported: () => false,
            desktop: { status: async () => settings, set: async () => settings },
            seen: memorySeen(),
        });
        store.ui.open('delivery');
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const sw = sheet.shadowRoot!.querySelector<HTMLButtonElement>('.stay-connected')!;
        expect(sw.disabled || sw.getAttribute('aria-disabled') === 'true').toBe(true);
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(textOf(sheet.shadowRoot!.querySelector('.background')!)).toContain('This desktop has no tray, so closing the window quits.');
        expect(textOf(sheet.shadowRoot!.querySelector('.verdict')!)).toBe('Messages arrive only while another.im is open.');
    });

    it("is on Settings' Notifications page: in the Android app its own section, always there, the warning its first line with no Fix (the user, 2026-12-05); in a browser a warning row with Fix", async () => {
        const android = (exempt: boolean, service: boolean) => ({
            platform: 'android' as const,
            pushSupported: () => false,
            android: {
                status: () => ({ exempt, service }),
                requestExemption: () => undefined,
                setService: () => undefined,
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
            },
            seen: memorySeen(),
        });
        const pageOf = async (overlays: AimOverlays) => {
            const info = await sheetOf<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
            await info.updateComplete;
            await flush();
            return info.shadowRoot!;
        };
        const { store, overlays } = await opened(android(false, false));
        store.ui.open('preferences', { section: 'notifications' });
        const page = await pageOf(overlays);
        expect(page.querySelector('.notices .row.delivery')).toBeNull();
        const status = page.querySelector<HTMLElement>('.card.delivery-section .delivery-status')!;
        expect(status.classList.contains('delivery--warn')).toBe(true);
        expect(textOf(status)).toContain('Messages may not arrive while another.im is closed.');
        expect(textOf(status)).not.toContain('Fix');
        expect(page.querySelector('.card.delivery-section .background-switch')!.getAttribute('aria-checked')).toBe('false');
        document.body.replaceChildren();

        // Exempt and kept running: nothing to fix, the section all the same, its line no warning.
        const fine = await opened(android(true, true));
        fine.store.ui.open('preferences', { section: 'notifications' });
        const calm = await pageOf(fine.overlays);
        const line = calm.querySelector<HTMLElement>('.card.delivery-section .delivery-status')!;
        expect(line.classList.contains('delivery--warn')).toBe(false);
        expect(calm.querySelector('.card.delivery-section .background-switch')!.getAttribute('aria-checked')).toBe('true');
        document.body.replaceChildren();

        // A browser without push: the warning row with Fix, which opens the sheet.
        const browser = await opened({ platform: 'browser', pushSupported: () => false, seen: memorySeen() });
        expect(browser.delivery.assessment.warn).toBe(true);
        browser.store.ui.open('preferences', { section: 'notifications' });
        const there = (await pageOf(browser.overlays)).querySelector<HTMLButtonElement>('.notices .row.delivery')!;
        expect(there.classList.contains('delivery--warn')).toBe(true);
        expect(textOf(there)).toContain('Fix');
        expect(there.closest('.card')!.getAttribute('aria-label')).toBe('Notifications');
        there.click();
        await browser.overlays.updateComplete;
        expect(browser.store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences', 'delivery']);
    });

    it('words each answer', () => {
        const base = assess(input({}));
        expect(deliveryLine(base)).toBe('Messages arrive by push while another.im is closed.');
        expect(deliveryLine({ ...base, path: 'pending' })).toBe('Checking…');
        expect(deliveryLine({ ...base, path: 'push', notifications: false })).toContain('notifications are not allowed');
        expect(deliveryLine({ ...base, platform: 'android', path: 'background', android: { exempt: true, service: true } })).toContain('stays connected');
    });
});

/*
 * The Android build without Google (the owner's ruling, 2026-12-07):
 * staying connected is the way with no push app, once the reader says yes
 * to one question; a UnifiedPush app stays the option.
 */
describe('Android without Google: staying connected by default', () => {
    const NTFY = { id: 'io.heckel.ntfy', label: 'ntfy', embedded: false };
    const SUNUP = { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup', embedded: false };

    /** The free build's shell as the controller sees it, its calls kept. */
    function freeEnv(over: { bg?: Partial<AndroidBackground>; ds?: AndroidDistributors | null; free?: boolean; seen?: boolean } = {}) {
        const calls: string[] = [];
        let bg: AndroidBackground = { exempt: false, service: false, ...over.bg };
        let ds: AndroidDistributors | null = over.ds ?? null;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => !!ds,
            android: {
                free: over.free ?? true,
                status: () => bg,
                requestExemption: () => void calls.push('exemption'),
                setService: (on) => {
                    calls.push(`service:${on}`);
                    bg = { ...bg, service: on };
                },
                setStay: (answer) => {
                    calls.push(`stay:${answer}`);
                    bg = { ...bg, stay: answer };
                },
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
                distributors: () => ds,
                chooseDistributor: (id) => {
                    calls.push(`choose:${id}`);
                    if (ds) ds = { ...ds, current: id, choose: false };
                },
            },
            seen: memorySeen(over.seen ?? false),
        };
        return {
            env,
            calls,
            bg: () => bg,
            setDistributors: (next: AndroidDistributors | null) => (ds = next),
        };
    }

    /** The question on screen, answered. */
    async function answer(store: Store, yes: boolean) {
        await flush();
        const dlg = store.ui.state.dialog as { type: string; title: string; resolve: (ok: boolean) => void } | null;
        expect(dlg?.type).toBe('confirm');
        expect(dlg!.title).toBe('Stay connected in the background');
        dlg!.resolve(yes);
        await flush();
    }

    describe('assess', () => {
        const android = (over: Partial<DeliveryInput>) =>
            assess(input({ platform: 'android', pushSupported: false, push: pushState({ permission: 'unsupported', enabled: false }, {}), notifications: true, ...over }));

        it('warns while never asked, not once the reader said no; the gms build warns as before', () => {
            expect(brief(android({ free: true, android: { exempt: false, service: false } }))).toEqual(['none', 'no-distributor', true]);
            const declined = android({ free: true, android: { exempt: false, service: false, stay: 'no' } });
            expect(brief(declined)).toEqual(['none', 'no-distributor', false]);
            expect(declined.free).toBe(true);
            expect(deliveryLine(declined)).toBe('Messages arrive only while another.im is open.');
            const gms = android({ android: { exempt: false, service: false, stay: 'no' } });
            expect(brief(gms)).toEqual(['none', 'no-distributor', true]);
            expect(gms.free).toBe(false);
        });

        it("Push turned off: the reader's choice, never warned about; staying connected carries alone where on", () => {
            const off = (over: Partial<DeliveryInput>) => android({ push: pushState({ permission: 'unsupported', enabled: false, off: true }, {}), ...over });
            for (const free of [true, false]) {
                const both = off({ free, android: { exempt: false, service: false } });
                expect(brief(both)).toEqual(['none', 'off', false]);
                expect(both.pushOff).toBe(true);
                expect(deliveryLine(both)).toBe('Messages arrive only while another.im is open.');
                expect(brief(off({ free, android: { exempt: true, service: true } }))).toEqual(['background', 'off', false]);
                // With a push app there too.
                expect(brief(off({ free, pushSupported: true, android: { exempt: false, service: false } }))).toEqual(['none', 'off', false]);
            }
            // A desktop with a distributor: the same; on Windows and macOS (none) there is no push to be off.
            const desktop = (pushSupported: boolean) =>
                assess(input({ platform: 'desktop', pushSupported, push: pushState({ enabled: false, off: true }, {}), desktop: { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true } }));
            expect(brief(desktop(true))).toEqual(['none', 'off', false]);
            expect(brief(desktop(false))).toEqual(['none', 'no-distributor', true]);
            // A browser's off warns as before.
            expect(brief(assess(input({ push: pushState({ enabled: false, off: true }, {}) })))).toEqual(['none', 'off', true]);
        });

        it('is background with the service on, push the option', () => {
            expect(brief(android({ free: true, android: { exempt: true, service: true, stay: 'yes' } }))).toEqual(['background', 'no-distributor', false]);
        });
    });

    it('a fresh install asks the one question in the first-run step\'s place; yes turns the service on and asks the system about the battery', async () => {
        const { transport, store } = await storeWith();
        const f = freeEnv();
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), f.env);
        expect(d.stayDue).toBe(true);
        d.watchFirstRun();
        expect(store.ui.state.dialog).toBeNull();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await answer(store, true);
        expect(f.calls).toEqual(['stay:yes', 'service:true', 'exemption']);
        expect(store.ui.state.sheets).toEqual([]);
        expect(d.firstRunDue).toBe(false);
        expect(d.stayDue).toBe(false);
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', true]);
    });

    it('already exempt from battery optimisation: no system dialog after yes', async () => {
        const { transport, store } = await storeWith();
        const f = freeEnv({ bg: { exempt: true } });
        new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), f.env).watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await answer(store, true);
        expect(f.calls).toEqual(['stay:yes', 'service:true']);
    });

    it('declined: no service, kept as no, no warning, and never asked again by itself', async () => {
        const { transport, store } = await storeWith();
        const f = freeEnv();
        const push = fakePush(pushState({ permission: 'unsupported', enabled: false }, {}));
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await answer(store, false);
        expect(f.calls).toEqual(['stay:no']);
        expect(brief(d.assessment)).toEqual(['none', 'no-distributor', false]);
        // Later changes and connects ask nothing.
        push.set(pushState({ permission: 'unsupported', enabled: false }, {}));
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(store.ui.state.dialog).toBeNull();
        // A page started afresh with the answer kept: nothing asked either.
        const again = new Delivery(store, push, f.env);
        again.watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(again.stayDue).toBe(false);
        expect(store.ui.state.dialog).toBeNull();
        expect(f.calls).toEqual(['stay:no']);
    });

    it('a device that saw the step before, never asked: asked once too; the service on already counts as yes', async () => {
        const { transport, store } = await storeWith();
        const asked = freeEnv({ seen: true });
        new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), asked.env).watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await answer(store, true);
        const on = freeEnv({ seen: true, bg: { service: true } });
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), on.env);
        expect(on.calls).toEqual(['stay:yes']);
        d.watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(store.ui.state.dialog).toBeNull();
    });

    it('a push app picked turns the service off once push works through it; the push app gone turns it on again, unasked', async () => {
        const { store } = await storeWith();
        const f = freeEnv({ bg: { exempt: true, service: true, stay: 'yes' }, ds: { list: [NTFY, SUNUP], current: '', choose: true, suggested: '' } });
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        expect(brief(d.assessment)).toEqual(['background', 'choose', false]);
        await d.chooseDistributor(NTFY.id);
        expect(d.assessment.path).toBe('push');
        expect(f.calls).toEqual([`choose:${NTFY.id}`, 'service:false']);
        expect(f.bg()).toEqual({ exempt: true, service: false, stay: 'yes' });
        // ntfy uninstalled: no push app left, staying connected again.
        f.setDistributors(null);
        push.set(pushState({}, { [ACC]: 'error' }));
        expect(f.calls).toEqual([`choose:${NTFY.id}`, 'service:false', 'service:true']);
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', false]);
        expect(store.ui.state.dialog).toBeNull();
    });

    it('a pick whose registration fails keeps the service', async () => {
        const { store } = await storeWith();
        const f = freeEnv({ bg: { exempt: true, service: true, stay: 'yes' }, ds: { list: [NTFY, SUNUP], current: '', choose: true, suggested: '' } });
        const push = fakePush(pushState({}, { [ACC]: 'error' }));
        const d = new Delivery(store, push, f.env);
        await d.chooseDistributor(NTFY.id);
        expect(d.assessment.pushProblem).toBe('error');
        expect(f.calls).toEqual([`choose:${NTFY.id}`]);
        // Working later is no pick any more: the service stays.
        push.set(pushState({}, { [ACC]: 'on' }));
        expect(f.calls).toEqual([`choose:${NTFY.id}`]);
    });

    it('the push app gone, never asked: asked then, once the first run is decided', async () => {
        const { transport, store } = await storeWith();
        const f = freeEnv({ seen: true, ds: { list: [NTFY], current: NTFY.id, choose: false, suggested: '' } });
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(store.ui.state.dialog).toBeNull();
        f.setDistributors(null);
        push.set(pushState({}, { [ACC]: 'error' }));
        await answer(store, true);
        expect(f.calls).toEqual(['stay:yes', 'service:true', 'exemption']);
        expect(d.assessment.path).toBe('background');
    });

    it('the gms build is unchanged: the first-run step, nothing started, nothing asked', async () => {
        const { transport, store } = await storeWith();
        const f = freeEnv({ free: false });
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), f.env);
        expect(d.stayDue).toBe(false);
        d.watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(store.ui.state.dialog).toBeNull();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['delivery']);
        await d.allowBackground();
        d.stopBackground();
        expect(f.calls).toEqual(['service:true', 'exemption', 'service:false']);
    });

    it('the switch turned off is kept as no; turned on from Settings asks again', async () => {
        const { store } = await storeWith();
        const f = freeEnv({ bg: { exempt: true, service: true, stay: 'yes' } });
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false }, {})), f.env);
        d.stopBackground();
        expect(f.calls).toEqual(['stay:no', 'service:false']);
        expect(d.assessment.warn).toBe(false);
        const asked = d.confirmStay();
        // Asked twice at once: one question.
        expect(d.confirmStay()).toBe(asked);
        await answer(store, true);
        await expect(asked).resolves.toBe(true);
        expect(f.calls).toEqual(['stay:no', 'service:false', 'stay:yes', 'service:true']);
    });

    it('Push turned off: no fallback to staying connected, no question, no warning, also with the push app gone (the owner, 2026-12-07)', async () => {
        const { transport, store } = await storeWith();
        // Said yes once; the push app took over, so the service is off.
        const f = freeEnv({ seen: true, bg: { exempt: true, service: false, stay: 'yes' }, ds: { list: [NTFY], current: NTFY.id, choose: false, suggested: '' } });
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        await d.setPush(false);
        expect(push.disabled).toBe(1);
        expect(d.assessment).toMatchObject({ path: 'none', pushProblem: 'off', pushOff: true, warn: false });
        expect(deliveryLine(d.assessment)).toBe('Messages arrive only while another.im is open.');
        // The push app uninstalled meanwhile: nothing turns the service on.
        f.setDistributors(null);
        push.set({ ...push.state });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(f.calls).toEqual([]);
        expect(store.ui.state.dialog).toBeNull();
        expect(d.stayDue).toBe(false);
        // On again: the normal logic, the service back where the reader said yes.
        await d.setPush(true);
        expect(push.turnedOn).toEqual([[ACC]]);
        expect(f.calls).toEqual(['service:true']);
        expect(d.assessment.path).toBe('background');
    });

    it('Push turned off and never asked about staying connected: still not asked, the step not shown either', async () => {
        const { transport, store } = await storeWith();
        const f = freeEnv();
        const d = new Delivery(store, fakePush(pushState({ permission: 'unsupported', enabled: false, off: true }, {})), f.env);
        expect(d.stayDue).toBe(false);
        d.watchFirstRun();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await flush();
        expect(store.ui.state.dialog).toBeNull();
        expect(f.calls).toEqual([]);
        expect(d.assessment.warn).toBe(false);
    });

    it('the gms build: Push off drops Google too and keeps its pick; on again pushes through it', async () => {
        const { store } = await storeWith();
        const google = { offered: true, chosen: true };
        const used: boolean[] = [];
        const f = freeEnv({ free: false });
        f.env.android!.google = () => google;
        f.env.android!.useGoogle = (on) => void used.push(on);
        f.env.pushSupported = () => true;
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        expect(d.assessment.path).toBe('push');
        await d.setPush(false);
        expect(push.disabled).toBe(1);
        expect(d.assessment).toMatchObject({ pushOff: true, pushProblem: 'off', path: 'none', warn: false });
        await d.setPush(true);
        expect(push.turnedOn).toEqual([[ACC]]);
        expect(used).toEqual([]);
        expect(d.assessment.google).toEqual(google);
        expect(d.assessment.pushOff).toBe(false);
    });

    describe('the shell', () => {
        afterEach(() => delete androidCallbacks().__anotherBackgroundChanged);

        it('is the build without Google by its buildKind, reads the answer and keeps it through setStayConnected', () => {
            const kept: string[] = [];
            const sh = fakeAndroidShell({
                backgroundStatus: () => JSON.stringify({ exempt: false, service: false, stay: 'no' }),
                setStayConnected: (a: string) => void kept.push(a),
            });
            const env = androidDeliveryEnv(sh, memorySeen());
            expect(env.android!.free).toBe(true);
            expect(env.android!.status()).toEqual({ exempt: false, service: false, stay: 'no' });
            env.android!.setStay!('yes');
            expect(kept).toEqual(['yes']);
            expect(env.android!.status()!.stay).toBe('yes');
            env.onChange!(() => undefined);
            androidCallbacks().__anotherBackgroundChanged!({ exempt: true, service: true, stay: 'bogus' });
            expect(env.android!.status()).toEqual({ exempt: true, service: true });
            expect(androidDeliveryEnv(fakeAndroidShell({ buildKind: () => 'gms' }), memorySeen()).android!.free).toBe(false);
            expect(androidDeliveryEnv(fakeAndroidShell({ buildKind: () => { throw new Error('old'); } }), memorySeen()).android!.free).toBe(false);
        });
    });

    describe('Settings, Notifications', () => {
        async function section(env: DeliveryEnv, push?: PushLike) {
            const { store, overlays, delivery } = await opened(env, push);
            store.ui.open('preferences', { section: 'notifications' });
            const prefs = await sheetOf<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
            await prefs.updateComplete;
            await flush();
            const settle = async () => {
                await flush();
                await prefs.updateComplete;
            };
            return { store, delivery, root: prefs.shadowRoot!, settle };
        }

        it('staying connected: its switch and a push app as the option, no word of a missing UnifiedPush app', async () => {
            const f = freeEnv({ bg: { exempt: true, service: true, stay: 'yes' } });
            const { root } = await section(f.env);
            const card = root.querySelector('.card.delivery-section')!;
            expect(textOf(card)).toContain('another.im stays connected in the background.');
            expect(card.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('true');
            expect(card.querySelector<HTMLAnchorElement>('a.get-distributor')!.textContent!.trim()).toBe('Install a push app');
            expect(textOf(card)).not.toContain('UnifiedPush app');
            expect(card.querySelector('.delivery--warn')).toBeNull();
        });

        it('declined: the one line, no warning, and the switch, which turns it on without asking', async () => {
            const f = freeEnv({ bg: { stay: 'no' } });
            const { root, store, settle } = await section(f.env);
            const card = root.querySelector('.card.delivery-section')!;
            expect(textOf(card.querySelector('.delivery-status')!)).toBe('Messages arrive only while another.im is open.');
            expect(card.querySelector('.delivery--warn')).toBeNull();
            const sw = card.querySelector<HTMLElement>('.background-switch')!;
            expect(sw.getAttribute('aria-checked')).toBe('false');
            sw.click();
            await settle();
            expect(store.ui.state.dialog).toBeNull();
            expect(f.calls).toEqual(['stay:yes', 'service:true', 'exemption']);
            expect(root.querySelector('.card.delivery-section .background-switch')!.getAttribute('aria-checked')).toBe('true');
        });

        it('Push and Stay connected, two switches always there; both off: the one line, no warning, no question', async () => {
            const f = freeEnv({ bg: { exempt: true, service: true, stay: 'yes' }, ds: { list: [NTFY], current: NTFY.id, choose: false, suggested: '' } });
            const push = fakePush(pushState({}, { [ACC]: 'on' }));
            const { root, store, settle, delivery } = await section(f.env, push);
            const card = () => root.querySelector('.card.delivery-section')!;
            const pushSw = () => card().querySelector<HTMLElement>('.push-switch')!;
            expect(pushSw().getAttribute('aria-checked')).toBe('true');
            expect(textOf(pushSw().closest('.row')!)).toBe('Push');
            pushSw().click();
            await settle();
            expect(push.disabled).toBe(1);
            expect(delivery.assessment.pushOff).toBe(true);
            expect(pushSw().getAttribute('aria-checked')).toBe('false');
            // Staying connected is left as it was: on.
            expect(card().querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('true');
            expect(textOf(card().querySelector('.delivery-status')!)).toBe('another.im stays connected in the background.');
            card().querySelector<HTMLElement>('.background-switch')!.click();
            await settle();
            expect(f.calls).toEqual(['stay:no', 'service:false']);
            expect(textOf(card().querySelector('.delivery-status')!)).toBe('Messages arrive only while another.im is open.');
            expect(card().querySelector('.delivery--warn')).toBeNull();
            expect(card().querySelector('a.get-distributor, .distributor-option, .push-app')).toBeNull();
            expect(store.ui.state.dialog).toBeNull();
            // Push on again: the normal logic, push through ntfy.
            pushSw().click();
            await settle();
            expect(push.turnedOn).toEqual([[ACC]]);
            expect(delivery.assessment.path).toBe('push');
            expect(store.ui.state.dialog).toBeNull();
        });

        it('several push apps and none picked: staying connected and the pick under it', async () => {
            const f = freeEnv({ bg: { exempt: true, service: true, stay: 'yes' }, ds: { list: [NTFY, SUNUP], current: '', choose: true, suggested: NTFY.id } });
            const { root, delivery } = await section(f.env, fakePush(pushState({}, {})));
            expect(delivery.assessment.pushProblem).toBe('choose');
            const card = root.querySelector('.card.delivery-section')!;
            expect(card.querySelector('.background-switch')).not.toBeNull();
            expect(card.querySelectorAll('.distributor-option')).toHaveLength(2);
            expect(textOf(card)).toContain('Choose the app that brings push.');
        });
    });
});
