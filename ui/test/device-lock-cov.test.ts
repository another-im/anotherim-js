// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { DeviceLock } from '../src/state/device-lock.js';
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

beforeEach(() => {
    mockWindows('main');
    mockIPC(
        (cmd, args) => {
            asked.push([cmd, args]);
            if (refuse.has(cmd)) throw new Error(`${cmd}: not allowed`);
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
        expect(asked.at(-1)).toEqual(['window_open', { acc: ACC }]);
        await tauriWindows.close();
        expect(asked.at(-1)![0]).toBe('plugin:window|close');
        const focus: Array<[string, boolean]> = [];
        tauriWindows.onFocus((label, focused) => focus.push([label, focused]));
        await settle();
        await emit('page-window://focus', { label: 'acc-1', focused: true });
        await until(() => focus.length === 1, 'the focus heard');
        expect(focus).toEqual([['acc-1', true]]);
    });
});
