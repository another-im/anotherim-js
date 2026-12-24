// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { DeviceLock, SCREEN_LOCKED } from '../src/state/device-lock.js';
import { tauriWindows } from '../src/state/windows.js';
import { seededStore } from './seeded-store.js';
import { until } from './state-cov-helpers.js';

/*
 * The desktop app's halves over Tauri's IPC mock: the device's lock heard
 * as the shell's `device-locked` event, the messages' tier closed taking
 * the XML console windows with it before the page reloads (also when the
 * shell cannot close them), and the page windows' commands and focus event.
 */

const ACC = 'ann@another.im';
const asked: Array<[string, unknown]> = [];
let refuse = new Set<string>();
/** The shell's `device_screen_locked`. */
let shellLocked = false;

beforeEach(() => {
    mockWindows('main');
    mockIPC(
        (cmd, args) => {
            asked.push([cmd, args]);
            if (refuse.has(cmd)) throw new Error(`${cmd}: not allowed`);
            if (cmd === 'device_screen_locked') return shellLocked;
            return null;
        },
        { shouldMockEvents: true },
    );
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

afterEach(() => {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    asked.length = 0;
    refuse = new Set();
    shellLocked = false;
    sessionStorage.clear();
    vi.restoreAllMocks();
});

const settle = () => new Promise((r) => setTimeout(r, 5));

describe('the device’s lock in the desktop app', () => {
    it('counts each lock the shell reports, for the gate to ask again', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const lock = new DeviceLock(store, () => undefined);
        await settle();
        await emit('device-locked', null);
        await until(() => lock.locks === 1, 'the lock counted');
        await emit('device-locked', null);
        await until(() => lock.locks === 2, 'counted again');
    });

    it('holds the gate’s prompt from the screen’s lock to its unlock, and counts the unlock (the user, 2026-10-27, "Mac: after screen lock")', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const lock = new DeviceLock(store, () => undefined);
        await settle();
        expect(lock.screenLocked).toBe(false);
        await emit('device-locked', null);
        await until(() => lock.locks === 1, 'the lock counted');
        expect([lock.screenLocked, sessionStorage.getItem(SCREEN_LOCKED)]).toEqual([true, '1']);
        await emit('device-unlocked', null);
        await until(() => lock.unlocks === 1, 'the unlock counted');
        expect(lock.screenLocked).toBe(false);
        // An unlock with nothing locked is nothing.
        await emit('device-unlocked', null);
        await settle();
        expect(lock.unlocks).toBe(1);
    });

    it('the Mac’s screen lock only holds the prompt: no lock counted, nothing flushed, the unlock counted (the user, 2026-10-27, "macos build locking too by timeout")', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const lock = new DeviceLock(store, () => undefined);
        await settle();
        await emit('device-screen-off', null);
        await until(() => lock.screenLocked, 'the prompt held');
        expect([lock.locks, sessionStorage.getItem(SCREEN_LOCKED)]).toEqual([0, '1']);
        await emit('device-unlocked', null);
        await until(() => lock.unlocks === 1, 'the unlock counted');
        expect([lock.screenLocked, lock.locks]).toEqual([false, 0]);
        // The sleep after it is a lock: counted, held.
        await emit('device-locked', null);
        await until(() => lock.locks === 1, 'the sleep counted');
        expect(lock.screenLocked).toBe(true);
    });

    it('a page reloaded under the lock asks the shell, at the load and at a focus, in case the unlock went out while it reloaded', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        // Reloaded under the lock screen: the flag kept, the shell still locked.
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        shellLocked = true;
        const lock = new DeviceLock(store, () => undefined);
        await until(() => asked.some(([c]) => c === 'device_screen_locked'), 'the shell asked');
        await settle();
        expect([lock.screenLocked, lock.unlocks]).toEqual([true, 0]);
        // A focus while still locked keeps it.
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(lock.screenLocked).toBe(true);
        // The unlock's event was missed; the next focus finds the screen unlocked.
        shellLocked = false;
        window.dispatchEvent(new Event('focus'));
        // (Every page's lock hears the focus; here earlier tests' too.)
        await until(() => !lock.screenLocked, 'the unlock found');
    });

    it('a page loaded while the shell says the screen is locked holds the prompt though it never heard the lock (a reload under Win+L)', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        shellLocked = true;
        const lock = new DeviceLock(store, () => undefined);
        await until(() => lock.screenLocked, 'held from the shell’s word');
        // A focus with the shell still locked keeps it; the unlock lets it go.
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(lock.screenLocked).toBe(true);
        shellLocked = false;
        await emit('device-unlocked', null);
        await until(() => lock.unlocks === 1, 'the unlock counted');
    });

    it('a shell that cannot say keeps the flag at the load, and lets it go at a focus', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        refuse.add('device_screen_locked');
        const lock = new DeviceLock(store, () => undefined);
        await settle();
        await settle();
        expect(lock.screenLocked).toBe(true);
        window.dispatchEvent(new Event('focus'));
        await until(() => !lock.screenLocked, 'let go at the focus');
    });

    it('the messages’ tier closed: the console windows go first, then the page reloads', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        let reloads = 0;
        new DeviceLock(store, () => reloads++);
        transport.event('storage', 'Locked', { reason: 'main' });
        await until(() => reloads === 1, 'the reload');
        expect(asked.map(([c]) => c)).toContain('xml_console_close_all');

        // A shell that cannot close them: the page reloads all the same.
        refuse.add('xml_console_close_all');
        transport.event('storage', '<Locked>', { reason: 'main' });
        await until(() => reloads === 2, 'the reload again');
        // The call tier closing is not the messages'.
        transport.event('storage', 'Locked', { reason: 'call' });
        await settle();
        expect(reloads).toBe(2);
    });
});

describe('the desktop shell’s page windows', () => {
    it('opens an account’s window, closes its own, and hears which window has the focus', async () => {
        await tauriWindows.open(ACC);
        expect(asked.at(-1)).toEqual(['window_open', { acc: ACC, view: '' }]);
        await tauriWindows.close();
        // The window's own close, whatever is open over the page (Alt+F4's asks the page first).
        expect(asked.at(-1)).toEqual(['window_close', { word: 'window' }]);
        const focus: Array<[string, boolean]> = [];
        tauriWindows.onFocus((label, focused) => focus.push([label, focused]));
        await settle();
        await emit('page-window://focus', { label: 'acc-1', focused: true });
        await until(() => focus.length === 1, 'the focus heard');
        expect(focus).toEqual([['acc-1', true]]);
    });
});
