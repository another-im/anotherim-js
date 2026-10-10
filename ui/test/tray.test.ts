// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { chatUnread, trayLabels, trayOf, useTrayShell, type TrayLabels, type TrayShell } from '../src/state/tray.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { menuItems } from '../src/views/menus.js';
import { FakeTransport, fakeBackend, flush } from './fake-transport.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

const A = 'ann@another.im';
const B = 'ann@example.net';

/** The shell's side, kept: every command the page sent, and its two events to fire. */
function fakeShell(opts: { available?: boolean; closeToTray?: boolean; refuse?: boolean } = {}) {
    const st = {
        available: opts.available ?? true,
        closeToTray: opts.closeToTray ?? false,
        unread: [] as number[],
        labels: [] as TrayLabels[],
        set: [] as boolean[],
        quits: 0,
        host: (_: boolean) => {},
        status: (_: string) => {},
    };
    const shell: TrayShell = {
        status: async () => {
            if (opts.refuse) throw new Error('no such command');
            return { available: st.available, closeToTray: st.closeToTray };
        },
        setCloseToTray: async (on) => {
            st.set.push(on);
            st.closeToTray = on;
            return { available: st.available, closeToTray: on };
        },
        unread: async (n) => void st.unread.push(n),
        labels: async (l) => void st.labels.push(l),
        quit: async () => void st.quits++,
        onHost: (fn) => (st.host = fn),
        onStatus: (fn) => (st.status = fn),
    };
    return { st, shell };
}

function chat(jid: string, unread: number, over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid,
        name: jid,
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

/** Answer every pending `module.method` request whose args name `acc`. */
function answerAcc(transport: FakeTransport, module: string, method: string, acc: string, value: JsonValue) {
    for (const [args, token] of transport.calls(module, method)) {
        if ((args as { acc?: string }).acc === acc && token !== undefined) transport.deliver(['result', token, value]);
    }
}

/** A store over the fake backend, opened with two accounts, the tray made before it begins (as boot.ts does). */
async function booted(shellOpts: Parameters<typeof fakeShell>[0] = {}) {
    const { st, shell } = fakeShell(shellOpts);
    useTrayShell(() => shell);
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const tray = trayOf(store)!;
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [A, B]);
    await flush();
    transport.answer('roster', 'get', []);
    return { st, transport, store, tray, begun };
}

afterEach(() => useTrayShell(null));

