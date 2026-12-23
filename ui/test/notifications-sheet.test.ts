// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LitElement } from 'lit';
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
import { deliveryOf, type AndroidDistributors, type DeliveryEnv, type DesktopBackground } from '../src/state/delivery.js';

/*
 * Settings, Notifications (views/notifications-sheet.ts; the user,
 * 2026-10-27: "useful is less than half"): one card, headed Notifications
 * since it shares Notifications and calls with the call devices -- in a
 * browser whether it may notify (one switch, or why it cannot), Notification
 * sound where the app plays one (a picker with Off), and in the Android app
 * the lock-screen calls row while the system withholds them; no text-only
 * cards. Since the redesign of 2026-11-29 the element draws in three places
 * by its `kind`: `main` is that card; `advanced` is Filter notifications on
 * the server and Combine notifications, bare rows for the page's folded
 * Advanced card; `system` is the System page's card with the tray icon,
 * Stay connected when closed and Start with the system. An account's push -- whether its messages reach a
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

/** The sheet over a store of two accounts and a Push made with `over`, drawing the rows of `kind`. */
async function sheet(
    over: Partial<PushEnv> = {},
    accounts: Partial<Record<string, AccountPush>> = {},
    setup?: (store: Store) => void,
    kind: 'main' | 'advanced' | 'system' = 'main',
) {
    const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
    const push = new Push(store, env(over));
    store.feature('push', () => push);
    Object.assign(push.state.accounts, accounts);
    setup?.(store);
    const el = document.createElement('aim-notification-settings');
    el.store = store;
    el.kind = kind;
    document.body.appendChild(el);
    await el.updateComplete;
    // Drawn into the page's own tree (Settings' search reads its rows), no shadow root.
    const root = el as HTMLElement;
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
    it('is one card headed Notifications (beside the call devices since 2026-11-22) and no text-only cards', async () => {
        const { root } = await sheet({ permission: () => 'default' });
        const cards = root.querySelectorAll('.card');
        expect(cards).toHaveLength(1);
        expect(cards[0]!.classList.contains('notices')).toBe(true);
        expect(cards[0]!.getAttribute('aria-label')).toBe('Notifications');
        expect(cards[0]!.querySelector('header h3')?.textContent?.trim()).toBe('Notifications');
        expect(root.querySelector('.card.browser, .card.desktop, .card.closed')).toBeNull();
    });

    it('says this browser cannot, on a secure page or not, and offers nothing to press', async () => {
        const { root, text } = await sheet({ supported: () => false });
        expect(text('.notices .browser-unsupported')).toMatch(/^This browser cannot show notifications/);
        expect(root.querySelector('.notify-push, .notify-permission, .vendor-push')).toBeNull();
    });

    it("says how to unblock a site the reader blocked, with no switch and no account rows", async () => {
        const { root, text } = await sheet({ permission: () => 'denied' });
        expect(text('.notices .browser-denied')).toBe("Blocked for this site. Allow them in the browser's site settings.");
        expect(root.querySelector('.notify-push, .notify-permission, .vendor-push')).toBeNull();
        expect(root.querySelector('.row.account')).toBeNull();
    });

    it('asks for the permission alone from its switch, and pushes only from the push switch, which names the service', async () => {
        const { root, push } = await sheet({ permission: () => 'default' });
        const allow = root.querySelector<HTMLButtonElement>('.notify-permission')!;
        expect(allow.getAttribute('aria-checked')).toBe('false');
        const ask = vi.spyOn(push, 'allowNotifications').mockResolvedValue('granted');
        const enable = vi.spyOn(push, 'enable').mockResolvedValue();
        allow.click();
        expect(ask).toHaveBeenCalledOnce();
        expect(enable).not.toHaveBeenCalled();
        const sw = root.querySelector<HTMLButtonElement>('.vendor-push')!;
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(sw.closest('.row')?.textContent).toContain('Push through');
        sw.click();
        expect(enable).toHaveBeenCalledWith([ANN, WORK]);
    });

    it('shows a given permission on, greyed, with where to take it back', async () => {
        const { root } = await sheet({});
        const allow = root.querySelector<HTMLButtonElement>('.notify-permission')!;
        expect(allow.getAttribute('aria-checked')).toBe('true');
        expect(allow.closest('.row')?.textContent).toContain("To turn them off, use the browser's site settings.");
    });

    it("lists no account here: each one's push is on its own page", async () => {
        const { root } = await sheet({}, { [ANN]: { status: 'on', detail: '', service: 'push.another.im' } });
        expect(root.querySelector('.row.account, .card.closed')).toBeNull();
    });

    it('redraws as the controller moves, and turning the switch off withdraws push', async () => {
        const { root, el, push } = await sheet({}, { [ANN]: { status: 'working', detail: '', service: '' } });
        const sw = () => root.querySelector<HTMLButtonElement>('.vendor-push')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        const disable = vi.spyOn(push, 'disable');
        sw().click();
        expect(disable).toHaveBeenCalledOnce();
        await disable.mock.results[0]!.value;
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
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
    it('on the desktop: the Push switch only where a distributor can push, no sentence about the desktop, no distributor card', async () => {
        g.__TAURI_INTERNALS__ = {};
        for (const supported of [false, true]) {
            const { root } = await sheet({ supported: () => supported });
            expect(!!root.querySelector('.notify-push')).toBe(supported);
            expect(root.querySelector('.card.desktop, .card.closed, .card.browser')).toBeNull();
            expect(root.textContent).not.toMatch(/New messages are announced|install a UnifiedPush distributor/);
            document.body.replaceChildren();
        }
    });

    it('on the desktop with a distributor, Push turns off and on from its switch, the off kept (the owner, 2026-12-07)', async () => {
        g.__TAURI_INTERNALS__ = {};
        const { root, push, el } = await sheet({ supported: () => true }, { [ANN]: { status: 'on', detail: '', service: 'push.another.im' } });
        const sw = () => root.querySelector<HTMLButtonElement>('.notify-push')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(sw().closest('.row')!.textContent).toContain('Push');
        const withdraw = vi.spyOn(push, 'withdraw').mockResolvedValue();
        sw().click();
        await vi.waitFor(() => expect(withdraw).toHaveBeenCalledOnce());
        await el.updateComplete;
        expect(push.state.off).toBe(true);
        expect(sw().getAttribute('aria-checked')).toBe('false');
        const enable = vi.spyOn(push, 'enable').mockResolvedValue();
        sw().click();
        await vi.waitFor(() => expect(enable).toHaveBeenCalledWith([ANN, WORK]));
        expect(push.state.off).toBe(false);
    });

    it('on the desktop, a push turned off by an older version reads as the switch off, and turns on from it', async () => {
        g.__TAURI_INTERNALS__ = {};
        const off = await sheet({ supported: () => true }, {}, (store) => void store);
        await off.push.disable();
        await off.el.updateComplete;
        const sw = off.root.querySelector<HTMLButtonElement>('.notify-push')!;
        expect(sw.getAttribute('aria-checked')).toBe('false');
        const enable = vi.spyOn(off.push, 'enable').mockResolvedValue();
        sw.click();
        await vi.waitFor(() => expect(enable).toHaveBeenCalledWith([ANN, WORK]));
    });

    it("in the Android app, offers lock-screen calls while the system withholds them, in one row", async () => {
        g.__TAURI_INTERNALS__ = {};
        g.AndroidShell = fakeAndroidShell();
        const requestFullScreen = vi.fn(() => true);
        const { root, text } = await sheet({ supported: () => false }, {}, (store) =>
            store.feature('native-calls', () => ({ fullScreenAllowed: () => false, requestFullScreen }) as unknown as NativeCalls),
        );
        expect(text('.full-screen-calls')).toMatch(/^Allow calls over the lock screen Otherwise a call is a notification/);
        expect(root.querySelector('.note')).toBeNull();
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
        // The raw words under Details, the reader's above them.
        expect(failed.text(`[data-acc="${WORK}"] .push-error-text`)).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
        expect(failed.text(`[data-acc="${WORK}"] .push-error-raw .raw`)).toBe('the push service did not give its key');
        const register = vi.spyOn(failed.push, 'register').mockResolvedValue();
        failed.root.querySelector<HTMLButtonElement>('.retry')!.click();
        expect(register).toHaveBeenCalledWith(WORK);
    });

    it('puts a failure under the text, named after the distributor, and the state with Retry on a line of their own', async () => {
        const raw = 'the UnifiedPush distributor gave no endpoint';
        const { root, text, push } = await pushCard(ANN, {}, { [ANN]: { status: 'error', detail: raw, service: 'push.another.im', public: true } });
        Object.assign(push.state, { distributor: 'ntfy' });
        const el = root.host as LitElement;
        el.requestUpdate();
        await el.updateComplete;
        const row = root.querySelector(`[data-acc="${ANN}"]`)!;
        expect(row.classList.contains('failed')).toBe(true);
        // In the text, after the service line; the state and Retry come after the text, in .side.
        const parts = [...row.children].map((c) => c.className);
        expect(parts).toEqual(['text', 'side']);
        expect(row.querySelector('.text .through + .push-error-text')).not.toBeNull();
        expect(text('.push-error-text')).toBe(
            'The ntfy app does not answer. Open it, allow UnifiedPush, check its server, then Retry.',
        );
        expect(root.querySelector('.push-error-text')!.getAttribute('data-kind')).toBe('no-answer');
        // The raw words are not in the subtitle: only under Details, closed, with Copy.
        expect(text('.through')).toBe('Push through another.im');
        const details = root.querySelector<HTMLDetailsElement>('.push-error-raw')!;
        expect(details.open).toBe(false);
        expect(text('.push-error-raw summary')).toBe('Details');
        expect(text('.push-error-raw .raw')).toBe(raw);
        expect(root.querySelector('.push-error-raw .copy')).not.toBeNull();
        expect(text('.side .status')).toBe('Failed');
        expect(root.querySelector('.side .retry')).not.toBeNull();
    });

    it('keeps a working state beside the text, with no failure words', async () => {
        const { root } = await pushCard(ANN, {}, { [ANN]: { status: 'on', detail: '', service: 'push.another.im' } });
        const row = root.querySelector(`[data-acc="${ANN}"]`)!;
        expect(row.classList.contains('failed')).toBe(false);
        expect(root.querySelector('.push-error-text, .push-error-raw')).toBeNull();
    });

    it('words every state, an account it has not heard of as Off', async () => {
        const a = await pushCard(ANN, {}, { [ANN]: { status: 'no-service', detail: '', service: '' } });
        expect(a.text('.status')).toBe('Not offered by this server');
        expect(a.root.querySelector('.retry')).toBeNull();
        document.body.replaceChildren();
        const b = await pushCard(WORK);
        expect(b.text('.status')).toBe('Off');
        expect(b.root.querySelector('.retry')).not.toBeNull();
    });

    // r12 (/tmp/push.png): a server without push showed its detail and the
    // state word side by side, the two drawn over each other, with a Retry
    // that cannot help.
    it('a server without push: one line, no state word beside it, no Retry', async () => {
        const detail = 'This server offers no web push service.';
        const a = await pushCard(ANN, {}, { [ANN]: { status: 'no-service', detail, service: '' } });
        const row = a.root.querySelector(`[data-acc="${ANN}"]`)!;
        expect([...row.querySelectorAll('.detail')].map((e) => e.textContent?.trim())).toEqual([detail]);
        expect(row.querySelector('.status')).toBeNull();
        expect(row.querySelector('.retry')).toBeNull();
    });

    // r12 FP-1: an account on another server pushing through another.im's
    // public App Server says so in one line, by name, not by its JID.
    it('a public registration: Push through another.im, one line', async () => {
        const a = await pushCard(ANN, {}, { [ANN]: { status: 'on', detail: '', service: 'push.another.im', public: true } });
        const row = a.root.querySelector(`[data-acc="${ANN}"]`)!;
        expect([...row.querySelectorAll('.detail')].map((e) => e.textContent?.trim())).toEqual(['Push through another.im']);
        expect(a.text('.status')).toBe('On');
        expect(row.querySelector('.retry')).toBeNull();
    });

    // Forge #267: Android took Google's push by itself, the push app in use uninstalled.
    it('says when Google push took over from a removed push app, under the service', async () => {
        const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
        const push = new Push(store, env({}));
        store.feature('push', () => push);
        Object.assign(push.state, { fallback: 'gone' });
        Object.assign(push.state.accounts, { [ANN]: { status: 'on', detail: '', service: 'push.another.im' } });
        const el = document.createElement('aim-account-push');
        el.store = store;
        el.acc = ANN;
        document.body.appendChild(el);
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector(`[data-acc="${ANN}"]`)!;
        expect([...row.querySelectorAll('.detail')].map((e) => e.textContent?.trim())).toEqual([
            'Push through push.another.im',
            'The push app was removed; Google push now.',
        ]);
        // Not while the account's push is not on: its own words then.
        push.state.accounts[ANN] = { status: 'working', detail: '', service: 'push.another.im' };
        el.requestUpdate();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.fallback')).toBeNull();
    });

    it('with notifications off on this device, draws no card at all', async () => {
        const { root } = await pushCard(ANN, { permission: () => 'default' });
        expect(root.querySelector('.row.account')).toBeNull();
        expect(root.querySelector('.card')).toBeNull();
    });
});

// The user, 2026-10-12: "Notifications - they should contain also Sound ...
// also Notification throttling ... By default throttling is off"; #40, bmt: a
// list of built-in sounds with a preview button; 2026-10-27: Sound one row, a
// picker with the sounds plus Off, and "Combine notifications"; 2026-11-29:
// Combine is one of the `advanced` rows, for the page's folded Advanced card.
describe('the Notifications sheet: Sound and Combine notifications', () => {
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

    async function desktop(kind: 'main' | 'advanced' = 'main') {
        g.__TAURI_INTERNALS__ = {};
        offerNoticeSound(true);
        return sheet({ supported: () => false }, {}, undefined, kind);
    }

    it('Notification sound is one row saying the sound in force, the rising pair by default; a click opens Off and the six', async () => {
        const { root, el } = await desktop();
        const row = root.querySelector<HTMLButtonElement>('.card.notices .notify-sound')!;
        expect(row.textContent).toContain('Notification sound');
        expect(row.textContent).toContain('Rising pair');
        expect(root.querySelector('.notify-sound-name')).toBeNull();
        expect(root.querySelector('#notify-sound-list')).toBeNull();
        row.click();
        await el.updateComplete;
        expect(row.getAttribute('aria-expanded')).toBe('true');
        const names = [...root.querySelectorAll<HTMLElement>('.sound-choice')].map((c) => c.dataset.sound);
        expect(names).toEqual(['off', 'rising-pair', 'soft-pop', 'chime', 'bell', 'click', 'drop']);
        expect(root.querySelector('.sound-choice[data-sound=rising-pair] .pick')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector('.sound-choice[data-sound=off] .play')).toBeNull();
    });

    it('picks a sound on a click and previews each through Audio with its own file', async () => {
        const { root, el, store } = await desktop();
        root.querySelector<HTMLButtonElement>('.notify-sound')!.click();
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
        expect(root.querySelector('.notify-sound')!.textContent).toContain('Chime');
    });

    it('Off silences the notices and the quieter sound in the open chat, and a sound turns it back on', async () => {
        const { root, el, store } = await desktop();
        root.querySelector<HTMLButtonElement>('.notify-sound')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.sound-choice[data-sound=off] .pick')!.click();
        expect(store.settings.get('notify_sound', '')).toBe('0');
        await el.updateComplete;
        expect(root.querySelector('.notify-sound')!.textContent).toContain('Off');
        expect(root.querySelector('.sound-choice[data-sound=off] .pick')!.getAttribute('aria-checked')).toBe('true');
        expect(root.querySelector('.sound-choice[data-sound=rising-pair] .pick')!.getAttribute('aria-checked')).toBe('false');
        root.querySelector<HTMLButtonElement>('.sound-choice[data-sound=drop] .pick')!.click();
        expect(store.settings.get('notify_sound', '')).toBe('1');
        expect(store.settings.get('notify_sound_name', '')).toBe('drop');
    });

    it('Combine notifications, among the advanced rows with no card of their own, keeps the five choices, Off by default, with one line under it', async () => {
        const { root, store, el } = await desktop('advanced');
        expect(root.querySelector('.card')).toBeNull();
        const select = root.querySelector<HTMLSelectElement>('select[data-group=notify-throttle]')!;
        const row = select.closest('.row')!;
        expect(row.textContent).toContain('Combine notifications');
        expect(row.textContent).toContain('At most one in the chosen time');
        expect(root.textContent).not.toContain('Notification throttling');
        expect([...select.options].map((o) => o.textContent!.trim())).toEqual(['Off', '10 seconds', '30 seconds', '1 minute', '5 minutes']);
        expect(select.value).toBe('0');
        select.value = '30';
        select.dispatchEvent(new Event('change'));
        expect(store.settings.get('notify_throttle')).toBe('30');
        await el.updateComplete;
        expect(root.querySelector<HTMLSelectElement>('select[data-group=notify-throttle]')!.value).toBe('30');
    });

    it('has no Sound where the app plays none (Android, whose channel sounds, a browser); Combine in both, among the advanced rows', async () => {
        g.__TAURI_INTERNALS__ = {};
        g.AndroidShell = fakeAndroidShell();
        const android = await sheet({ supported: () => false });
        expect(android.root.querySelector('.notify-sound')).toBeNull();
        expect(android.root.querySelector('select[data-group=notify-throttle]')).toBeNull();
        const androidAdvanced = await sheet({ supported: () => false }, {}, undefined, 'advanced');
        expect(androidAdvanced.root.querySelector('select[data-group=notify-throttle]')).not.toBeNull();
        delete g.__TAURI_INTERNALS__;
        delete g.AndroidShell;
        const browser = await sheet();
        expect(browser.root.querySelector('.notify-sound')).toBeNull();
        expect(browser.root.querySelector('select[data-group=notify-throttle]')).toBeNull();
        const browserAdvanced = await sheet({}, {}, undefined, 'advanced');
        expect(browserAdvanced.root.querySelector('select[data-group=notify-throttle]')).not.toBeNull();
    });
});

/*
 * #159: "Start with the system" was only in the delivery sheet, seen at the
 * first run and then only while delivery has a problem; Settings has it too
 * on Linux and Windows, wherever the shell can set it, and the switch sets
 * it through the same shell call. On the System page's card (`kind`
 * `system`) since 2026-11-29; it was on Notifications.
 */
describe('Start with the system in Settings (#159)', () => {
    const WEBVIEWS = {
        linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)',
        windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        macos: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    };

    async function withAutostart(ua: string, over: Partial<DesktopBackground> = {}) {
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
        g.__TAURI_INTERNALS__ = {};
        let settings: DesktopBackground = { hideOnClose: true, hideOnCloseAvailable: true, autostart: false, autostartAvailable: true, ...over };
        const sets: Array<Partial<DesktopBackground>> = [];
        const desktop = {
            status: async () => settings,
            set: async (part: Partial<DesktopBackground>) => (sets.push(part), (settings = { ...settings, ...part })),
        };
        const view = await sheet(
            { supported: () => false },
            {},
            (store) => {
                deliveryOf(store, { platform: 'desktop', pushSupported: () => false, desktop, seen: { get: () => true, set: () => undefined } });
            },
            'system',
        );
        return { ...view, sets };
    }

    it('shows the switch on Linux and Windows, as the shell reads it, and sets it from a click', async () => {
        for (const os of ['linux', 'windows'] as const) {
            const { root, el, sets } = await withAutostart(WEBVIEWS[os]);
            await vi.waitFor(() => expect(root.querySelector('.card.system .autostart')).not.toBeNull());
            const row = root.querySelector<HTMLElement>('.autostart')!;
            expect(row.closest('.row')!.textContent).toContain('Start with the system');
            expect(row.getAttribute('aria-checked')).toBe('false');
            row.click();
            await vi.waitFor(() => expect(sets).toEqual([{ autostart: true }]));
            await el.updateComplete;
            await vi.waitFor(() => expect(root.querySelector('.autostart')!.getAttribute('aria-checked')).toBe('true'));
            document.body.replaceChildren();
            vi.restoreAllMocks();
        }
    });

    it('says when the entry starts a program that is gone', async () => {
        const { root } = await withAutostart(WEBVIEWS.linux, { autostart: true, autostartStale: true });
        await vi.waitFor(() => expect(root.querySelector('.autostart-stale')).not.toBeNull());
    });

    it('has no row on macOS, where the shell cannot set it, or in a browser', async () => {
        const mac = await withAutostart(WEBVIEWS.macos);
        await deliveryOf(mac.store).refresh();
        await mac.el.updateComplete;
        expect(mac.root.querySelector('.autostart, .no-autostart')).toBeNull();
        document.body.replaceChildren();
        vi.restoreAllMocks();
        const linux = await withAutostart(WEBVIEWS.linux, { autostartAvailable: false });
        await deliveryOf(linux.store).refresh();
        await linux.el.updateComplete;
        expect(linux.root.querySelector('.autostart, .no-autostart')).toBeNull();
        document.body.replaceChildren();
        delete g.__TAURI_INTERNALS__;
        const browser = await sheet({}, {}, undefined, 'system');
        expect(browser.root.querySelector('.autostart, .no-autostart')).toBeNull();
    });
});

