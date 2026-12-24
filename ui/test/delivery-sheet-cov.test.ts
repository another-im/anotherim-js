// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { Delivery, type DeliveryEnv, type PushLike } from '../src/state/delivery.js';
import type { PushState } from '../src/state/push.js';
import '../src/views/delivery-sheet.js';
import type { AimDeliverySheet } from '../src/views/delivery-sheet.js';
import { WAIT } from './timing.js';

/*
 * "Will messages reach you?" for the cases the first tests left: push off
 * with a distributor there, the notification permission missing, a failed
 * registration retried, two servers without push, the background service
 * exempt and switched off, a desktop that cannot autostart, a page not on
 * https.
 */

const OTHER = 'ann@other.example';

function pushState(over: Partial<PushState> = {}, status: Record<string, PushState['accounts'][string]['status']> = { [ACCOUNT]: 'on' }, detail = 'boom'): PushState {
    const accounts: PushState['accounts'] = {};
    for (const [acc, st] of Object.entries(status)) accounts[acc] = { status: st, detail: st === 'error' ? detail : '', service: 'push.another.im' };
    return { enabled: true, permission: 'granted', accounts, ...over };
}

function fakePush(state: PushState) {
    const listeners = new Set<(s: PushState) => void>();
    const p = {
        state,
        enabled: [] as string[][],
        registered: [] as string[],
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
            p.set({ ...p.state, permission: 'granted', enabled: true, accounts: Object.fromEntries(accounts.map((a) => [a, { status: 'on' as const, detail: '', service: 'x' }])) });
        },
        async register(acc: string) {
            p.registered.push(acc);
        },
    };
    return p satisfies PushLike;
}

/** An Android shell whose state the test changes. */
function androidShell(start: { exempt: boolean; service: boolean; notifications: boolean }) {
    const st = { ...start };
    const calls: string[] = [];
    return {
        st,
        calls,
        env: {
            status: () => ({ exempt: st.exempt, service: st.service }),
            requestExemption: () => void calls.push('exemption'),
            setService: (on: boolean) => {
                calls.push(`service:${on}`);
                st.service = on;
            },
            notificationsAllowed: () => st.notifications,
            requestNotifications: async () => {
                calls.push('notifications');
                st.notifications = true;
                return true;
            },
        },
    };
}

const seen = (): DeliveryEnv['seen'] => ({ get: () => true, set: () => undefined });

async function sheet(env: Omit<DeliveryEnv, 'seen'>, push: PushLike, accounts = [ACCOUNT]) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const delivery = store.feature('delivery', (s) => new Delivery(s, push, { ...env, seen: seen() }));
    const el = document.createElement('aim-delivery-sheet') as AimDeliverySheet;
    el.store = store;
    document.body.replaceChildren(el);
    await el.updateComplete;
    return { backend, store, delivery, el, root: el.shadowRoot! };
}

const textOf = (n: Element | null) => n?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function click(el: AimDeliverySheet, sel: string) {
    el.shadowRoot!.querySelector<HTMLButtonElement>(sel)!.click();
    await vi.waitFor(async () => {
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>(sel)?.disabled ?? false).toBe(false);
    }, WAIT);
}

afterEach(() => document.body.replaceChildren());

