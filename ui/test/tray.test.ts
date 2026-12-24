// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountMenuItems } from '../src/views/account-menu.js';
import '../src/views/drawer.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { chatUnread, trayLabels, trayOf, useTrayShell, type TrayLabels, type TrayShell, type TrayState } from '../src/state/tray.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { mockPageWindows, usePageWindows } from '../src/state/windows.js';
import { useUndocked } from '../src/state/undocked.js';
import { tags } from '../src/state/tags.js';
import { drafts } from '../src/state/drafts.js';
import { FakeTransport, fakeBackend, flush } from './fake-transport.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

const A = 'ann@another.im';
const B = 'ann@example.net';

/** The shell's side, kept: every command the page sent, and its two events to fire. */
function fakeShell(opts: { supported?: boolean; showIcon?: boolean; stayConnected?: boolean; refuse?: boolean } = {}) {
    const st = {
        supported: opts.supported ?? true,
        showIcon: opts.showIcon ?? true,
        stayConnected: opts.stayConnected ?? false,
        unread: [] as number[],
        labels: [] as TrayLabels[],
        set: [] as Partial<Pick<TrayState, 'showIcon' | 'stayConnected'>>[],
        quits: 0,
        host: (_: boolean) => {},
        status: (_: string) => {},
        menu: (_: string) => {},
        quit: () => {},
    };
    const now = (): TrayState => ({ supported: st.supported, available: st.supported && st.showIcon, showIcon: st.showIcon, stayConnected: st.stayConnected });
    const shell: TrayShell = {
        status: async () => {
            if (opts.refuse) throw new Error('no such command');
            return now();
        },
        set: async (part) => {
            st.set.push(part);
            if (part.showIcon !== undefined) st.showIcon = part.showIcon;
            if (part.stayConnected !== undefined) st.stayConnected = part.stayConnected;
            return now();
        },
        unread: async (n) => void st.unread.push(n),
        labels: async (l) => void st.labels.push(l),
        quit: async () => void st.quits++,
        onHost: (fn) => (st.host = (on) => ((st.supported = on), fn(on))),
        onStatus: (fn) => (st.status = fn),
        onMenu: (fn) => (st.menu = fn),
        onQuit: (fn) => (st.quit = fn),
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
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [A, B]);
    await flush();
    transport.answer('roster', 'get', []);
    return { st, transport, store, tray, begun };
}

