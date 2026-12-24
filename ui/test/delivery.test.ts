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
    androidRemains,
    assess,
    desktopDistributors,
    mockAndroidDeliveryEnv,
    seenFlag,
    type Assessment,
    type DeliveryEnv,
    type AndroidDistributors,
    type GooglePush,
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

describe('assess: Android, the push app', () => {
    const NTFY = { id: 'io.heckel.ntfy', label: 'ntfy' };
    const SUNUP = { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup' };
    const ds = (over: Partial<AndroidDistributors> = {}): AndroidDistributors => ({ list: [SUNUP, NTFY], current: 'io.heckel.ntfy', choose: false, ...over });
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

    it('asks only once push is on', () => {
        expect(android({ distributors: ds({ choose: true }), push: pushState({ permission: 'default', enabled: false }, {}) }).pushProblem).toBe('off');
    });

    it('keeps no distributors anywhere but Android, nor an empty list', () => {
        expect(assess(input({ platform: 'browser', distributors: ds() })).distributors).toBeNull();
        expect(android({ distributors: ds({ list: [] }) }).distributors).toBeNull();
    });

    it("reads the shell's list, the one in use and the ask", () => {
        const said = JSON.stringify({
            available: true,
            distributor: '',
            choose: true,
            distributors: [SUNUP, { id: 'io.heckel.ntfy', label: '' }, { label: 'no id' }],
        });
        expect(androidDistributors(() => said)).toEqual({ list: [SUNUP, { id: 'io.heckel.ntfy', label: 'io.heckel.ntfy' }], current: '', choose: true });
        expect(androidDistributors(() => JSON.stringify({ available: true }))).toBeNull();
        expect(androidDistributors(() => 'not json')).toBeNull();
    });

    it('says why Google push was taken only while it is the way', () => {
        expect(android({ google: { offered: true, chosen: true }, fallback: 'moved' }).fallback).toBe('moved');
        expect(android({ google: { offered: true, chosen: false }, fallback: 'moved' }).fallback).toBe('');
        expect(androidRemains(() => JSON.stringify({ fallback: 'gone', left: true }))).toEqual({ fallback: 'gone', left: true });
        expect(androidRemains(() => JSON.stringify({ fallback: 'other' }))).toEqual({ fallback: '', left: false });
        expect(androidRemains(() => 'not json')).toEqual({ fallback: '', left: false });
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
                { id: 'org.unifiedpush.Distributor.aaa', label: 'aaa' },
                { id: 'org.unifiedpush.Distributor.kde', label: 'kde' },
            ],
            current: '',
            choose: true,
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
        let stay: 'yes' | 'no' | '' = '';
        let onChange: (() => void) | undefined;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => false,
            android: {
                status: () => ({ exempt, service, stay }),
                requestExemption: () => void calls.push('exemption'),
                setService: (on) => {
                    calls.push(`service:${on}`);
                    service = on;
                },
                setStay: (answer) => void (stay = answer),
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
        // Turned off again: the reader's no, not warned about.
        d.stopBackground();
        expect(brief(d.assessment)).toEqual(['none', 'no-distributor', false]);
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
        await d.pushThrough('org.unifiedpush.Distributor.kde');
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
        // No way of push: the switch turned off is kept as no.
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

    it('reads the ways of push from the shell once, and again from its answer to a pick and after a registration', async () => {
        const list = [
            { id: 'io.heckel.ntfy', label: 'ntfy' },
            { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup' },
        ];
        let status: Record<string, unknown> = { available: true, via: 'fcm', google_offered: true, google: true, distributor: '', distributors: list, fallback: 'moved' };
        let reads = 0;
        const picks: string[] = [];
        const sh = shell({
            pushStatus: () => (reads++, JSON.stringify(status)),
            pushThrough: (way: string) => {
                picks.push(way);
                status = { ...status, google: way === 'google', distributor: way === 'google' ? '' : way, fallback: '' };
                return JSON.stringify(status);
            },
        });
        const env = androidDeliveryEnv(sh, memorySeen(true));
        expect(reads).toBe(1);
        expect(env.android!.google!()).toEqual({ offered: true, chosen: true });
        expect(env.android!.fallback!()).toBe('moved');
        const { store } = await storeWith([ACC, ACC2]);
        const push = fakePush(pushState({}, { [ACC]: 'on', [ACC2]: 'on' }));
        const d = new Delivery(store, push, env);
        expect(d.assessment).toMatchObject({ path: 'push', fallback: 'moved' });
        await d.pushThrough('org.unifiedpush.distributor.sunup');
        expect(picks).toEqual(['org.unifiedpush.distributor.sunup']);
        // Push on as from its switch: every account registers the new way, once; nothing withdrawn first.
        expect(push.enabled).toEqual([[ACC, ACC2]]);
        expect(push.registered).toEqual([]);
        expect(d.assessment.distributors!.current).toBe('org.unifiedpush.distributor.sunup');
        expect(d.assessment.google).toEqual({ offered: true, chosen: false });
        expect(d.assessment.fallback).toBe('');
        const before = reads;
        push.set(pushState({}, { [ACC]: 'on', [ACC2]: 'error' }));
        expect(reads).toBeGreaterThan(before);
        // Without Play services: no Google push at all.
        expect(androidGoogle(() => JSON.stringify({ available: true }))).toBeNull();
        expect(androidGoogle(() => 'not json')).toBeNull();
        expect(assess(input({ platform: 'browser', google: { offered: true, chosen: true } })).google).toBeNull();
    });

    it("reads the vendor's autostart and drops it with its button", () => {
        const opened: string[] = [];
        const sh = shell({ backgroundStatus: () => JSON.stringify({ exempt: true, service: true, autostart: 'xiaomi' }), openAutostart: () => void opened.push('open') });
        const env = androidDeliveryEnv(sh, memorySeen());
        expect(env.android!.status()!.autostart).toBe('xiaomi');
        env.android!.openAutostart!();
        expect(opened).toEqual(['open']);
        expect(env.android!.status()!.autostart).toBe('');
    });

    it('registers every account again when the distributor in use changes under the page, not on a pick or with push off', async () => {
        let current = 'org.unifiedpush.distributor.sunup';
        const list = [
            { id: 'io.heckel.ntfy', label: 'ntfy' },
            { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup' },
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
                distributors: () => ({ list, current, choose: !current }),
                pushThrough: (id) => void (current = id),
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
    it('Android with no push: the dead switch, where to get a push app, and Stay connected drives the shell; Later on the first run', async () => {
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
        const use = root.querySelector<HTMLButtonElement>('.push-switch')!;
        expect(use.disabled).toBe(true);
        expect(textOf(use.closest('.row')!)).toBe('Use push No push service on this phone');
        root.querySelector<HTMLButtonElement>('.background-switch')!.click();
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

    it('Android with Google push only offered: the switch off names Google, and turning it on takes it', async () => {
        const env = mockAndroidDeliveryEnv('offered');
        const picks: string[] = [];
        const through = env.android!.pushThrough!;
        env.android!.pushThrough = (id) => (picks.push(id), through(id));
        const push = fakePush(pushState({ permission: 'unsupported', enabled: false }, {}));
        const { store, overlays } = await opened(env, push);
        expect(picks).toEqual([]);
        store.ui.open('delivery');
        const sheet = await sheetOf<AimDeliverySheet>(overlays, 'aim-delivery-sheet');
        const root = sheet.shadowRoot!;
        const use = () => root.querySelector<HTMLButtonElement>('.push-switch')!;
        expect(use().getAttribute('aria-checked')).toBe('false');
        expect(textOf(use().closest('.row')!)).toBe('Use push Google sees timing, not content');
        expect(root.querySelector('.push-through')).toBeNull();
        use().click();
        await flush();
        await sheet.updateComplete;
        expect(picks).toEqual(['google']);
        expect(push.turnedOn).toEqual([[ACCOUNT]]);
        expect(use().getAttribute('aria-checked')).toBe('true');
        expect(textOf(root.querySelector('.push-through')!)).toBe('Push through Google push');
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
        expect(root.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false');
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
        const options = [...root.querySelectorAll<HTMLButtonElement>('.push-way')];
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
        expect(textOf(sheet.shadowRoot!.querySelector('.background')!)).toContain('No tray here: closing quits');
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
 * Push and staying connected, two choices apart on Android (the owner,
 * 2026-12-07 and 2026-12-24); with no way of push the reader is asked once
 * whether to stay connected, and a no is a no.
 */
describe('Android: push and staying connected apart', () => {
    const NTFY = { id: 'io.heckel.ntfy', label: 'ntfy' };
    const SUNUP = { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup' };
    const none = pushState({ permission: 'unsupported', enabled: false }, {});

    /** The shell as the controller sees it, its calls kept: no way of push unless `ds` or `google` says. */
    function shellEnv(over: { bg?: Partial<AndroidBackground>; ds?: AndroidDistributors | null; google?: GooglePush | null; seen?: boolean; left?: boolean } = {}) {
        const calls: string[] = [];
        let bg: AndroidBackground = { exempt: false, service: false, ...over.bg };
        let ds: AndroidDistributors | null = over.ds ?? null;
        let google = over.google ?? null;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => !!ds || !!google?.chosen,
            android: {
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
                google: () => google,
                distributors: () => ds,
                left: () => !!over.left,
                pushThrough: (id) => {
                    calls.push(`through:${id}`);
                    if (google) google = { ...google, chosen: id === 'google' };
                    if (ds) ds = { ...ds, current: id === 'google' ? '' : id, choose: false };
                },
            },
            seen: memorySeen(over.seen ?? false),
        };
        return {
            env,
            calls,
            bg: () => bg,
            lose: () => {
                ds = null;
                google = google && { ...google, chosen: false };
            },
        };
    }

    const connect = async (transport: { event(module: string, name: string, args: Record<string, unknown>): void }) => {
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await flush();
    };

    /** The question on screen, answered. */
    async function answer(store: Store, yes: boolean) {
        await flush();
        const dlg = store.ui.state.dialog as { type: string; title: string; resolve: (ok: boolean) => void } | null;
        expect(dlg?.type).toBe('confirm');
        expect(dlg!.title).toBe('Stay connected in the background');
        dlg!.resolve(yes);
        await flush();
    }

    it('no way of push: asked once in the first-run step\'s place; yes turns the service on and asks the system about the battery', async () => {
        const { transport, store } = await storeWith();
        const f = shellEnv();
        const d = new Delivery(store, fakePush(none), f.env);
        expect(d.stayDue).toBe(true);
        d.watchFirstRun();
        expect(store.ui.state.dialog).toBeNull();
        await connect(transport);
        await answer(store, true);
        expect(f.calls).toEqual(['stay:yes', 'service:true', 'exemption']);
        expect(store.ui.state.sheets).toEqual([]);
        expect(d.firstRunDue).toBe(false);
        expect(d.stayDue).toBe(false);
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', true]);
    });

    it('declined: kept as no, no warning, and never asked again by itself', async () => {
        const { transport, store } = await storeWith();
        const f = shellEnv({ seen: true });
        const push = fakePush(none);
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        await connect(transport);
        await answer(store, false);
        expect(f.calls).toEqual(['stay:no']);
        expect(brief(d.assessment)).toEqual(['none', 'no-distributor', false]);
        const again = new Delivery(store, push, f.env);
        again.watchFirstRun();
        await connect(transport);
        expect(again.stayDue).toBe(false);
        expect(store.ui.state.dialog).toBeNull();
        expect(f.calls).toEqual(['stay:no']);
    });

    it('a new install with Google push: the step, not the question; push alone, nothing kept running', async () => {
        const { transport, store } = await storeWith();
        const f = shellEnv({ google: { offered: true, chosen: true } });
        const d = new Delivery(store, fakePush(pushState({}, { [ACC]: 'on' })), f.env);
        d.watchFirstRun();
        await connect(transport);
        expect(store.ui.state.dialog).toBeNull();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['delivery']);
        expect(d.assessment).toMatchObject({ path: 'push', warn: false });
        expect(f.calls).toEqual([]);
    });

    it('Google push only offered (an update from the build without Google): never taken nor asked about; staying connected goes on', async () => {
        const { transport, store } = await storeWith();
        const f = shellEnv({ seen: true, google: { offered: true, chosen: false }, bg: { exempt: true, service: true, stay: 'yes' } });
        const push = fakePush(none);
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        await connect(transport);
        expect(store.ui.state.dialog).toBeNull();
        expect(store.ui.state.sheets).toEqual([]);
        expect(f.calls).toEqual([]);
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', false]);
        // Turned on in Settings: that is taking it; staying connected as it was.
        await d.setPush(true);
        expect(f.calls).toEqual(['through:google']);
        expect(push.turnedOn).toEqual([[ACC]]);
        expect(f.bg().service).toBe(true);
    });

    it('neither switch turns the other', async () => {
        const { store } = await storeWith();
        const f = shellEnv({ bg: { exempt: true, service: true, stay: 'yes' }, ds: { list: [NTFY, SUNUP], current: '', choose: true } });
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        await d.pushThrough(NTFY.id);
        expect(d.assessment.path).toBe('push');
        await d.setPush(false);
        await d.setPush(true);
        f.lose();
        push.set(pushState({}, { [ACC]: 'error' }));
        expect(f.calls).toEqual([`through:${NTFY.id}`]);
        expect(f.bg()).toMatchObject({ service: true, stay: 'yes' });
        expect(brief(d.assessment)).toEqual(['background', 'no-distributor', false]);
    });

    it('beside push the switch turned off answers nothing: the question comes should the push go', async () => {
        const { transport, store } = await storeWith();
        const f = shellEnv({ seen: true, bg: { exempt: true, service: true, stay: 'yes' }, ds: { list: [NTFY], current: NTFY.id, choose: false } });
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        await connect(transport);
        d.stopBackground();
        expect(f.calls).toEqual(['stay:', 'service:false']);
        expect(store.ui.state.dialog).toBeNull();
        f.lose();
        push.set(pushState({}, { [ACC]: 'error' }));
        await answer(store, true);
        expect(f.calls.slice(2)).toEqual(['stay:yes', 'service:true']);
        expect(d.assessment.path).toBe('background');
    });

    it('with no push the switch turned off is kept as no; asked twice at once is one question', async () => {
        const { store } = await storeWith();
        const f = shellEnv({ bg: { exempt: true, service: true, stay: 'yes' } });
        const d = new Delivery(store, fakePush(none), f.env);
        d.stopBackground();
        expect(f.calls).toEqual(['stay:no', 'service:false']);
        expect(d.assessment.warn).toBe(false);
        const asked = d.confirmStay();
        expect(d.confirmStay()).toBe(asked);
        await answer(store, true);
        await expect(asked).resolves.toBe(true);
    });

    it("push turned off: the reader's choice, no question and no warning, also with the way gone", async () => {
        const { transport, store } = await storeWith();
        const f = shellEnv({ seen: true, ds: { list: [NTFY], current: NTFY.id, choose: false } });
        const push = fakePush(pushState({}, { [ACC]: 'on' }));
        const d = new Delivery(store, push, f.env);
        d.watchFirstRun();
        await d.setPush(false);
        expect(push.disabled).toBe(1);
        expect(d.assessment).toMatchObject({ path: 'none', pushProblem: 'off', pushOff: true, warn: false });
        expect(deliveryLine(d.assessment)).toBe('Messages arrive only while another.im is open.');
        f.lose();
        push.set({ ...push.state });
        await connect(transport);
        expect(f.calls).toEqual([]);
        expect(store.ui.state.dialog).toBeNull();
        expect(d.stayDue).toBe(false);
    });

    // A chat app's distributor from before 0.11 (PushMigration.kt; it never delivered): its registration is withdrawn once staying connected is answered.
    it("a chat app's old registration is withdrawn once the reader answered, never before", async () => {
        for (const yes of [true, false]) {
            const { transport, store } = await storeWith();
            const f = shellEnv({ seen: true, left: true });
            const push = fakePush(none);
            const withdraw = vi.fn(async () => undefined);
            push.withdraw = withdraw;
            new Delivery(store, push, f.env).watchFirstRun();
            await connect(transport);
            expect(withdraw).not.toHaveBeenCalled();
            await answer(store, yes);
            expect(withdraw).toHaveBeenCalledTimes(1);
        }
        // Answered before the update: at the first connect.
        const { transport, store } = await storeWith();
        const f = shellEnv({ seen: true, left: true, bg: { exempt: true, service: true, stay: 'yes' } });
        const push = fakePush(none);
        const withdraw = vi.fn(async () => undefined);
        push.withdraw = withdraw;
        new Delivery(store, push, f.env).watchFirstRun();
        expect(withdraw).not.toHaveBeenCalled();
        await connect(transport);
        expect(withdraw).toHaveBeenCalledTimes(1);
        expect(store.ui.state.dialog).toBeNull();
    });

    describe('Settings, Notifications: a row per state', () => {
        async function section(env: DeliveryEnv, push: PushLike = fakePush(pushState({}, { [ACCOUNT]: 'on' }))) {
            const { store, overlays, delivery } = await opened(env, push);
            store.ui.open('preferences', { section: 'notifications' });
            const prefs = await sheetOf<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
            const settle = async () => {
                await flush();
                await prefs.updateComplete;
            };
            await settle();
            const card = () => prefs.shadowRoot!.querySelector('.card.delivery-section')!;
            const sw = (cls: string) => card().querySelector<HTMLButtonElement>(`.${cls}`)!;
            const row = (cls: string) => textOf(sw(cls).closest('.row')!);
            const ways = () => [...card().querySelectorAll<HTMLButtonElement>('.push-way')];
            return { store, delivery, card, sw, row, ways, settle };
        }

        it('Google push: Use push on, and what it goes through', async () => {
            const v = await section(mockAndroidDeliveryEnv('google'));
            expect(v.sw('push-switch').getAttribute('aria-checked')).toBe('true');
            expect(v.row('push-switch')).toBe('Use push');
            expect(textOf(v.card().querySelector('.push-through')!)).toBe('Push through Google push');
            expect(v.card().querySelector('.push-moved, .get-distributor, .vendor-autostart')).toBeNull();
            expect(v.sw('background-switch').getAttribute('aria-checked')).toBe('false');
        });

        it("moved from a chat app's distributor, or the push app removed: one line that says so", async () => {
            const moved = mockAndroidDeliveryEnv('moved');
            const v = await section(moved);
            expect(textOf(v.card().querySelector('.push-moved')!)).toBe('The chosen app could not deliver push; Google push now.');
            document.body.replaceChildren();
            moved.android!.fallback = () => 'gone';
            const gone = await section(moved);
            expect(textOf(gone.card().querySelector('.push-moved')!)).toBe('The push app was removed; Google push now.');
        });

        it('both ways there: Push through opens the choice, the one in use not pickable, and a pick closes it', async () => {
            const v = await section(mockAndroidDeliveryEnv('both'));
            expect(v.ways()).toHaveLength(0);
            expect(textOf(v.card().querySelector('.push-through')!)).toBe('Push through Google push Change');
            v.card().querySelector<HTMLButtonElement>('.push-through')!.click();
            await v.settle();
            expect(v.ways().map((w) => [textOf(w), w.disabled])).toEqual([['Google push In use', true], ['ntfy', false]]);
            v.ways()[1]!.click();
            await v.settle();
            expect(textOf(v.card().querySelector('.push-through')!)).toBe('Push through ntfy Change');
            expect(v.ways()).toHaveLength(0);
            v.card().querySelector<HTMLButtonElement>('.push-through')!.click();
            await v.settle();
            expect(textOf(v.ways()[0]!)).toBe('Google push Google sees timing, not content');
        });

        it('a push app alone: named, nothing to change', async () => {
            const v = await section(mockAndroidDeliveryEnv('ntfy'));
            expect(textOf(v.card().querySelector('.push-through')!)).toBe('Push through ntfy');
            expect(v.card().querySelector('.push-through .btn')).toBeNull();
        });

        it('several push apps and none in use: the pick, asked for', async () => {
            const v = await section(mockAndroidDeliveryEnv('choose'));
            expect(textOf(v.card().querySelector('.choose-distributor')!)).toBe('Choose the app that brings push.');
            expect(v.ways().map((w) => w.dataset.value)).toEqual([NTFY.id, SUNUP.id]);
            v.ways()[1]!.click();
            await v.settle();
            expect(textOf(v.card().querySelector('.push-through')!)).toBe('Push through Sunup Change');
        });

        it('no push for this phone: the switch dead and says so, and where to get a push app; no warning after a no', async () => {
            const v = await section(mockAndroidDeliveryEnv('none'), fakePush(none));
            expect(v.sw('push-switch').disabled).toBe(true);
            expect(v.sw('push-switch').getAttribute('aria-checked')).toBe('false');
            expect(v.row('push-switch')).toBe('Use push No push service on this phone');
            expect(textOf(v.card().querySelector('a.get-distributor')!)).toBe('Install a push app');
            expect(textOf(v.card().querySelector('.delivery-status')!)).toBe('Messages arrive only while another.im is open.');
            expect(v.card().querySelector('.delivery--warn')).toBeNull();
            // Staying connected from its switch, without the question.
            v.sw('background-switch').click();
            await v.settle();
            expect(v.store.ui.state.dialog).toBeNull();
            expect(v.sw('background-switch').getAttribute('aria-checked')).toBe('true');
        });

        it('both off, both on: any combination, each switch its own', async () => {
            const push = fakePush(pushState({}, { [ACCOUNT]: 'on' }));
            const v = await section(mockAndroidDeliveryEnv('google'), push);
            v.sw('push-switch').click();
            await v.settle();
            expect(push.disabled).toBe(1);
            expect(v.sw('push-switch').getAttribute('aria-checked')).toBe('false');
            expect(v.card().querySelector('.push-through, .push-way, a.get-distributor')).toBeNull();
            expect(textOf(v.card().querySelector('.delivery-status')!)).toBe('Messages arrive only while another.im is open.');
            expect(v.card().querySelector('.delivery--warn')).toBeNull();
            v.sw('background-switch').click();
            await v.settle();
            expect(v.sw('push-switch').getAttribute('aria-checked')).toBe('false');
            v.sw('push-switch').click();
            await v.settle();
            expect(v.sw('push-switch').getAttribute('aria-checked')).toBe('true');
            expect(v.sw('background-switch').getAttribute('aria-checked')).toBe('true');
            expect(v.delivery.assessment.path).toBe('push');
        });

        // Issue #277.
        it("the vendor's autostart: only while messages rest on the connection, and gone with its button", async () => {
            const vendor = mockAndroidDeliveryEnv('vendor');
            const v = await section(vendor, fakePush(none));
            expect(textOf(v.card().querySelector('.vendor-autostart')!)).toBe('Allow autostart, or the phone closes the connection Open settings');
            expect(v.card().querySelector<HTMLAnchorElement>('a.vendor-help')!.href).toBe('https://dontkillmyapp.com/xiaomi');
            v.card().querySelector<HTMLButtonElement>('.vendor-autostart')!.click();
            await v.settle();
            expect(v.card().querySelector('.vendor-autostart, .vendor-help')).toBeNull();
            document.body.replaceChildren();
            // Push carries: a closed connection is covered. Push turned off: it rests on the connection again.
            const google = mockAndroidDeliveryEnv('google');
            google.android!.status = () => ({ exempt: true, service: true, autostart: 'xiaomi' });
            const g = await section(google);
            expect(g.card().querySelector('.vendor-autostart')).toBeNull();
            g.sw('push-switch').click();
            await g.settle();
            expect(g.card().querySelector('.vendor-autostart')).not.toBeNull();
            document.body.replaceChildren();
            // Not staying connected: nothing for the phone to close.
            google.android!.status = () => ({ exempt: true, service: false, autostart: 'xiaomi' });
            expect((await section(google, fakePush(pushState({ off: true, enabled: false }, {})))).card().querySelector('.vendor-autostart')).toBeNull();
        });
    });
});