describe('the tray, the page side', () => {
    it('is not there without a shell: a browser and Android have no tray and no Ctrl+Q', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        expect(trayOf(store)).toBeNull();
        const e = new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', ctrlKey: true });
        expect(dispatchShortcut(e, store)).toBe(false);
    });

    it('tells the shell the menu words in the page language at once', async () => {
        const { st } = await booted();
        expect(st.labels).toEqual([trayLabels()]);
        expect(st.labels[0]).toMatchObject({ show: 'Show window', hide: 'Hide window', dnd: 'Do not disturb', quit: 'Quit' });
    });

    it('reports the unread total across every account, as it changes and only then', async () => {
        const { st, transport, begun, tray } = await booted();
        answerAcc(transport, 'chatlist', 'get', A, [chat('pavel@another.im', 2), chat('kalev@another.im', 0)] as never);
        answerAcc(transport, 'chatlist', 'get', B, [chat('reed@example.net', 3)] as never);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        expect(tray.total).toBe(5);
        expect(st.unread.at(-1)).toBe(5);

        // A chat of the account not on screen moves: still counted.
        transport.event('chatlist', 'Item', { acc: B, item: chat('reed@example.net', 7) as never });
        await Promise.resolve();
        expect(st.unread.at(-1)).toBe(9);
        // A row that changes nothing in the total sends nothing.
        const sent = st.unread.length;
        transport.event('chatlist', 'Item', { acc: A, item: chat('kalev@another.im', 0, { last_activity: 9 }) as never });
        await Promise.resolve();
        expect(st.unread).toHaveLength(sent);
        // Read: down to the other account's.
        transport.event('chatlist', 'Item', { acc: A, item: chat('pavel@another.im', 0) as never });
        await Promise.resolve();
        expect(st.unread.at(-1)).toBe(7);
        // A muted chat counts its mentions only.
        transport.event('chatlist', 'Item', { acc: B, item: chat('reed@example.net', 7, { muted: 1 as never, unread_mentions: 1 }) as never });
        await Promise.resolve();
        expect(st.unread.at(-1)).toBe(1);
        // A row removed, then a whole account re-read on `Changed`.
        transport.event('chatlist', 'Remove', { acc: B, jid: 'reed@example.net' });
        await Promise.resolve();
        expect(st.unread.at(-1)).toBe(0);
        transport.event('chatlist', 'Changed', { acc: A });
        await flush();
        answerAcc(transport, 'chatlist', 'get', A, [chat('pavel@another.im', 12)] as never);
        await flush();
        expect(st.unread.at(-1)).toBe(12);
    });

    it('counts a muted chat by its mentions, and its unread once the mute has run out', () => {
        expect(chatUnread({ unread: 4, unread_mentions: 1, muted: 0 as never })).toBe(4);
        expect(chatUnread({ unread: 4, unread_mentions: 1, muted: 1 as never })).toBe(1);
        expect(chatUnread({ unread: 4, unread_mentions: 1, muted: 1 as never, muted_until: '2000-01-01T00:00:00Z' })).toBe(4);
        expect(chatUnread({ unread: -3, unread_mentions: 0 })).toBe(0);
    });

    it('sets every account to the status the tray picked, keeping each status text', async () => {
        const { st, transport, begun } = await booted();
        answerAcc(transport, 'chatlist', 'get', A, []);
        answerAcc(transport, 'chatlist', 'get', B, []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        transport.sent = [];
        st.status('away');
        await flush();
        // Each account's own presence is read first, so its status text stands.
        answerAcc(transport, 'presence', 'own', A, { show: 'available', status: 'at work', priority: 0 });
        answerAcc(transport, 'presence', 'own', B, { show: 'available', status: '', priority: 0 });
        await flush();
        const sets = transport.calls('presence', 'set').map(([args]) => args);
        expect(sets).toEqual(
            expect.arrayContaining([
                { acc: A, show: 'away', status: '' },
                { acc: B, show: 'away', status: '' },
            ]),
        );
        // A status the tray does not offer is ignored.
        transport.sent = [];
        st.status('chat');
        await flush();
        expect(transport.calls('presence', 'set')).toHaveLength(0);
    });

    it('takes every enabled account offline, and connects back only those on the next status', async () => {
        const { st, transport, begun, store } = await booted();
        answerAcc(transport, 'chatlist', 'get', A, []);
        answerAcc(transport, 'chatlist', 'get', B, []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        localStorage.clear();
        accountsState(store);
        // A is enabled, B was switched off by hand. The accounts state
        // exists since boot, so its enabled set comes from the events.
        transport.event('account', 'Enabled', { acc: A });
        transport.event('account', 'Disabled', { acc: B });
        await flush();
        transport.sent = [];
        st.status('offline');
        await flush();
        expect(transport.calls('account', 'disable').map(([a]) => a)).toEqual([{ acc: A }]);
        expect(transport.calls('presence', 'set')).toHaveLength(0);
        transport.event('account', 'Disabled', { acc: A });

        transport.sent = [];
        st.status('dnd');
        await flush();
        expect(transport.calls('account', 'enable').map(([a]) => a)).toEqual([{ acc: A }]);
        // Twice is not twice: what was taken offline is forgotten once given back.
        transport.event('account', 'Enabled', { acc: A });
        transport.sent = [];
        st.status('available');
        await flush();
        expect(transport.calls('account', 'enable')).toHaveLength(0);
    });

    it('quits on Ctrl+Q through the shell', async () => {
        const { st, store } = await booted();
        const e = new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', ctrlKey: true });
        expect(dispatchShortcut(e, store)).toBe(true);
        await flush();
        expect(st.quits).toBe(1);
    });

    it('follows the shell on whether a tray shows the icon', async () => {
        const { st, tray } = await booted({ available: false });
        await flush();
        expect(tray.known).toBe(true);
        expect(tray.available).toBe(false);
        let told = 0;
        tray.subscribe(() => told++);
        st.host(true);
        expect(tray.available).toBe(true);
        st.host(false);
        expect(tray.available).toBe(false);
        expect(told).toBe(2);
    });

    it('reads a shell without the commands as no tray', async () => {
        const { tray } = await booted({ refuse: true });
        await flush();
        expect(tray.available).toBe(false);
    });
});

describe('Close to tray in Preferences', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    async function prefs(shellOpts: Parameters<typeof fakeShell>[0]) {
        const { st, shell } = fakeShell(shellOpts);
        useTrayShell(() => shell);
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        trayOf(store);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        await wait(30);
        menuItems('settings', {}, store).find((i) => i.label === 'Preferences…')!.run();
        // The menu opens the category list; the page this looks at is one tap on.
        await (async () => {
            await overlays.updateComplete;
            const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
            await prefs.updateComplete;
            prefs.shadowRoot!.querySelector<HTMLButtonElement>('.category[data-section="notifications"]')!.click();
            await prefs.updateComplete;
        })();
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        return { st, el, root: el.shadowRoot! };
    }

    it('is offered while a tray host shows the icon, off by default, and the switch tells the shell', async () => {
        const { st, el, root } = await prefs({ available: true });
        const sw = () => root.querySelector<HTMLButtonElement>('.alerts .close-to-tray');
        expect(sw()).not.toBeNull();
        // On the Notifications page since 2026-10-10: it is what keeps messages announced with the window closed.
        expect(root.querySelector('.alerts')!.textContent).toContain('Close to tray');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Notifications');
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
        sw()!.click();
        await wait(10);
        await el.updateComplete;
        expect(st.set).toEqual([true]);
        expect(sw()!.getAttribute('aria-checked')).toBe('true');

        // The host goes (the panel restarted, the extension switched off): the row goes.
        st.host(false);
        await el.updateComplete;
        expect(root.querySelector('.close-to-tray')).toBeNull();
        st.host(true);
        await el.updateComplete;
        expect(sw()!.getAttribute('aria-checked')).toBe('true');
    });

    it('is not offered with no tray host: GNOME without the AppIndicator extension', async () => {
        const { root } = await prefs({ available: false, closeToTray: true });
        expect(root.querySelector('.tray')).toBeNull();
        expect(root.querySelector('.close-to-tray')).toBeNull();
    });
});