afterEach(() => {
    useTrayShell(null);
    usePageWindows(null);
});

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

    it("words macOS's menu bar in the page language, in a context of its own", async () => {
        const { st } = await booted();
        expect(st.labels[0].menu).toMatchObject({ settings: 'Settings…', edit: 'Edit', quit: 'Quit another.im', new_window: 'New Window' });
        expect(Object.keys(st.labels[0].menu)).toHaveLength(21);
    });

    it("carries out Settings… and New Window from macOS's menu bar and Dock menu", async () => {
        const { st, store, transport } = await booted();
        // The window records read (none kept yet, nothing in libtacky to bring over).
        transport.answerSettings();
        await flush();
        expect(tags(store).loaded).toBe(true);
        const open = vi.spyOn(store.ui, 'open');
        st.menu('settings');
        expect(open).toHaveBeenCalledWith('preferences');
        const windows = mockPageWindows();
        usePageWindows(windows, { number: 0, acc: '' });
        useUndocked(store);
        store.selectAccount(A);
        st.menu('new-window');
        await vi.waitFor(() => expect(windows.opened).toEqual([A]));
        st.menu('nothing');
        await flush();
        expect(open).toHaveBeenCalledTimes(1);
        expect(windows.opened).toHaveLength(1);
    });

    it("leaves the menu bar's picks and the tray's status to the main window, though every window hears them", async () => {
        const { st, store, transport } = await booted();
        transport.answerSettings();
        await flush();
        const open = vi.spyOn(store.ui, 'open');
        const windows = mockPageWindows();
        usePageWindows(windows, { number: 2, acc: A });
        useUndocked(store);
        store.selectAccount(A);
        const sent = transport.calls('presence', 'set').length;
        st.menu('settings');
        st.menu('new-window');
        st.status('dnd');
        await flush();
        expect(open).not.toHaveBeenCalled();
        expect(windows.opened).toEqual([]);
        expect(transport.calls('presence', 'set')).toHaveLength(sent);
    });

    it('writes the words being typed as the app quits, not only after a pause', async () => {
        const { st, store, transport } = await booted();
        drafts(store).setText(A, 'pavel@another.im', 'half a thought');
        await flush();
        expect(transport.calls('sync', 'set')).toHaveLength(0);
        st.quit();
        await flush();
        expect(transport.calls('sync', 'set').map(([a]) => a)).toEqual([{ acc: A, ns: 'shared', key: 'draft/pavel@another.im', value: '{"text":"half a thought"}' }]);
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
        await flush();
        expect(st.unread.at(-1)).toBe(9);
        // A row that changes nothing in the total sends nothing.
        const sent = st.unread.length;
        transport.event('chatlist', 'Item', { acc: A, item: chat('kalev@another.im', 0, { last_activity: 9 }) as never });
        await flush();
        expect(st.unread).toHaveLength(sent);
        // Read: down to the other account's.
        transport.event('chatlist', 'Item', { acc: A, item: chat('pavel@another.im', 0) as never });
        await flush();
        expect(st.unread.at(-1)).toBe(7);
        // A muted chat counts its mentions only.
        transport.event('chatlist', 'Item', { acc: B, item: chat('reed@example.net', 7, { muted: 1 as never, unread_mentions: 1 }) as never });
        await flush();
        expect(st.unread.at(-1)).toBe(1);
        // A row removed, then a whole account re-read on `Changed`.
        transport.event('chatlist', 'Remove', { acc: B, jid: 'reed@example.net' });
        await flush();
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
        // The show alone goes out: each account's status text (its mood,
        // one for all its devices) and whether the status follows it stay.
        const sets = transport.calls('presence', 'set').map(([args]) => args);
        expect(sets).toEqual(expect.arrayContaining([{ acc: A, show: 'away' }, { acc: B, show: 'away' }]));
        expect(transport.calls('mood', 'set')).toHaveLength(0);
        // A status the tray does not offer is ignored.
        transport.sent = [];
        st.status('chat');
        await flush();
        expect(transport.calls('presence', 'set')).toHaveLength(0);
    });

    it('disconnects every enabled account for this run, and connects back only those on the next status', async () => {
        const { st, transport, begun, store } = await booted();
        answerAcc(transport, 'chatlist', 'get', A, []);
        answerAcc(transport, 'chatlist', 'get', B, []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        localStorage.clear();
        accountsState(store);
        // A is enabled, B was disabled by hand. The accounts state
        // exists since boot, so its enabled set comes from the events.
        transport.event('account', 'Enabled', { acc: A });
        transport.event('account', 'Disabled', { acc: B });
        await flush();
        transport.sent = [];
        st.status('offline');
        await flush();
        expect(transport.calls('account', 'disconnect').map(([a]) => a)).toEqual([{ acc: A }]);
        expect(transport.calls('account', 'disable')).toHaveLength(0);
        expect(transport.calls('presence', 'set')).toHaveLength(0);
        transport.event('account', 'Disconnected', { acc: A });

        transport.sent = [];
        st.status('dnd');
        await flush();
        // A connected again; B, disabled, is not.
        expect(transport.calls('account', 'connect').map(([a]) => a)).toEqual([{ acc: A }]);
        expect(transport.calls('account', 'enable')).toHaveLength(0);
        transport.event('account', 'Connected', { acc: A });
        transport.sent = [];
        st.status('available');
        await flush();
        expect(transport.calls('account', 'connect')).toHaveLength(0);
    });

    it('quits on Ctrl+Q through the shell', async () => {
        const { st, store } = await booted();
        const e = new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', ctrlKey: true });
        expect(dispatchShortcut(e, store)).toBe(true);
        await flush();
        expect(st.quits).toBe(1);
    });

    it('closes only its own window on Ctrl+Q in a window beside the main one, and quits in the main one', async () => {
        // The user, 2026-10-25: "if we have two windows and press ctrl+q -- both closes".
        const { st, store } = await booted();
        const press = () => dispatchShortcut(new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', ctrlKey: true }), store);
        const beside = mockPageWindows();
        usePageWindows(beside, { number: 2, acc: A });
        expect(press()).toBe(true);
        await flush();
        expect(beside.closed).toBe(1);
        expect(st.quits).toBe(0);
        const main = mockPageWindows();
        usePageWindows(main, { number: 0, acc: '' });
        expect(press()).toBe(true);
        await flush();
        expect(main.closed).toBe(0);
        expect(st.quits).toBe(1);
    });

    it('follows the shell on whether the system can show the icon', async () => {
        const { st, tray } = await booted({ supported: false });
        await flush();
        expect(tray.known).toBe(true);
        expect(tray.supported).toBe(false);
        expect(tray.available).toBe(false);
        let told = 0;
        tray.subscribe(() => told++);
        st.host(true);
        expect(tray.supported).toBe(true);
        expect(tray.available).toBe(true);
        st.host(false);
        expect(tray.available).toBe(false);
        expect(told).toBe(2);
    });

    it('stays connected on close only while the icon is shown', async () => {
        const { tray } = await booted({ stayConnected: true });
        await flush();
        expect(tray.staysConnected).toBe(true);
        await tray.setShowIcon(false);
        expect(tray.available).toBe(false);
        expect(tray.stayConnected).toBe(true);
        expect(tray.staysConnected).toBe(false);
        await tray.setShowIcon(true);
        expect(tray.staysConnected).toBe(true);
    });

    it('reads a shell without the commands as no tray', async () => {
        const { tray } = await booted({ refuse: true });
        await flush();
        expect(tray.supported).toBe(false);
        expect(tray.available).toBe(false);
        expect(tray.known).toBe(false);
    });
});

