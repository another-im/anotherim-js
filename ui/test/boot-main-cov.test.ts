// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The second half of the boot (boot.ts `main`) on each of its hosts: the
 * desktop shell (a Tauri window, here over the mock backend), a browser tab
 * with the service worker, the mock's stand-ins for the shells' key store,
 * windows and tray, and the wasm worker that fails to start.
 */

const { invoke } = vi.hoisted(() => ({
    invoke: vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
        if (cmd === 'unifiedpush_status') return { available: false };
        if (cmd === 'tray_status') return { show_icon: true, stay_connected: false };
        return undefined;
    }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined, emit: async () => undefined }));
vi.mock('@tauri-apps/api/window', () => {
    const win = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : async () => () => undefined) });
    return { getCurrentWindow: () => win };
});

import { Backend } from '../src/protocol/backend.js';
import type { Store } from '../src/state/store.js';
import { TackyApi } from '../src/protocol/api.js';
import { tracing, traceSink, traceTopics } from '../src/trace.js';
import { restoreConsole } from '../src/console-sink.js';
import { chatUri, main, takeNoticeChat } from '../src/boot.js';
import { useTrayShell } from '../src/state/tray.js';
import { useWindowShell } from '../src/state/window-frame.js';
import { usePageWindows } from '../src/state/windows.js';
import { useShellDrops } from '../src/state/file-drop.js';
import { WAIT } from './timing.js';

/** What the Tauri window's page has: the shell's IPC, here the mock above. */
const tauriInternals = {
    invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
    transformCallback: () => 1,
    unregisterCallback: () => undefined,
};

const g = globalThis as unknown as {
    __TAURI_INTERNALS__?: unknown;
    anotherim?: { store: Store; backend: Backend; log(l: string, o?: string): void; level(o?: string): Promise<string>; trace(s: string): string };
    __openedWindows?: unknown;
};
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let was = '';

beforeEach(() => {
    was = location.href;
    invoke.mockClear();
});
afterEach(async () => {
    await g.anotherim?.backend.stop().catch(() => undefined);
    await wait(10);
    // What a boot left installed for its host, which the next boot must not inherit.
    useTrayShell(null);
    useWindowShell(null);
    usePageWindows(null);
    useShellDrops(null);
    delete g.anotherim;
    delete g.__TAURI_INTERNALS__;
    traceSink(null);
    traceTopics('');
    restoreConsole();
    history.replaceState(null, '', was);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
});

/** A secure context whose navigator has this service worker container. */
function serviceWorkerIs(sw: object): void {
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
}

async function boot(query: string) {
    history.replaceState(null, '', `/?${query}`);
    await main();
    return g.anotherim!;
}

describe('boot in the desktop shell', () => {
    it('takes the shell’s tray, window frame and push, notices through the shell, and the trace asked for', async () => {
        g.__TAURI_INTERNALS__ = tauriInternals;
        const app = await boot('backend=mock&quiet&trace=upload');
        await vi.waitFor(() => expect(invoke.mock.calls.map((c) => c[0])).toContain('tray_status'), WAIT);
        await wait(10);
        expect(document.body.querySelector('aim-app-shell')).toBeTruthy();
        expect(app.store.feature('notifications', () => 'none')).not.toBe('none');
        expect(app.store.feature('push', () => 'none')).not.toBe('none');
        // The main window plays the call tones (state/call-sounds.ts), the ringtone included.
        expect(app.store.hasFeature('call-sounds')).toBe(true);
        expect(tracing('upload')).toBe(true);
        expect(tracing('attach')).toBe(false);
    });
});

