import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { Tray, mockTrayShell, trayOf, useTrayShell, type TrayShell, type TrayState } from '../src/state/tray.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { chatRow } from './seeded-store.js';
import { autoAnswer, until } from './state-cov-helpers.js';

/*
 * The tray where things go wrong (a storage that refuses, a chat list that
 * fails, an account removed) and the mock build's tray; the desktop
 * shell's is tray-shell-cov.test.ts.
 */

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
    transport.answerSettings();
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
    it('takes the accounts offline though the storage refuses (nothing is kept: Disconnect is for this run), and reads a broken entry as none', async () => {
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
        await until(() => transport.calls('account', 'disconnect').length > 0, 'account disconnect');
        expect(transport.calls('account', 'disconnect')[0]![0]).toEqual({ acc: A });
        // Online connects back the account Disconnect took, whatever the storage.
        transport.event('account', 'Disconnected', { acc: A });
        await flush();
        void tray.setStatus('available');
        await flush();
        expect(transport.calls('account', 'connect').map(([a]) => a)).toEqual([{ acc: A }]);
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

    it('with no tray, keeps the app among the desktop’s background apps once allowed (linux-8)', async () => {
        const { store } = await opened([]);
        let st: TrayState = { supported: false, available: false, showIcon: true, stayConnected: true, background: 'possible' };
        const shell = { ...mockTrayShell(false), status: async () => st, set: async () => st };
        const tray = new Tray(store, shell, null);
        await tray.refresh();
        // Offered, kept in the background, but not acting until the desktop allows it.
        expect([tray.available, tray.keptIn, tray.staysConnected]).toEqual([true, 'background', false]);
        st = { ...st, background: 'granted' };
        await tray.refresh();
        expect([tray.available, tray.keptIn, tray.staysConnected]).toEqual([true, 'background', true]);
        st = { ...st, background: '' };
        await tray.refresh();
        expect([tray.available, tray.keptIn, tray.staysConnected]).toEqual([false, '', false]);
        // An icon shown is where it is kept.
        st = { ...st, supported: true, available: true };
        await tray.refresh();
        expect([tray.available, tray.keptIn, tray.staysConnected]).toEqual([true, 'tray', true]);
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
