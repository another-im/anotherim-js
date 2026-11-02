// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { tauriTrayShell } from '../src/state/tray.js';
import { until } from './state-cov-helpers.js';

/*
 * The desktop shell's tray commands and events (src-tauri/src/tray.rs) as
 * the page sends and hears them, over Tauri's own IPC mock.
 */

const invoked: Array<[string, unknown]> = [];
const answers: Record<string, unknown> = {};

beforeEach(() => {
    mockWindows('main');
    mockIPC(
        (cmd, args) => {
            invoked.push([cmd, args]);
            return answers[cmd] ?? null;
        },
        { shouldMockEvents: true },
    );
});

afterEach(() => {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    invoked.length = 0;
    for (const k of Object.keys(answers)) delete answers[k];
});

describe('the desktop shell’s tray', () => {
    it('sends the commands by their names and reads the wire’s snake case', async () => {
        const shell = tauriTrayShell();
        answers.tray_status = { supported: true, available: true, show_icon: true, stay_connected: false };
        expect(await shell.status()).toEqual({ supported: true, available: true, showIcon: true, stayConnected: false, background: '' });
        answers.tray_set = { supported: true, available: false, show_icon: false, stay_connected: true, background: 'granted' };
        expect(await shell.set({ showIcon: false })).toEqual({ supported: true, available: false, showIcon: false, stayConnected: true, background: 'granted' });
        expect(invoked.at(-1)).toEqual(['tray_set', { showIcon: false, stayConnected: null }]);
        answers.tray_status = { supported: false, available: false, show_icon: true, stay_connected: false, background: 'possible' };
        expect((await shell.status()).background).toBe('possible');
        answers.tray_status = { supported: false, available: false, show_icon: true, stay_connected: false, background: 'odd' };
        expect((await shell.status()).background).toBe('');
        await shell.set({ stayConnected: true });
        expect(invoked.at(-1)).toEqual(['tray_set', { showIcon: null, stayConnected: true }]);
        await shell.unread(4);
        expect(invoked.at(-1)).toEqual(['tray_unread', { count: 4 }]);
        await shell.labels({ quit: 'Quit' } as never);
        expect(invoked.at(-1)).toEqual(['tray_labels', { labels: { quit: 'Quit' } }]);
        await shell.quit();
        expect(invoked.at(-1)![0]).toBe('app_quit');
    });

    it('hears the tray host come and go and the Status submenu', async () => {
        const shell = tauriTrayShell();
        const hosts: boolean[] = [];
        const shows: string[] = [];
        shell.onHost((on) => hosts.push(on));
        shell.onStatus((s) => shows.push(s));
        await new Promise((r) => setTimeout(r, 5));
        await emit('tray://host', { supported: false });
        await emit('tray://host', { supported: 1 });
        await emit('tray://status', { show: 'dnd' });
        await emit('tray://status', {});
        await until(() => shows.length === 2, 'both heard');
        expect(hosts).toEqual([false, true]);
        expect(shows).toEqual(['dnd', '']);
    });
});
