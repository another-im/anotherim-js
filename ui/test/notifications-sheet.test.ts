// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Push, type AccountPush, type PushEnv } from '../src/state/push.js';
import type { PushRecord } from '../src/push/keystore.js';
import type { NativeCalls } from '../src/state/native-calls.js';
import type { Store } from '../src/state/store.js';
import '../src/views/notifications-sheet.js';
import { registeredSheets } from '../src/views/sheets/registry.js';
import { pushOf } from '../src/views/notifications-sheet.js';
import { seededStore } from './seeded-store.js';
import { offerNoticeSound } from '../src/state/notifications.js';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * Settings, Notifications (views/notifications-sheet.ts): what this browser
 * may do -- unsupported, blocked, off, on -- with the one button that fits;
 * in a shell, the shell's own sentence, no distributor, or the Android
 * lock-screen calls row. An account's push -- whether its messages reach a
 * closed page, Retry where there is something to retry -- is on its page
 * under Settings, Accounts (`aim-account-push`).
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
    const el = document.createElement('aim-notification-settings');
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const text = (sel: string) => root.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
    return { store, push, el, root, text };
}

/** An account's push card, over the same kind of store. */
async function pushCard(acc: string, over: Partial<PushEnv> = {}, accounts: Partial<Record<string, AccountPush>> = {}) {
    const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
    const push = new Push(store, env(over));
    store.feature('push', () => push);
    Object.assign(push.state.accounts, accounts);
    const el = document.createElement('aim-account-push');
    el.store = store;
    el.acc = acc;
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

    it("lists no account here: each one's push is on its own page", async () => {
        const { root } = await sheet({}, { [ANN]: { status: 'on', detail: '', service: 'push.another.im' } });
        expect(root.querySelector('.row.account, .card.closed')).toBeNull();
    });
    it('redraws as the controller moves, and Turn off withdraws push', async () => {
        const { root, el, push } = await sheet({}, { [ANN]: { status: 'working', detail: '', service: '' } });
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

    it('is a page of Settings, no sheet of its own', () => {
        expect(registeredSheets()).not.toContain('notifications');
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

describe("an account's push, on its page under Settings, Accounts", () => {
    it('says its state, the service it goes through, and Retry only where it failed or is off', async () => {
        const on = await pushCard(ANN, {}, { [ANN]: { status: 'on', detail: '', service: 'push.another.im' } });
        expect(on.text(`[data-acc="${ANN}"] .status`)).toBe('On');
        expect(on.text(`[data-acc="${ANN}"] .through`)).toBe('Push through push.another.im');
        expect(on.root.querySelector('.retry')).toBeNull();
        document.body.replaceChildren();
        const failed = await pushCard(WORK, {}, { [WORK]: { status: 'error', detail: 'the push service did not give its key', service: '' } });
        expect(failed.text(`[data-acc="${WORK}"] .status`)).toBe('Failed');
        expect(failed.root.querySelector('.status--error')).not.toBeNull();
        expect(failed.text(`[data-acc="${WORK}"] .detail`)).toBe('the push service did not give its key');
        const register = vi.spyOn(failed.push, 'register').mockResolvedValue();
        failed.root.querySelector<HTMLButtonElement>('.retry')!.click();
        expect(register).toHaveBeenCalledWith(WORK);
    });

    it('words every state, an account it has not heard of as Off', async () => {
        const a = await pushCard(ANN, {}, { [ANN]: { status: 'no-service', detail: '', service: '' } });
        expect(a.text('.status')).toBe('Not offered by this server');
        expect(a.root.querySelector('.retry')).not.toBeNull();
        document.body.replaceChildren();
        const b = await pushCard(WORK);
        expect(b.text('.status')).toBe('Off');
        expect(b.root.querySelector('.retry')).not.toBeNull();
    });

    it('with notifications off on this device, says where they are turned on', async () => {
        const { root, text } = await pushCard(ANN, { permission: () => 'default' });
        expect(root.querySelector('.row.account')).toBeNull();
        expect(text('.push-off .note')).toBe('Turn on notifications in Settings, Notifications, to be told while it is closed.');
    });
});

// The user, 2026-10-12: "Notifications - they should contain also Sound (i.e.
// for Linux macOS etc) ... also Notification throttling ... By default
// throttling is off."
describe('the Notifications sheet: Sound and Notification throttling', () => {
    afterEach(() => offerNoticeSound(false));

    it('where the app plays its sound (the desktop): Sound, on by default, and the throttle, Off by default, with its five choices', async () => {
        g.__TAURI_INTERNALS__ = {};
        offerNoticeSound(true);
        const { root, store, el } = await sheet({ supported: () => false });
        const sound = root.querySelector<HTMLButtonElement>('.card.notices .notify-sound')!;
        expect(sound.getAttribute('aria-checked')).toBe('true');
        sound.click();
        expect(store.settings.get('notify_sound')).toBe('0');
        await el.updateComplete;
        expect(root.querySelector('.notify-sound')!.getAttribute('aria-checked')).toBe('false');
        const select = root.querySelector<HTMLSelectElement>('.card.notices select[data-group=notify-throttle]')!;
        expect([...select.options].map((o) => o.textContent!.trim())).toEqual(['Off', '10 seconds', '30 seconds', '1 minute', '5 minutes']);
        expect(select.value).toBe('0');
        select.value = '30';
        select.dispatchEvent(new Event('change'));
        expect(store.settings.get('notify_throttle')).toBe('30');
        await el.updateComplete;
        expect(root.querySelector<HTMLSelectElement>('select[data-group=notify-throttle]')!.value).toBe('30');
    });

    it('has no Sound where the app plays none (Android, whose channel sounds, a browser); the throttle in both', async () => {
        g.__TAURI_INTERNALS__ = {};
        g.AndroidShell = fakeAndroidShell();
        const android = await sheet({ supported: () => false });
        expect(android.root.querySelector('.notify-sound')).toBeNull();
        expect(android.root.querySelector('select[data-group=notify-throttle]')).not.toBeNull();
        delete g.__TAURI_INTERNALS__;
        delete g.AndroidShell;
        const browser = await sheet();
        expect(browser.root.querySelector('.notify-sound')).toBeNull();
        expect(browser.root.querySelector('select[data-group=notify-throttle]')).not.toBeNull();
    });
});

// #40, bmt: "Notifications settings have only a Sound on/off switch, and the
// notification sound can't be changed ... a list of built-in sounds to choose
// from, with a preview button".
describe('the Notifications sheet: Notification sound (#40)', () => {
    const played: string[] = [];
    beforeEach(() => {
        played.length = 0;
        vi.stubGlobal(
            'Audio',
            class {
                currentTime = 0;
                constructor(readonly src: string) {}
                play() {
                    played.push(this.src);
                    return Promise.resolve();
                }
            },
        );
    });
    afterEach(() => {
        offerNoticeSound(false);
        vi.unstubAllGlobals();
        delete g.__TAURI_INTERNALS__;
    });

    async function desktop() {
        g.__TAURI_INTERNALS__ = {};
        offerNoticeSound(true);
        return sheet({ supported: () => false });
    }

    it('shows the chosen sound under Sound, the rising pair by default, and opens the six on a click', async () => {
        const { root, el } = await desktop();
        const row = root.querySelector<HTMLButtonElement>('.card.notices .notify-sound-name')!;
        expect(row.textContent).toContain('Notification sound');
        expect(row.textContent).toContain('Rising pair');
        expect(row.disabled).toBe(false);
        expect(root.querySelector('#notify-sound-list')).toBeNull();
        row.click();
        await el.updateComplete;
        expect(row.getAttribute('aria-expanded')).toBe('true');
        const names = [...root.querySelectorAll<HTMLElement>('.sound-choice')].map((c) => c.dataset.sound);
        expect(names).toEqual(['rising-pair', 'soft-pop', 'chime', 'bell', 'click', 'drop']);
        expect(root.querySelector('.sound-choice[data-sound=rising-pair] .pick')!.getAttribute('aria-checked')).toBe('true');
    });

    it('picks a sound on a click and previews each through Audio with its own file', async () => {
        const { root, el, store } = await desktop();
        root.querySelector<HTMLButtonElement>('.notify-sound-name')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.sound-choice[data-sound=bell] .play')!.click();
        expect(played).toEqual(['/sounds/bell.wav']);
        // A preview is not a choice.
        expect(store.settings.get('notify_sound_name', '')).toBe('');
        root.querySelector<HTMLButtonElement>('.sound-choice[data-sound=soft-pop] .play')!.click();
        root.querySelector<HTMLButtonElement>('.sound-choice[data-sound=rising-pair] .play')!.click();
        expect(played).toEqual(['/sounds/bell.wav', '/sounds/message.wav', '/sounds/notification.wav']);
        root.querySelector<HTMLButtonElement>('.sound-choice[data-sound=chime] .pick')!.click();
        expect(store.settings.get('notify_sound_name', '')).toBe('chime');
        await el.updateComplete;
        expect(root.querySelector('.sound-choice[data-sound=chime] .pick')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector('.sound-choice[data-sound=rising-pair] .pick')!.getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('.notify-sound-name')!.textContent).toContain('Chime');
    });

    it('is disabled, its list closed, while Sound is off', async () => {
        const { root, el, store } = await desktop();
        root.querySelector<HTMLButtonElement>('.notify-sound-name')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.notify-sound')!.click();
        expect(store.settings.get('notify_sound', '')).toBe('0');
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.notify-sound-name')!.disabled).toBe(true);
        expect(root.querySelector('#notify-sound-list')).toBeNull();
    });

    it('is not there where the app plays no sound', async () => {
        const { root } = await sheet();
        expect(root.querySelector('.notify-sound-name')).toBeNull();
    });
});