describe('the delivery step, Android', () => {
    it('a way of push but notifications not allowed yet: Allow notifications registers every account', async () => {
        const shell = androidShell({ exempt: false, service: false, notifications: false });
        const push = fakePush(pushState({ enabled: false, permission: 'default' }, {}));
        const enable = push.enable;
        push.enable = async (accounts) => ((shell.st.notifications = true), enable(accounts));
        const { backend, el, root } = await sheet({ platform: 'android', pushSupported: () => true, android: shell.env }, push);
        expect(root.querySelector('.push-switch')!.getAttribute('aria-checked')).toBe('true');
        expect(textOf(root.querySelector('.verdict'))).toBe('Messages arrive only while another.im is open.');
        root.querySelector<HTMLButtonElement>('.allow-notifications')!.click();
        await vi.waitFor(() => expect(push.enabled).toEqual([[ACCOUNT]]), WAIT);
        await vi.waitFor(() => expect(textOf(root.querySelector('.verdict'))).toBe('Messages arrive by push while another.im is closed.'), WAIT);
        await el.updateComplete;
        expect(root.querySelector('.permission')).toBeNull();
        await backend.stop();
    });

    it('push working but notifications not allowed: the permission card, and Allow notifications asks the system', async () => {
        const shell = androidShell({ exempt: false, service: false, notifications: false });
        const push = fakePush(pushState());
        const { backend, el, root } = await sheet({ platform: 'android', pushSupported: () => true, android: shell.env }, push);
        expect(textOf(root.querySelector('.verdict'))).toBe('Push is on, but notifications are not allowed.');
        expect(textOf(root.querySelector('.no-permission'))).toContain('Without this permission no message can be shown.');
        // Push carries it, so no background card.
        expect(root.querySelector('.background')).toBeNull();
        await click(el, '.allow-notifications');
        expect(push.enabled).toEqual([[ACCOUNT]]);
        await backend.stop();
    });

    it('a failed registration says so in the backend words, or as Failed, and Retry registers again', async () => {
        const shell = androidShell({ exempt: true, service: true, notifications: true });
        const push = fakePush(pushState({}, { [ACCOUNT]: 'error' }));
        const { backend, el, root } = await sheet({ platform: 'android', pushSupported: () => true, android: shell.env }, push);
        expect(textOf(root.querySelector('.push-error .push-error-text'))).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
        expect(textOf(root.querySelector('.push-error .push-error-raw .raw'))).toBe('boom');
        // The service runs, exempt: the switch says so, and turning it off stops the service.
        expect(textOf(root.querySelector('.background-switch')!.closest('.row'))).toContain('On. Exempt from battery optimisation.');
        expect(root.querySelector('.request-exemption')).toBeNull();
        await click(el, '.retry');
        expect(push.registered).toEqual([ACCOUNT]);

        push.set(pushState({}, { [ACCOUNT]: 'error' }, ''));
        await el.updateComplete;
        // Nothing said: the plain words, and no Details.
        expect(textOf(root.querySelector('.push-error .push-error-text'))).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
        expect(root.querySelector('.push-error .push-error-raw')).toBeNull();

        root.querySelector<HTMLButtonElement>('.background-switch')!.click();
        await el.updateComplete;
        expect(shell.calls).toContain('service:false');
        await vi.waitFor(() => expect(root.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false'), WAIT);
        await backend.stop();
    });

    it('two servers without push are both named', async () => {
        const shell = androidShell({ exempt: false, service: false, notifications: true });
        const { backend, root } = await sheet(
            { platform: 'android', pushSupported: () => true, android: shell.env },
            fakePush(pushState({}, { [ACCOUNT]: 'no-service', [OTHER]: 'no-service' })),
            [ACCOUNT, OTHER],
        );
        await vi.waitFor(() => expect(textOf(root.querySelector('.no-service'))).toContain('The servers of'), WAIT);
        expect(textOf(root.querySelector('.no-service'))).toContain(ACCOUNT);
        expect(textOf(root.querySelector('.no-service'))).toContain(OTHER);
        await backend.stop();
    });

    it('a shell whose status did not parse counts as nothing on', async () => {
        const shell = androidShell({ exempt: false, service: false, notifications: true });
        const env = { ...shell.env, status: () => null };
        const { backend, root } = await sheet({ platform: 'android', pushSupported: () => false, android: env }, fakePush(pushState()));
        expect(root.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false');
        await backend.stop();
    });
});

describe('the delivery step, desktop', () => {
    it('with a distributor but push off: Turn on push; and no autostart where the shell cannot', async () => {
        const settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: false };
        const push = fakePush(pushState({ enabled: false, permission: 'default' }, {}));
        const { backend, el, root } = await sheet(
            { platform: 'desktop', pushSupported: () => true, desktop: { status: async () => settings, set: async () => settings } },
            push,
        );
        await vi.waitFor(() => expect(root.querySelector('.no-autostart')).not.toBeNull(), WAIT);
        expect(textOf(root.querySelector('.no-autostart'))).toContain('Not available on this platform yet');
        await click(el, '.turn-on');
        expect(push.enabled).toEqual([[ACCOUNT]]);
        // Push on: the background card goes, push carries the messages.
        await vi.waitFor(() => expect(root.querySelector('.background')).toBeNull(), WAIT);
        expect(root.querySelector('.push-on')).not.toBeNull();
        await backend.stop();
    });

    it('an autostart entry whose program is gone says so under the switch', async () => {
        const settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: true, autostartAvailable: true, autostartStale: true };
        const { backend, root } = await sheet(
            { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => settings, set: async () => settings } },
            fakePush(pushState()),
        );
        await vi.waitFor(() => expect(root.querySelector('.autostart-stale')).not.toBeNull(), WAIT);
        expect(textOf(root.querySelector('.autostart-stale'))).toContain('was moved. Turn this off and on again.');
        expect(root.querySelector('.autostart')!.getAttribute('aria-checked')).toBe('true');
        await backend.stop();
    });

    it('a working autostart entry has no such note', async () => {
        const settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: true, autostartAvailable: true, autostartStale: false };
        const { backend, root } = await sheet(
            { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => settings, set: async () => settings } },
            fakePush(pushState()),
        );
        await vi.waitFor(() => expect(root.querySelector('.autostart')).not.toBeNull(), WAIT);
        expect(root.querySelector('.autostart-stale')).toBeNull();
        await backend.stop();
    });

    it('with no tray, says the app stays among the system’s background apps (linux-8)', async () => {
        const settings = { hideOnClose: true, hideOnCloseAvailable: true, hideOnCloseWhere: 'background' as const, autostart: false, autostartAvailable: true };
        const { backend, root } = await sheet(
            { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => settings, set: async () => settings } },
            fakePush(pushState()),
        );
        await vi.waitFor(() => expect(root.querySelector('.stay-connected')).not.toBeNull(), WAIT);
        expect(textOf(root.querySelector('.background-note'))).toContain('Or keep another.im running in the background when its window is closed.');
        const row = textOf(root.querySelector('.stay-connected')!.closest('.row'));
        expect(row).toContain('Runs in the background');
        expect(row).not.toContain('tray');
        await backend.stop();
    });

    // #111: UnifiedPush's connector is D-Bus's, Linux only (src-tauri/src/unifiedpush.rs).
    const WEBVIEWS = {
        linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)',
        windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        macos: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    };

    it('suggests a UnifiedPush distributor on Linux alone: no Push card on Windows or macOS (#111)', async () => {
        const settings = { hideOnClose: false, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true };
        const seenOn: Record<string, [boolean, boolean, boolean]> = {};
        for (const [os, ua] of Object.entries(WEBVIEWS)) {
            const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
            try {
                const { backend, root } = await sheet(
                    { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => settings, set: async () => settings } },
                    fakePush(pushState()),
                );
                await vi.waitFor(() => expect(root.querySelector('.stay-connected')).not.toBeNull(), WAIT);
                seenOn[os] = [!!root.querySelector('.push'), !!root.querySelector('.no-distributor'), (root.textContent ?? '').includes('KUnifiedPush')];
                await backend.stop();
            } finally {
                agent.mockRestore();
            }
        }
        expect(seenOn).toEqual({ linux: [true, true, true], windows: [false, false, false], macos: [false, false, false] });
    });

    it('on Windows, with no push there, says the tray keeps the app connected (2026-11-16)', async () => {
        const settings = { hideOnClose: true, hideOnCloseAvailable: true, hideOnCloseWhere: 'tray' as const, autostart: true, autostartAvailable: true };
        const notes: Record<string, string> = {};
        for (const [os, ua] of Object.entries(WEBVIEWS)) {
            const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
            try {
                const { backend, root } = await sheet(
                    { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => settings, set: async () => settings } },
                    fakePush(pushState()),
                );
                await vi.waitFor(() => expect(root.querySelector('.background-note')).not.toBeNull(), WAIT);
                notes[os] = textOf(root.querySelector('.background-note'));
                expect(root.querySelector('.notifications-off')).toBeNull();
                await backend.stop();
            } finally {
                agent.mockRestore();
            }
        }
        expect(notes.windows).toBe('another.im stays connected in the tray when closed.');
        expect(notes.linux).toContain('Or keep another.im running');
        expect(notes.macos).toContain('Or keep another.im running');
    });

    it("says so when Windows has the app's notifications off", async () => {
        const settings = { hideOnClose: true, hideOnCloseAvailable: true, hideOnCloseWhere: 'tray' as const, autostart: true, autostartAvailable: true, notificationsOff: true };
        const { backend, root } = await sheet(
            { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => settings, set: async () => settings } },
            fakePush(pushState()),
        );
        await vi.waitFor(() => expect(root.querySelector('.notifications-off')).not.toBeNull(), WAIT);
        expect(textOf(root.querySelector('.notifications-off'))).toBe('Notifications for another.im are off in Windows settings.');
        expect(root.querySelector('.verdict')!.getAttribute('data-warn')).toBe('true');
        await backend.stop();
    });

    it('with no desktop settings at all, "Stay connected" is off and greyed', async () => {
        const { backend, root } = await sheet(
            { platform: 'desktop', pushSupported: () => false, desktop: { status: async () => null, set: async () => null } },
            fakePush(pushState()),
        );
        await vi.waitFor(() => expect(root.querySelector('.stay-connected')).not.toBeNull(), WAIT);
        expect(root.querySelector('.stay-connected')!.getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('.no-autostart')).not.toBeNull();
        await backend.stop();
    });
});

describe('the delivery step, browser', () => {
    it('on a page not served over https, says push needs https', async () => {
        const { backend, root } = await sheet({ platform: 'browser', pushSupported: () => false, secure: false }, fakePush(pushState()));
        expect(textOf(root.querySelector('.unsupported'))).toContain('Push needs an https page.');
        await backend.stop();
    });

    it('a failed registration offers Retry; push working says so', async () => {
        const push = fakePush(pushState({}, { [ACCOUNT]: 'error' }));
        const { backend, el, root } = await sheet({ platform: 'browser', pushSupported: () => true }, push);
        expect(textOf(root.querySelector('.push-error .push-error-text'))).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
        expect(textOf(root.querySelector('.push-error .push-error-raw .raw'))).toBe('boom');
        expect(root.querySelector('.tab-only')).not.toBeNull();
        await click(el, '.retry');
        expect(push.registered).toEqual([ACCOUNT]);
        push.set(pushState());
        await el.updateComplete;
        expect(root.querySelector('.push-on')).not.toBeNull();
        expect(root.querySelector('.retry')).toBeNull();
        await backend.stop();
    });
});
