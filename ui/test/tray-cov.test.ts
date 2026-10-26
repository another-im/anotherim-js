import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { Tray, mockTrayShell, tauriTrayShell, trayOf, useTrayShell, type TrayShell } from '../src/state/tray.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { chatRow } from './seeded-store.js';
import { autoAnswer, until } from './state-cov-helpers.js';

/*
 * The tray where things go wrong (a storage that refuses, a chat list that
 * fails, an account removed), the mock build's tray, and the desktop
 * shell's commands and events as the page sends and hears them.
 */

const tauri = vi.hoisted(() => ({
    invoked: [] as Array<[string, unknown]>,
    answers: {} as Record<string, unknown>,
    listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (cmd: string, args?: unknown) => {
        tauri.invoked.push([cmd, args]);
        return tauri.answers[cmd] ?? null;
    },
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
        tauri.listeners.set(name, fn);
        return () => tauri.listeners.delete(name);
    },
}));

const A = 'ann@another.im';
const B = 'ann@example.net';

function quietShell(over: Partial<TrayShell> = {}): TrayShell & { counts: number[] } {
    const counts: number[] = [];
    return {
        counts,
        status: async () => ({ supported: true, available: true, showIcon: true, stayConnected: false }),
        set: async () => ({ supported: true, available: true, showIcon: true, stayConnected: false }),
        unread: async (n) => void counts.push(n),
        labels: async () => undefined,
        quit: async () => undefined,
        onHost: () => undefined,
        onStatus: () => undefined,
        ...over,
    };
}

/** A store opened on `accounts`, each `chatlist get` left for the test. */
async function opened(accounts: string[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', accounts);
    await flush();
    return { transport, store, begun };
}

/** The rest of the start: the roster and the calls answered, begin done. */
async function finish(transport: FakeTransport, begun: Promise<void>) {
    if (transport.calls('roster', 'get').length) transport.answer('roster', 'get', []);
    await flush();
    await until(() => transport.calls('calls', 'list').length > 0, 'calls list');
    transport.answer('calls', 'list', []);
    await begun;
    // Settings read again later (a reload of the accounts) answer as unset.
    autoAnswer(transport, { 'setting.get': '' });
}

function answerList(transport: FakeTransport, acc: string, rows: ChatEntry[] | Error) {
    for (const [args, token] of transport.calls('chatlist', 'get')) {
        if ((args as { acc?: string }).acc !== acc || token === undefined) continue;
        if (rows instanceof Error) transport.deliver(['error', token, rows.message]);
        else transport.deliver(['result', token, rows as never]);
    }
}

afterEach(() => {
    useTrayShell(null);
    tauri.invoked.length = 0;
    tauri.listeners.clear();
    for (const k of Object.keys(tauri.answers)) delete tauri.answers[k];
    vi.restoreAllMocks();
});

describe('the tray’s count when things change under it', () => {
    it('counts a chat of an account not yet read, leaves out an account whose list failed, and drops a removed account', async () => {
        const { transport, store, begun } = await opened([A, B]);
        const shell = quietShell();
        const tray = new Tray(store, shell, null);
        await flush();
        answerList(transport, A, [chatRow({ jid: 'pavel@another.im', unread: 2 })]);
        answerList(transport, B, new Error('account is not enabled'));
        await finish(transport, begun);
        await until(() => tray.total === 2, 'A counted');
        // A row of B arrives though its list failed: counted from then on.
        transport.event('chatlist', 'Item', { acc: B, item: chatRow({ jid: 'reed@example.net', unread: 3 }) as never });
        await until(() => shell.counts.at(-1) === 5, 'B counted');

        // B is removed: its count goes with it.
        transport.event('account', 'Removed', { acc: B });
        await until(() => transport.calls('account', 'list').length > 1, 'the list again');
        transport.answer('account', 'list', [A]);
        await until(() => shell.counts.at(-1) === 2, 'B dropped');
        expect(tray.total).toBe(2);
    });

    it('a list answered after its account was removed is not counted', async () => {
        const { transport, store, begun } = await opened([A, B]);
        answerList(transport, A, []);
        answerList(transport, B, []);
        await finish(transport, begun);
        transport.sent = [];
        // The tray made once the app is open: its own reads of A and B go out.
        const shell = quietShell();
        const tray = new Tray(store, shell, null);
        await until(() => transport.calls('chatlist', 'get').length === 2, 'the tray’s reads');
        transport.event('account', 'Removed', { acc: B });
        await until(() => transport.calls('account', 'list').length > 0, 'the list again');
        transport.answer('account', 'list', [A]);
        await until(() => store.state.accounts.length === 1, 'B gone');
        answerList(transport, B, [chatRow({ jid: 'reed@example.net', unread: 4 })]);
        answerList(transport, A, [chatRow({ jid: 'pavel@another.im', unread: 1 })]);
        await until(() => tray.total === 1, 'A counted');
        expect(shell.counts).toEqual([1]);
    });
});

describe('the tray’s Offline, with a storage that will not keep it', () => {
    it('takes the accounts offline though the storage refuses, and reads a broken entry as none', async () => {
        const { transport, store, begun } = await opened([A]);
        answerList(transport, A, []);
        await finish(transport, begun);
        const storage = {
            getItem: () => '{not json',
            setItem: () => {
                throw new Error('QuotaExceededError');
            },
            removeItem: () => {
                throw new Error('QuotaExceededError');
            },
        };
        const tray = new Tray(store, quietShell(), storage);
        accountsState(store);
        transport.event('account', 'Enabled', { acc: A });
        await flush();
        await tray.setStatus('offline');
        await until(() => transport.calls('account', 'disable').length > 0, 'account disable');
        expect(transport.calls('account', 'disable')[0]![0]).toEqual({ acc: A });
        // Nothing remembered, so Online connects nothing back.
        void tray.setStatus('available');
        await flush();
        expect(transport.calls('account', 'enable')).toHaveLength(0);
    });

    it('a page whose localStorage throws has a tray that keeps nothing', async () => {
        const { store } = await opened([]);
        const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        let asked = 0;
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            get() {
                asked++;
                throw new Error('SecurityError');
            },
        });
        try {
            useTrayShell(() => quietShell());
            const tray = trayOf(store)!;
            expect(tray).toBeInstanceOf(Tray);
            await expect(tray.setStatus('offline')).resolves.toBeUndefined();
            expect(asked).toBe(1);
        } finally {
            if (had) Object.defineProperty(globalThis, 'localStorage', had);
            else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });
});