describe('Android: how messages arrive while closed, in Notifications itself (the user, 2026-12-05)', () => {
    type Bg = { exempt: boolean; service: boolean };
    /** The Android app's delivery over a stand-in shell: no distributor, `bg` the background status, `google` Google's push in the gms build. */
    async function android(bg: Bg, google: { offered: boolean; chosen: boolean } | null = null, over: Partial<PushEnv> = { supported: () => false }) {
        const calls = { service: [] as boolean[], exemption: 0, useGoogle: [] as boolean[] };
        let status = { ...bg };
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => !!google?.chosen,
            android: {
                status: () => status,
                requestExemption: () => void calls.exemption++,
                setService: (on) => (calls.service.push(on), (status = { ...status, service: on })),
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
                google: () => google,
                useGoogle: (on) => void calls.useGoogle.push(on),
            },
            seen: { get: () => true, set: () => undefined },
            secure: true,
        };
        // The Android app is a shell: no browser permission rows of its own.
        g.__TAURI_INTERNALS__ = {};
        const view = await sheet(over, {}, (store) => void deliveryOf(store, env));
        return { ...view, calls };
    }
    const section = (root: HTMLElement) => root.querySelector<HTMLElement>('.card.delivery-section');

    it('with a warning: the section is there, its first line says what is wrong, and the controls are under it, no Fix', async () => {
        const { root, text, calls, el } = await android({ exempt: false, service: false });
        const s = section(root)!;
        expect(s.querySelector('header h3')!.textContent!.trim()).toBe('While another.im is closed');
        const status = s.querySelector('.rows > .delivery-status')!;
        expect(status.classList.contains('delivery--warn')).toBe(true);
        expect(text('.delivery-status')).toMatch(/^Messages may not arrive while another\.im is closed\. ?Messages arrive only while another\.im is open\.$/);
        expect(s.querySelector('.rows > *')).toBe(status);
        expect(text('.no-distributor')).toMatch(/ntfy/);
        expect(s.querySelector('a.get-distributor')).not.toBeNull();
        expect(s.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false');
        // The warning is the section's line now, not a row with Fix in the Notifications card.
        expect(root.querySelector('.card.notices .row.delivery')).toBeNull();
        expect(root.textContent).not.toMatch(/\bFix\b/);
        s.querySelector<HTMLButtonElement>('.background-switch')!.click();
        await vi.waitFor(() => expect(calls.service).toEqual([true]));
        await el.updateComplete;
        expect(section(root)!.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('true');
        expect(section(root)!.querySelector('.request-exemption')).not.toBeNull();
    });

    it('without a warning: the same section, how they arrive in words, Stay connected on and off from its switch', async () => {
        const { root, text, calls } = await android({ exempt: true, service: true });
        const s = section(root)!;
        const status = s.querySelector('.delivery-status')!;
        expect(status.classList.contains('delivery--warn')).toBe(false);
        expect(text('.delivery-status')).toBe('another.im stays connected in the background.');
        const sw = s.querySelector<HTMLButtonElement>('.background-switch')!;
        expect(sw.getAttribute('aria-checked')).toBe('true');
        expect(s.querySelector('.request-exemption')).toBeNull();
        sw.click();
        expect(calls.service).toEqual([false]);
    });

    it("the gms build: Use Google push and a push app, none picked, Stay connected its own switch; Google's switch only here once picked", async () => {
        const choose = await android({ exempt: false, service: false }, { offered: true, chosen: false });
        const s = section(choose.root)!;
        expect(s.querySelector('.use-google')).not.toBeNull();
        expect(s.querySelector('a.get-distributor')!.textContent!.trim()).toBe('Install a push app');
        // Staying connected is its own switch, always there: not offered again among the ways of push.
        expect(s.querySelector('.stay-connected-choice')).toBeNull();
        expect(s.querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false');
        s.querySelector<HTMLButtonElement>('.use-google')!.click();
        await vi.waitFor(() => expect(choose.calls.useGoogle).toEqual([true]));
        document.body.replaceChildren();
        const chosen = await android({ exempt: false, service: false }, { offered: true, chosen: true }, { supported: () => true });
        expect(chosen.root.querySelectorAll('.vendor-push')).toHaveLength(1);
        expect(chosen.root.querySelector('.card.notices .vendor-push')).toBeNull();
        expect(section(chosen.root)!.querySelector('.vendor-push')!.getAttribute('aria-checked')).toBe('true');
    });

    it("Push, one switch for the device: off hides Google's switch and the push app, keeps Stay connected, and is kept (the owner, 2026-12-07)", async () => {
        const { root, el, push, calls } = await android({ exempt: true, service: false }, { offered: true, chosen: true }, { supported: () => true });
        const s = () => section(root)!;
        const sw = () => s().querySelector<HTMLButtonElement>('.push-switch')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(s().querySelector('.vendor-push')).not.toBeNull();
        expect(s().querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false');
        sw().click();
        await vi.waitFor(() => expect(push.state.off).toBe(true));
        await el.updateComplete;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(s().querySelector('.vendor-push, .use-google, a.get-distributor')).toBeNull();
        expect(s().querySelector('.background-switch')!.getAttribute('aria-checked')).toBe('false');
        // Both off: the one line, no warning; Google's pick left as it was.
        expect(s().querySelector('.delivery--warn')).toBeNull();
        expect(s().querySelector('.delivery-status')!.textContent!.trim()).toBe('Messages arrive only while another.im is open.');
        expect(calls.useGoogle).toEqual([]);
        expect(calls.service).toEqual([]);
        // A page started afresh reads it off still.
        expect(new Push(el.store, { ...env({ supported: () => true }), enabled: { get: () => false, set: () => undefined } }).state.off).toBe(true);
        // The withdrawal done, the switch takes clicks again.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().disabled).toBe(false);
        });
        sw().click();
        await vi.waitFor(() => expect(push.state.off).toBe(false));
        await el.updateComplete;
        expect(s().querySelector('.vendor-push')).not.toBeNull();
    });

    it('is nowhere on the desktop or in a browser, where the warning keeps its row with Fix', async () => {
        const browser = await sheet({ supported: () => false });
        expect(section(browser.root)).toBeNull();
        expect(browser.root.querySelector('.card.notices .row.delivery')).not.toBeNull();
        document.body.replaceChildren();
        g.__TAURI_INTERNALS__ = {};
        const desktop = await sheet({ supported: () => false }, {}, (store) =>
            void deliveryOf(store, { platform: 'desktop', pushSupported: () => false, seen: { get: () => true, set: () => undefined } }),
        );
        expect(section(desktop.root)).toBeNull();
    });

    it("an account's Push leads there on Android, and only there", async () => {
        const make = async (platform: 'android' | 'browser') => {
            const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
            const push = new Push(store, env());
            store.feature('push', () => push);
            await push.enable([]);
            if (platform === 'android')
                deliveryOf(store, {
                    platform: 'android',
                    pushSupported: () => true,
                    android: { status: () => ({ exempt: true, service: false }), requestExemption: () => undefined, setService: () => undefined, notificationsAllowed: () => true, requestNotifications: async () => true },
                    seen: { get: () => true, set: () => undefined },
                });
            const el = document.createElement('aim-account-push');
            el.store = store;
            el.acc = ANN;
            document.body.appendChild(el);
            await el.updateComplete;
            return el;
        };
        const el = await make('android');
        const jumps: unknown[] = [];
        document.body.addEventListener('settings-jump', (e) => jumps.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.delivery-link')!.click();
        expect(jumps).toEqual([{ section: 'notifications', row: '.card.delivery-section' }]);
        document.body.replaceChildren();
        const web = await make('browser');
        expect(web.shadowRoot!.querySelector('.delivery-link')).toBeNull();
    });

    // The owner's ruling, 2026-12-07: the build without Google stays connected with no push app, so "No UnifiedPush app is installed" is no state of it.
    it("the build without Google, its push app gone: an account's Push says how messages arrive instead, not the missing push app; the gms build says that as before", async () => {
        const make = async (free: boolean) => {
            const { store } = await seededStore({ [ANN]: [], [WORK]: [] });
            const push = new Push(store, env());
            store.feature('push', () => push);
            await push.enable([]);
            Object.assign(push.state.accounts, { [ANN]: { status: 'error', detail: 'no UnifiedPush distributor is installed', service: '' } });
            deliveryOf(store, {
                platform: 'android',
                pushSupported: () => false,
                android: {
                    free,
                    status: () => ({ exempt: true, service: true, stay: 'yes' as const }),
                    requestExemption: () => undefined,
                    setService: () => undefined,
                    notificationsAllowed: () => true,
                    requestNotifications: async () => true,
                },
                seen: { get: () => true, set: () => undefined },
            });
            const el = document.createElement('aim-account-push');
            el.store = store;
            el.acc = ANN;
            document.body.appendChild(el);
            await el.updateComplete;
            return el.shadowRoot!;
        };
        const text = (root: ShadowRoot) => root.textContent!.replace(/\s+/g, ' ').trim();
        const free = await make(true);
        expect(free.querySelector('.stay-line')!.textContent!.trim()).toBe('another.im stays connected in the background.');
        expect(text(free)).not.toContain('UnifiedPush');
        expect(free.querySelector('.retry')).toBeNull();
        expect(free.querySelector('.delivery-link')).not.toBeNull();
        document.body.replaceChildren();
        const gms = await make(false);
        expect(text(gms)).toContain('No UnifiedPush app is installed. Install ntfy or Sunup, then Retry.');
        expect(gms.querySelector('.stay-line')).toBeNull();
    });
});

describe("Android: the push app pushes come through (the owner's report, 2026-12-06: Monocles beside ntfy)", () => {
    const NTFY = { id: 'io.heckel.ntfy', label: 'ntfy', embedded: false };
    const SUNUP = { id: 'org.unifiedpush.distributor.sunup', label: 'Sunup', embedded: false };
    const MONOCLES = { id: 'de.monocles.chat', label: 'monocles chat', embedded: true };
    type Ds = AndroidDistributors;

    /** Settings, Notifications on Android over a shell with these distributors, push on; `accounts` the registrations' states. */
    async function android(ds: Ds, accounts: Partial<Record<string, AccountPush>> = {}, distributor = '') {
        const picks: string[] = [];
        let now = ds;
        const env: DeliveryEnv = {
            platform: 'android',
            pushSupported: () => true,
            android: {
                status: () => ({ exempt: true, service: false }),
                requestExemption: () => undefined,
                setService: () => undefined,
                notificationsAllowed: () => true,
                requestNotifications: async () => true,
                distributors: () => now,
                chooseDistributor: (id) => {
                    picks.push(id);
                    now = { ...now, current: id, choose: false };
                },
            },
            seen: { get: () => true, set: () => undefined },
            secure: true,
        };
        g.__TAURI_INTERNALS__ = {};
        const view = await sheet({}, {}, (store) => void deliveryOf(store, env));
        const registered: string[] = [];
        vi.spyOn(view.push, 'register').mockImplementation(async (acc: string) => void registered.push(acc));
        await view.push.enable([]);
        Object.assign(view.push.state.accounts, accounts);
        if (distributor) Object.assign(view.push.state, { distributor });
        await deliveryOf(view.store).refresh();
        await view.el.updateComplete;
        const s = () => view.root.querySelector<HTMLElement>('.card.delivery-section')!;
        const options = () => [...s().querySelectorAll<HTMLButtonElement>('.distributor-option')];
        return { ...view, picks, registered, s, options };
    }
    const on = (): AccountPush => ({ status: 'on', detail: '', service: 'push.another.im' });
    const failed = (detail: string): AccountPush => ({ status: 'error', detail, service: 'push.another.im' });

    it('asks while several are installed and none settled on: dedicated ones first, the suggested one leading, the chat app last and named so', async () => {
        const v = await android({ list: [MONOCLES, SUNUP, NTFY], current: '', choose: true, suggested: NTFY.id }, { [ANN]: failed('choose a UnifiedPush distributor'), [WORK]: failed('choose a UnifiedPush distributor') });
        expect(v.s().querySelector('.delivery-status')!.classList.contains('delivery--warn')).toBe(true);
        expect(v.text('.choose-distributor')).toBe('Choose the app that brings push.');
        expect(v.options().map((o) => o.dataset.value)).toEqual([NTFY.id, SUNUP.id, MONOCLES.id]);
        expect(v.options().map((o) => o.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['ntfy Recommended', 'Sunup', 'monocles chat Chat app']);
        expect(v.options()[2]!.classList.contains('embedded')).toBe(true);
        // A dedicated one is there: no "Install a push app".
        expect(v.s().querySelector('a.get-distributor')).toBeNull();
        v.options()[1]!.click();
        await vi.waitFor(() => expect(v.picks).toEqual([SUNUP.id]));
        // Every account registers with the pick.
        await vi.waitFor(() => expect(v.registered.sort()).toEqual([ANN, WORK].sort()));
    });

    it('only a chat app installed: offered, never picked, and where to get a push app', async () => {
        const v = await android({ list: [MONOCLES], current: '', choose: true, suggested: '' });
        expect(v.options().map((o) => o.dataset.value)).toEqual([MONOCLES.id]);
        expect(v.s().querySelector('a.get-distributor')!.textContent!.trim()).toBe('Install a push app');
        expect(v.picks).toEqual([]);
    });

    it('push on with several installed: Push app names the one in use, Change opens the list, the one in use not pickable', async () => {
        const v = await android({ list: [MONOCLES, NTFY, SUNUP], current: NTFY.id, choose: false, suggested: '' }, { [ANN]: on(), [WORK]: on() });
        const row = v.s().querySelector<HTMLButtonElement>('.push-app')!;
        expect(row.textContent!.replace(/\s+/g, ' ').trim()).toBe('Push app ntfy Change');
        expect(v.options()).toHaveLength(0);
        row.click();
        await v.el.updateComplete;
        const current = v.options().find((o) => o.dataset.value === NTFY.id)!;
        expect(current.disabled).toBe(true);
        expect(current.textContent).toMatch(/In use/);
        v.options().find((o) => o.dataset.value === SUNUP.id)!.click();
        await vi.waitFor(() => expect(v.picks).toEqual([SUNUP.id]));
        // Closed again once picked.
        await vi.waitFor(() => expect(v.options()).toHaveLength(0));
    });

    it('a single push app: no Push app row, nothing to change', async () => {
        const v = await android({ list: [NTFY], current: NTFY.id, choose: false, suggested: '' }, { [ANN]: on(), [WORK]: on() });
        expect(v.s().querySelector('.push-app')).toBeNull();
    });

    it('the push app gave no endpoint: the error names it and offers Choose another push app, which lists the others', async () => {
        const v = await android(
            { list: [MONOCLES, NTFY], current: MONOCLES.id, choose: false, suggested: '' },
            { [ANN]: failed('the UnifiedPush distributor gave no endpoint'), [WORK]: failed('the UnifiedPush distributor gave no endpoint') },
            'monocles chat',
        );
        expect(v.text('.push-error')).toMatch(/^The monocles chat app does not answer\./);
        const another = v.s().querySelector<HTMLButtonElement>('.choose-another')!;
        expect(another.textContent!.trim()).toBe('Choose another push app');
        expect(another.getAttribute('aria-expanded')).toBe('false');
        another.click();
        await v.el.updateComplete;
        expect(v.s().querySelector('.choose-another')!.getAttribute('aria-expanded')).toBe('true');
        expect(v.options().map((o) => o.dataset.value)).toEqual([NTFY.id, MONOCLES.id]);
        v.options()[0]!.click();
        await vi.waitFor(() => expect(v.picks).toEqual([NTFY.id]));
    });

    it('the only push app failing: Choose another push app is where to get one; a bad server key offers none', async () => {
        const one = await android({ list: [NTFY], current: NTFY.id, choose: false, suggested: '' }, { [ANN]: failed('ACTION_REQUIRED'), [WORK]: failed('ACTION_REQUIRED') }, 'ntfy');
        const link = one.s().querySelector<HTMLAnchorElement>('a.get-distributor')!;
        expect(link.textContent!.trim()).toBe('Choose another push app');
        expect(one.s().querySelector('.choose-another')).toBeNull();
        document.body.replaceChildren();
        const key = await android({ list: [MONOCLES, NTFY], current: NTFY.id, choose: false, suggested: '' }, { [ANN]: failed("the server's VAPID key is not valid"), [WORK]: failed("the server's VAPID key is not valid") });
        expect(key.s().querySelector('.choose-another')).toBeNull();
        expect(key.s().querySelector('a.get-distributor')).toBeNull();
    });
});
