// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Push, type AccountPush, type PushEnv } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import type { NativeCalls } from '../src/state/native-calls.js';
import type { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/notifications-sheet.js';
import { pushOf } from '../src/views/notifications-sheet.js';
import { seededStore } from './seeded-store.js';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * The Notifications sheet (views/notifications-sheet.ts): what this browser
 * may do -- unsupported, blocked, off, on -- with the one button that fits,
 * a row per account saying whether its messages reach a closed page and a
 * Retry where there is something to retry; and in a shell, the shell's own
 * sentence, no distributor, or the Android lock-screen calls row.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const g = globalThis as { __TAURI_INTERNALS__?: unknown; AndroidShell?: unknown };

function env(over: Partial<PushEnv> = {}): PushEnv {
    const records = new Map<string, PushRecord>();
    let enabled: boolean | null = null;
    return {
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
}

/** The sheet over a store of two accounts and a Push made with `over`. */
async function sheet(over: Partial<PushEnv> = {}, accounts: Partial<Record<string, AccountPush>> = {}, setup?: (store: Store) => void) {
    const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
    const push = new Push(store, env(over));
    store.feature('push', () => push);
    Object.assign(push.state.accounts, accounts);
    setup?.(store);
    const el = document.createElement('aim-notifications-sheet');
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const text = (sel: string) => root.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
    return { store, push, el, root, text };
}

afterEach(() => {
    document.body.replaceChildren();
    delete g.__TAURI_INTERNALS__;
    delete g.AndroidShell;
    vi.restoreAllMocks();
});

describe('the Notifications sheet in a browser', () => {
    it('says this browser cannot, on a secure page or not, and offers nothing to press', async () => {
        const { root, text } = await sheet({ supported: () => false });
        expect(root.querySelector('.card.browser')?.getAttribute('aria-label')).toBe('This browser');
        expect(text('.card.browser .note')).toMatch(/This browser cannot show notifications for another\.im/);
        expect(root.querySelector('.turn-on, .turn-off, .card.closed')).toBeNull();
    });

    it("says how to unblock a site the reader blocked, with no button and no account rows", async () => {
        const { root, text } = await sheet({ permission: () => 'denied' });
        expect(text('.card.browser .note')).toBe("Notifications are blocked for this site. Allow them in the browser's site settings, then come back here.");
        expect(root.querySelector('.turn-on, .turn-off')).toBeNull();
        expect(root.querySelector('.card.closed')).toBeNull();
    });

    it("offers to turn on when not yet allowed, which asks and registers every account", async () => {
        const { root, push } = await sheet({ permission: () => 'default' });
        expect(root.querySelector('.card.closed')).toBeNull();
        const enable = vi.spyOn(push, 'enable').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.turn-on')!.click();
        expect(enable).toHaveBeenCalledWith([ANN, WORK]);
    });

    it('when on, lists every account with its state, the service it goes through, and Retry only where it failed or is off', async () => {
        const { root, text, push } = await sheet(
            {},
            {
                [ANN]: { status: 'on', detail: '', service: 'push.another.im' },
                [WORK]: { status: 'error', detail: 'the push service did not give its key', service: '' },
            },
        );
        expect(text('.card.browser .note')).toMatch(/^New messages are announced while this page is open/);
        const rows = [...root.querySelectorAll<HTMLElement>('.row.account')];
        expect(rows.map((r) => r.dataset.acc)).toEqual([ANN, WORK]);
        expect(text(`[data-acc="${ANN}"] .status`)).toBe('On');
        expect(text(`[data-acc="${ANN}"] .through`)).toBe('Push through push.another.im');
        expect(root.querySelector(`[data-acc="${ANN}"] .retry`)).toBeNull();
        expect(text(`[data-acc="${WORK}"] .status`)).toBe('Failed');
        expect(root.querySelector(`[data-acc="${WORK}"] .status--error`)).not.toBeNull();
        expect(text(`[data-acc="${WORK}"] .detail`)).toBe('the push service did not give its key');
        const register = vi.spyOn(push, 'register').mockResolvedValue();
        root.querySelector<HTMLButtonElement>(`[data-acc="${WORK}"] .retry`)!.click();
        expect(register).toHaveBeenCalledWith(WORK);
    });

    it('words every state, an account it has not heard of as Off', async () => {
        const { text, root } = await sheet({}, { [ANN]: { status: 'no-service', detail: '', service: '' } });
        expect(text(`[data-acc="${ANN}"] .status`)).toBe('Not offered by this server');
        expect(root.querySelector(`[data-acc="${ANN}"] .retry`)).not.toBeNull();
        expect(text(`[data-acc="${WORK}"] .status`)).toBe('Off');
        expect(root.querySelector(`[data-acc="${WORK}"] .retry`)).not.toBeNull();
    });

    it('redraws as the controller moves, and Turn off withdraws push', async () => {
        const { root, el, push, text } = await sheet({}, { [ANN]: { status: 'working', detail: '', service: '' } });
        expect(text(`[data-acc="${ANN}"] .status`)).toBe('Setting up…');
        expect(root.querySelector(`[data-acc="${ANN}"] .retry`)).toBeNull();
        const disable = vi.spyOn(push, 'disable');
        root.querySelector<HTMLButtonElement>('.turn-off')!.click();
        expect(disable).toHaveBeenCalledOnce();
        await disable.mock.results[0]!.value;
        await el.updateComplete;
        expect(root.querySelector('.turn-on')).not.toBeNull();
        expect(root.querySelector('.card.closed')).toBeNull();
    });

    it('stops listening to the controller once closed', async () => {
        const { el, push } = await sheet();
        el.remove();
        const before = (el as unknown as { push: unknown }).push;
        await push.disable();
        expect((el as unknown as { push: unknown }).push).toBe(before);
    });

    it('is opened from the app menu', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        const item = menuItems('settings', undefined as never, store).find((i) => i.label === 'Notifications…');
        expect(item).toBeDefined();
        item!.run();
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('notifications');
    });

    it('makes one Push per store', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        expect(pushOf(store)).toBe(pushOf(store));
    });
});

