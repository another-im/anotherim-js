// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { AccountXmlConsoleEvent } from '../src/protocol/generated/api.js';
import type { ConsoleSource } from '../src/state/xml-console.js';
import { PopupHost, SIZE_KEY, TauriConsoleSource, defaultOpenEnv, keepSize, storedSize, type Port } from '../src/state/xml-console-window.js';
import { until } from './state-cov-helpers.js';

/*
 * The XML console's window where the browser or the shell gets in the way:
 * a size kept as something unreadable or not kept at all, a popup whose
 * window throws when touched, a channel already closed, and the real
 * environment the console opens from (the page's window, a BroadcastChannel,
 * Tauri's invoke and Channel over its IPC mock).
 */

const ACC = 'ann@another.im';

afterEach(() => {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    localStorage.clear();
    vi.restoreAllMocks();
});

const quietSource = (): ConsoleSource & { asked: boolean[] } => {
    const asked: boolean[] = [];
    return {
        asked,
        onXmlConsole: () => () => undefined,
        accountXmlConsole: async (_acc: string, enabled: boolean) => {
            asked.push(enabled);
            return { enabled };
        },
    };
};

describe('the console window’s size', () => {
    it('reads an unreadable kept size as none, and opens at the default', () => {
        localStorage.setItem(SIZE_KEY, '{not json');
        expect(storedSize()).toBeNull();
    });

    it('keeps nothing where the storage refuses, without a word', () => {
        const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
        const real = localStorage;
        const kept: string[] = [];
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            value: {
                getItem: (k: string) => real.getItem(k),
                setItem: (k: string) => {
                    kept.push(k);
                    throw new Error('QuotaExceededError');
                },
            },
        });
        try {
            expect(() => keepSize(800, 600)).not.toThrow();
            expect(kept).toEqual([SIZE_KEY]);
            expect(storedSize()).toBeNull();
        } finally {
            Object.defineProperty(globalThis, 'localStorage', had);
        }
    });
});

describe('a popup that gets in the way', () => {
    it('a window that throws when asked is taken as closed, and its host goes', async () => {
        const win = {
            get closed(): boolean {
                throw new Error('cross-origin');
            },
            focus() {
                throw new Error('cross-origin');
            },
        } as unknown as Window;
        const port: Port = { onmessage: null, postMessage: () => undefined, close: () => undefined };
        let gone = 0;
        const host = new PopupHost(quietSource(), ACC, win, port, () => gone++, 5);
        expect(host.closed).toBe(true);
        expect(() => host.focus()).not.toThrow();
        await until(() => gone === 1, 'the host gone');
        expect(port.onmessage).toBeNull();
    });

    it('a goodbye down a channel already closed goes unsaid, and the console is still turned off', async () => {
        const source = quietSource();
        const port: Port = {
            onmessage: null,
            postMessage: () => {
                throw new Error('BroadcastChannel is closed');
            },
            close: () => undefined,
        };
        const win = { closed: false, focus: () => undefined } as unknown as Window;
        const host = new PopupHost(source, ACC, win, port, () => undefined, 60_000);
        // The popup asks for the console: turned on, its answer lost on the closed channel.
        port.onmessage!({ data: { t: 'open' } } as MessageEvent);
        await until(() => source.asked.length === 1, 'the console on');
        expect(() => host.bye()).not.toThrow();
        expect(source.asked).toEqual([true, false]);
    });
});

describe('where the console opens from', () => {
    it('is this page: its window, its address, a BroadcastChannel per popup, ids that differ, and the shell’s invoke', async () => {
        mockWindows('main');
        const invoked: Array<[string, unknown]> = [];
        mockIPC((cmd, args) => {
            invoked.push([cmd, args]);
            return 'made';
        });
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        const env = defaultOpenEnv();
        expect(env.android).toBe(false);
        expect(env.tauri).toBe(true);
        expect(env.href).toBe(location.href);
        expect(env.win).toBe(window);
        const a = env.newId();
        expect(a).not.toBe(env.newId());
        expect(a.length).toBeGreaterThan(8);

        expect(await env.invoke('xml_console_window', { acc: ACC })).toBe('made');
        expect(invoked).toEqual([['xml_console_window', { acc: ACC }]]);

        const ch = env.channel('anotherim.xml-console.test');
        expect(ch).toBeInstanceOf(BroadcastChannel);
        ch.close();

        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        expect(env.open('https://x/', 'n', 'popup')).toBeNull();
        expect(open).toHaveBeenCalledWith('https://x/', 'n', 'popup');
        delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    });

    it('the desktop console window attaches a Tauri channel and hears the account’s frames down it', async () => {
        mockWindows('xml-console');
        const invoked: Array<[string, unknown]> = [];
        let events: { onmessage: (frame: string) => void } | null = null;
        mockIPC((cmd, args) => {
            invoked.push([cmd, args]);
            if (cmd === 'xml_console_attach') {
                events = (args as { events: { onmessage: (frame: string) => void } }).events;
                return { enabled: 1, backlog: [{ dir: 'in', xml: '<presence/>' }] };
            }
            return null;
        });
        const source = new TauriConsoleSource();
        const heard: AccountXmlConsoleEvent[] = [];
        source.onXmlConsole(ACC, (e) => heard.push(e));
        const r = await source.accountXmlConsole(ACC, true);
        expect(r).toEqual({ enabled: true, backlog: [{ dir: 'in', xml: '<presence/>' }] });
        expect(events).not.toBeNull();
        const e = { acc: ACC, dir: 'out', xml: '<iq/>' };
        events!.onmessage(JSON.stringify(['event', 'account', 'XmlConsole', e]));
        expect(heard).toEqual([e]);
        await source.accountXmlConsole(ACC, false);
        expect(invoked.at(-1)![0]).toBe('xml_console_detach');
    });
});