describe('The tray in Preferences', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    async function prefs(shellOpts: Parameters<typeof fakeShell>[0], section = 'system') {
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
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        // The menu opens the category list; the page this looks at is one tap on.
        await (async () => {
            await overlays.updateComplete;
            const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
            await prefs.updateComplete;
            prefs.shadowRoot!.querySelector<HTMLButtonElement>(`.category[data-section="${section}"]`)!.click();
            await prefs.updateComplete;
        })();
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        return { st, el, root: el.shadowRoot!, store };
    }

    const settle = async (el: { updateComplete: Promise<unknown> }) => {
        await wait(10);
        await el.updateComplete;
    };

    it('offers "Tray icon" on System, right above "Stay connected when closed", where the system can show one, on by default, and the switch tells the shell', async () => {
        const { st, el, root } = await prefs({});
        const sw = () => root.querySelector<HTMLButtonElement>('.system .tray-icon');
        expect(sw()).not.toBeNull();
        // The pair together (the review of 2026-10-27), on the System page since 2026-11-29, Stay connected a step in under the icon it needs.
        expect(sw()!.closest('.row')!.nextElementSibling!.querySelector('.stay-connected')).not.toBeNull();
        expect(root.textContent).toContain('Tray icon');
        expect(sw()!.getAttribute('aria-checked')).toBe('true');
        sw()!.click();
        await settle(el);
        expect(st.set).toEqual([{ showIcon: false }]);
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
    });

    it('does not offer the icon where the system cannot show one: GNOME without the AppIndicator extension', async () => {
        const { st, el, root } = await prefs({ supported: false });
        expect(root.querySelector('.tray-icon')).toBeNull();
        // A host turning up: offered at once.
        st.host(true);
        await settle(el);
        expect(root.querySelector('.tray-icon')).not.toBeNull();
    });

    it('lets "Stay connected when closed" be turned on while the icon is shown, off by default', async () => {
        const { st, el, root } = await prefs({});
        const sw = () => root.querySelector<HTMLButtonElement>('.system .stay-connected')!;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('System');
        expect(root.querySelector('.card.system')!.textContent).toContain('Stay connected when closed');
        expect(sw().disabled).toBe(false);
        expect(sw().getAttribute('aria-checked')).toBe('false');
        sw().click();
        await settle(el);
        expect(st.set).toEqual([{ stayConnected: true }]);
        expect(sw().getAttribute('aria-checked')).toBe('true');

        // The host goes (the panel restarted, the extension switched off): greyed, off, and why.
        st.host(false);
        await settle(el);
        expect(sw().disabled).toBe(true);
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(root.querySelector('.card.system')!.textContent).toContain('No tray here: closing quits');
        st.host(true);
        await settle(el);
        expect(sw().disabled).toBe(false);
        expect(sw().getAttribute('aria-checked')).toBe('true');
    });

    it('greys "Stay connected when closed" with the icon turned off, and says where to turn it on', async () => {
        const { root } = await prefs({ showIcon: false, stayConnected: true });
        const sw = root.querySelector<HTMLButtonElement>('.system .stay-connected')!;
        expect(sw.disabled).toBe(true);
        expect(sw.getAttribute('aria-checked')).toBe('false');
        expect(sw.closest('.row')!.textContent).toContain('Turn on “Tray icon” first.');
    });

    it('says push would wake the closed app only where a UnifiedPush distributor can: Linux, not Windows or macOS (#111)', async () => {
        const UA = {
            linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)',
            windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
            macos: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
        };
        const said: Record<string, string> = {};
        for (const [os, ua] of Object.entries(UA)) {
            const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
            try {
                const { root } = await prefs({});
                said[os] = root.querySelector('.system .stay-connected')!.closest('.row')!.textContent!.replace(/\s+/g, ' ').trim();
            } finally {
                agent.mockRestore();
                document.body.replaceChildren();
            }
        }
        expect(said.linux).toContain('Without push');
        expect(said.windows).not.toContain('push');
        expect(said.macos).not.toContain('push');
        expect(said.windows).toContain('Hides in the tray');
    });

    it('greys it with no tray at all, the reason given', async () => {
        const { root } = await prefs({ supported: false, stayConnected: true });
        const sw = root.querySelector<HTMLButtonElement>('.system .stay-connected')!;
        expect(sw.disabled).toBe(true);
        expect(root.querySelector('.card.system')!.textContent).toContain('No tray here: closing quits');
    });

    it('turning the icon off greys "Stay connected when closed" on the next look', async () => {
        const { st, el, root, store } = await prefs({ stayConnected: true });
        await trayOf(store)!.setShowIcon(false);
        await settle(el);
        expect(st.set).toEqual([{ showIcon: false }]);
        expect(root.querySelector<HTMLButtonElement>('.system .stay-connected')!.disabled).toBe(true);
    });
});