describe('the Notifications sheet in a shell', () => {
    it("on the desktop, says the desktop announces messages, and asks for a distributor when there is none", async () => {
        g.__TAURI_INTERNALS__ = {};
        const { root, text } = await sheet({ supported: () => false });
        expect(text('.card.desktop .note')).toMatch(/^New messages are announced by your desktop/);
        expect(text('.card.closed .note')).toMatch(/install a UnifiedPush distributor/);
        expect(root.querySelector('.card.browser')).toBeNull();
    });

    it('on the desktop with a distributor, offers push under "This device"', async () => {
        g.__TAURI_INTERNALS__ = {};
        const { root } = await sheet({ permission: () => 'granted' });
        expect(root.querySelector('.card.browser')?.getAttribute('aria-label')).toBe('This device');
        expect(root.querySelector('.turn-off')).not.toBeNull();
    });

    it("in the Android app, says the app announces messages, and offers lock-screen calls while the system withholds them", async () => {
        g.__TAURI_INTERNALS__ = {};
        g.AndroidShell = fakeAndroidShell();
        const requestFullScreen = vi.fn(() => true);
        const { root, text } = await sheet({ supported: () => false }, {}, (store) =>
            store.feature('native-calls', () => ({ fullScreenAllowed: () => false, requestFullScreen }) as unknown as NativeCalls),
        );
        expect(text('.card.desktop .note')).toMatch(/^New messages are announced by the app while it is open/);
        root.querySelector<HTMLButtonElement>('.full-screen-calls')!.click();
        expect(requestFullScreen).toHaveBeenCalledOnce();
    });

    it('draws no lock-screen row where full-screen calls are allowed or the question does not arise', async () => {
        g.__TAURI_INTERNALS__ = {};
        for (const allowed of [true, null]) {
            const { root } = await sheet({ supported: () => false }, {}, (store) =>
                store.feature('native-calls', () => ({ fullScreenAllowed: () => allowed, requestFullScreen: () => false }) as unknown as NativeCalls),
            );
            expect(root.querySelector('.full-screen-calls')).toBeNull();
            document.body.replaceChildren();
        }
    });
});