describe('the mock build’s tray', () => {
    it('keeps the two settings as the shell does; the icon only where the system has a tray', async () => {
        const shell = mockTrayShell(true);
        expect(await shell.status()).toEqual({ supported: true, available: true, showIcon: true, stayConnected: false });
        expect(await shell.set({ stayConnected: true })).toEqual({ supported: true, available: true, showIcon: true, stayConnected: true });
        expect(await shell.set({ showIcon: false, stayConnected: undefined })).toEqual({ supported: true, available: false, showIcon: false, stayConnected: true });
        await expect(shell.unread(3)).resolves.toBeUndefined();
        await expect(shell.labels({} as never)).resolves.toBeUndefined();
        await expect(shell.quit()).resolves.toBeUndefined();
        expect(shell.onHost(() => undefined)).toBeUndefined();
        expect(shell.onStatus(() => undefined)).toBeUndefined();

        const none = mockTrayShell(false);
        expect((await none.status()).available).toBe(false);
    });

    it('drives a tray over the page: Show icon off turns Stay connected off in effect', async () => {
        const { store } = await opened([]);
        const tray = new Tray(store, mockTrayShell(true), null);
        await tray.refresh();
        await tray.setStayConnected(true);
        expect(tray.staysConnected).toBe(true);
        await tray.setShowIcon(false);
        expect([tray.available, tray.stayConnected, tray.staysConnected]).toEqual([false, true, false]);
    });
});

describe('the desktop shell’s tray', () => {
    it('sends the commands by their names and reads the wire’s snake case', async () => {
        const shell = tauriTrayShell();
        tauri.answers.tray_status = { supported: true, available: true, show_icon: true, stay_connected: false };
        expect(await shell.status()).toEqual({ supported: true, available: true, showIcon: true, stayConnected: false });
        tauri.answers.tray_set = { supported: true, available: false, show_icon: false, stay_connected: true };
        expect(await shell.set({ showIcon: false })).toEqual({ supported: true, available: false, showIcon: false, stayConnected: true });
        expect(tauri.invoked.at(-1)).toEqual(['tray_set', { showIcon: false, stayConnected: null }]);
        await shell.set({ stayConnected: true });
        expect(tauri.invoked.at(-1)).toEqual(['tray_set', { showIcon: null, stayConnected: true }]);
        await shell.unread(4);
        expect(tauri.invoked.at(-1)).toEqual(['tray_unread', { count: 4 }]);
        await shell.labels({ quit: 'Quit' } as never);
        expect(tauri.invoked.at(-1)).toEqual(['tray_labels', { labels: { quit: 'Quit' } }]);
        await shell.quit();
        expect(tauri.invoked.at(-1)).toEqual(['app_quit', undefined]);
    });

    it('hears the tray host come and go and the Status submenu', async () => {
        // The shell's event module, as the page loads it (the mock above).
        await import('@tauri-apps/api/event');
        const shell = tauriTrayShell();
        const hosts: boolean[] = [];
        const shows: string[] = [];
        shell.onHost((on) => hosts.push(on));
        shell.onStatus((s) => shows.push(s));
        await until(() => tauri.listeners.has('tray://host') && tauri.listeners.has('tray://status'), 'both listened');
        tauri.listeners.get('tray://host')!({ payload: { supported: false } });
        tauri.listeners.get('tray://host')!({ payload: { supported: 1 } });
        tauri.listeners.get('tray://status')!({ payload: { show: 'dnd' } });
        tauri.listeners.get('tray://status')!({ payload: {} });
        expect(hosts).toEqual([false, true]);
        expect(shows).toEqual(['dnd', '']);
    });
});