describe('boot in a browser tab', () => {
    it('registers the service worker and opens the chat a notice it posts names', async () => {
        const listeners: ((e: MessageEvent) => void)[] = [];
        const register = vi.fn(async () => ({}));
        serviceWorkerIs({ addEventListener: (_t: string, fn: (e: MessageEvent) => void) => listeners.push(fn), register });
        const app = await boot('backend=mock&quiet&sw&log=debug');
        expect(register).toHaveBeenCalledWith('./sw.js', { scope: './' });
        // The backend was asked for debug, so the page traces everything too.
        expect(tracing('anything')).toBe(true);

        const chat = Object.keys(app.store.state.chats ?? {})[0];
        const acc = app.store.state.activeAccount;
        for (const fn of listeners) fn(new MessageEvent('message', { data: { type: 'something-else' } }));
        for (const fn of listeners) fn(new MessageEvent('message', { data: null }));
        expect(app.store.state.openChat).toBeFalsy();
        const jid = chat ?? 'pavel@another.im';
        for (const fn of listeners) fn(new MessageEvent('message', { data: { type: 'anotherim:open-chat', acc, jid } }));
        await vi.waitFor(() => expect(app.store.state.openChat).toBe(jid), WAIT);
    });

    it('says when the service worker does not register, and starts all the same', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        serviceWorkerIs({ addEventListener: () => undefined, register: async () => Promise.reject(new Error('blocked')) });
        await boot('backend=mock&quiet&sw');
        await wait();
        expect(warn).toHaveBeenCalledWith('anotherim: the service worker did not register', expect.any(Error));
    });

    it('opens the chat a notice named in the address, when there was no window to raise', async () => {
        const app = await boot('backend=mock&quiet&acc=ann@another.im&chat=pavel@another.im');
        await vi.waitFor(() => expect(app.store.state.openChat).toBe('pavel@another.im'), WAIT);
        expect(location.search).not.toContain('another.im');
    });

    // The second reader's (BETA1-READ2 S1): any page can link here with such an address.
    for (const acc of ['', 'ann@another.im'])
        it(`asks about a chat the address names that is none of ours (acc ${acc || 'left out'})`, async () => {
            const calls: string[] = [];
            for (const how of ['notify', 'request'] as const) {
                const real = Backend.prototype[how] as (...a: unknown[]) => unknown;
                vi.spyOn(Backend.prototype, how).mockImplementation(function (this: Backend, ...a: unknown[]) {
                    if (JSON.stringify(a[2] ?? {}).includes('evil.example')) calls.push(`${String(a[0])}.${String(a[1])}`);
                    return real.apply(this, a);
                } as never);
            }
            history.replaceState(null, '', `/?backend=mock&quiet#${acc ? `acc=${encodeURIComponent(acc)}&` : ''}chat=mallory%40evil.example`);
            await main();
            const { store } = g.anotherim!;
            await vi.waitFor(() => expect(store.ui.state.dialog?.title).toBe('Open a chat with mallory@evil.example?'), WAIT);
            expect(store.state.openChat).not.toBe('mallory@evil.example');
            expect(calls).toEqual([]);
        });

    it('names the chat as a link does', () => {
        expect(chatUri('bob@x.example')).toBe('xmpp:bob@x.example');
        expect(chatUri('team@muc.example?join')).toBe('xmpp:team@muc.example?join');
        expect(chatUri('d%c;?@x.example/phone')).toBe('xmpp:d%25c%3B%3F@x.example');
    });

    it('takes the chat a notice named out of the fragment, and leaves any other fragment', () => {
        const at = (href: string) => {
            const u = new URL(href, 'https://web.example/app/');
            const hist = { state: null, replaceState: vi.fn() };
            return [takeNoticeChat(u as unknown as Location, hist as unknown as History), hist.replaceState.mock.calls[0]?.[2]];
        };
        expect(at('?quiet#acc=ann%40another.im&chat=team%40muc.example%3Fjoin')).toEqual([{ acc: 'ann@another.im', chat: 'team@muc.example?join' }, '/app/?quiet=']);
        expect(at('?acc=ann@x&chat=bob@x#xmpp:a@b')).toEqual([{ acc: 'ann@x', chat: 'bob@x' }, '/app/#xmpp:a@b']);
        expect(at('#xmpp:a@b?message;chat=1')).toEqual([null, undefined]);
        expect(at('?window=2&acc=ann@x')).toEqual([null, undefined]);
    });

    it('starts all the same on a backend that cannot say its log level, tracing nothing', async () => {
        vi.spyOn(TackyApi.prototype, 'logGetLevel').mockRejectedValue(new Error('unknown command'));
        const app = await boot('backend=mock&quiet');
        expect(app.store).toBeTruthy();
        expect(tracing('upload')).toBe(false);
    });

    it('asks the log level again once the store opens when the early ask was refused (interop #40)', async () => {
        const ask = vi
            .spyOn(TackyApi.prototype, 'logGetLevel')
            .mockRejectedValueOnce(new Error('invalid command name "log"'))
            .mockResolvedValue('debug');
        const app = await boot('backend=mock&quiet');
        expect(app.store).toBeTruthy();
        await vi.waitFor(() => expect(tracing('upload')).toBe(true), WAIT);
        expect(ask).toHaveBeenCalledTimes(2);
        traceTopics('');
    });

    it('fails the boot when the wasm worker does not start', async () => {
        class DeadWorker extends EventTarget {
            constructor() {
                super();
                setTimeout(() => this.dispatchEvent(Object.assign(new Event('error'), { message: 'no wasm' })), 0);
            }
            postMessage() {}
            terminate() {}
        }
        vi.stubGlobal('Worker', DeadWorker);
        history.replaceState(null, '', '/?backend=worker');
        await expect(Promise.race([main(), wait(3000).then(() => 'hung')])).rejects.toBeTruthy();
    });
});

describe('boot with no network', () => {
    it('boots offline and says set_online 0 once the backend is up; an early shell resume does not throw', async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
        const order: string[] = [];
        const start = Backend.prototype.start;
        vi.spyOn(Backend.prototype, 'start').mockImplementation(async function (this: Backend) {
            // The Android shell's resume, before the backend is up.
            (globalThis as { __anotherResumed?: (on?: boolean) => void }).__anotherResumed?.(false);
            order.push('start');
            await start.call(this);
            order.push('started');
        });
        const notify = Backend.prototype.notify;
        vi.spyOn(Backend.prototype, 'notify').mockImplementation(function (this: Backend, m, n, a) {
            if (m === 'conn') order.push(`${n} ${JSON.stringify(a)}`);
            notify.call(this, m, n, a);
        });
        try {
            const app = await boot('backend=mock&quiet');
            expect(app.store).toBeTruthy();
            expect(document.body.querySelector('aim-app-shell')).toBeTruthy();
            expect(order.slice(order.indexOf('started') + 1)).toContain('set_online {"online":0}');
            expect(order.indexOf('start')).toBeGreaterThan(-1);
        } finally {
            delete (navigator as { onLine?: boolean }).onLine;
            delete (globalThis as { __anotherResumed?: unknown }).__anotherResumed;
            delete (globalThis as { __anotherPaused?: unknown }).__anotherPaused;
        }
    });
});

describe('boot with the mock’s stand-ins for the shells', () => {
    it('encrypts with a desktop keyring, offers New window and a tray', async () => {
        const app = await boot('backend=mock&quiet&keyring=linux&windows&tray');
        expect(g.__openedWindows).toEqual([]);
        expect(app.store.feature('desktop-key', () => 'none')).not.toBe('none');
        expect(app.store.feature('notifications', () => 'none')).not.toBe('none');
    });

    it('plays no call tones in a window beside the main one, which owns them', async () => {
        const app = await boot('backend=mock&quiet&window=2');
        expect(document.body.querySelector('aim-app-shell')).toBeTruthy();
        expect(app.store.hasFeature('call-sounds')).toBe(false);
    });

    it('opens with the Android Keystore stand-in and a desktop with no tray', async () => {
        const app = await boot('backend=mock&quiet&keyring=android&tray=none');
        expect(app.store.feature('storage', () => 'none')).not.toBe('none');
        expect(document.body.querySelector('aim-app-shell')).toBeTruthy();
    });

    it('keeps the console switches on window.anotherim', async () => {
        const app = await boot('backend=mock&quiet');
        const set = vi.spyOn(TackyApi.prototype, 'logSetLevel');
        app.log('debug', 'taco.client');
        expect(set).toHaveBeenCalledWith('debug', 'taco.client');
        await expect(app.level()).resolves.toEqual(expect.any(String));
        expect(app.trace('upload')).toEqual(expect.any(String));
        expect(tracing('upload')).toBe(true);
    });
});
