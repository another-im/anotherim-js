// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import type { ConsoleSource } from '../src/state/xml-console.js';
import type { AccountXmlConsoleEvent } from '../src/protocol/generated/api.js';
import {
    BridgeSource,
    PopupHost,
    SIZE_KEY,
    TauriConsoleSource,
    closeConsolePopups,
    consoleUrl,
    popOutXmlConsole,
    storedSize,
    type OpenEnv,
    type Port,
    type ShellChannel,
} from '../src/state/xml-console-window.js';
import { consoleWindowParams, mountConsoleWindow } from '../src/console-window.js';
import { THEME_KEY } from '../src/state/theme.js';
import { useWindowShell, windowFrame, type FrameStatus, type WindowShell } from '../src/state/window-frame.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The XML console in a window of its own (state/xml-console-window.ts,
 * console-window.ts): the console-only page, the browser popup's
 * BroadcastChannel bridge, the fall-back to the docked console, the desktop shell's
 * window opened or focused, and the shell channel the desktop window's
 * events come down.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    closeConsolePopups();
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

/** Two ends of a channel, delivering as a BroadcastChannel does: later, to the other end only. */
function pair(): [Port & { closed: boolean }, Port & { closed: boolean }] {
    const mk = () => ({ onmessage: null as ((ev: MessageEvent) => void) | null, closed: false, postMessage: (_m: unknown) => {}, close() {} });
    const a = mk();
    const b = mk();
    const wire = (from: typeof a, to: typeof b) => {
        from.postMessage = (m: unknown) => {
            if (from.closed) throw new Error('closed');
            const data = structuredClone(m);
            setTimeout(() => {
                if (!to.closed) to.onmessage?.({ data } as MessageEvent);
            }, 0);
        };
        from.close = () => {
            from.closed = true;
        };
    };
    wire(a, b);
    wire(b, a);
    return [a, b];
}

/** A source that records what it was asked and hands out events by hand. */
function fakeSource() {
    const asked: boolean[] = [];
    const fns = new Set<(e: AccountXmlConsoleEvent) => void>();
    const source: ConsoleSource = {
        onXmlConsole: (_acc, fn) => {
            fns.add(fn);
            return () => fns.delete(fn);
        },
        accountXmlConsole: async (_acc, enabled) => {
            asked.push(enabled);
            return { enabled };
        },
    };
    const emit = (e: Partial<AccountXmlConsoleEvent>) => {
        for (const fn of fns) fn({ acc: ACC, dir: 'in', xml: '<a/>', bytes: 4, ts: Date.now(), ...e } as AccountXmlConsoleEvent);
    };
    return { source, asked, emit, fns };
}

function fakeWindow() {
    return { closed: false, focus: vi.fn() } as unknown as Window & { closed: boolean; focus: ReturnType<typeof vi.fn> };
}

function env(over: Partial<OpenEnv> = {}): OpenEnv & { ports: Port[]; listeners: Map<string, (e: Event) => void> } {
    const ports: Port[] = [];
    const listeners = new Map<string, (e: Event) => void>();
    return {
        android: false,
        tauri: false,
        invoke: vi.fn(async () => null),
        open: vi.fn(() => fakeWindow()),
        channel: () => {
            const [mine] = pair();
            ports.push(mine);
            return mine;
        },
        href: 'https://web.another.im/app/index.html?backend=worker#x',
        newId: (() => {
            let n = 0;
            return () => `id${++n}`;
        })(),
        win: { addEventListener: (k: string, fn: (e: Event) => void) => listeners.set(k, fn) } as unknown as OpenEnv['win'],
        ports,
        listeners,
        ...over,
    };
}

describe('the console-only page', () => {
    it('is asked for by its address, and names its account and channel', () => {
        expect(consoleWindowParams('?view=xml-console&acc=ann%40another.im&ch=k1')).toEqual({ acc: ACC, ch: 'k1' });
        expect(consoleWindowParams('?backend=mock')).toBeNull();
        expect(consoleWindowParams('')).toBeNull();
        expect(consoleUrl('https://web.another.im/app/index.html?backend=worker#x', ACC, 'k1')).toBe(
            'https://web.another.im/app/index.html?view=xml-console&acc=ann%40another.im&ch=k1',
        );
    });

    it('draws the console alone, turns it on when put up and off when the page goes', async () => {
        const { source, asked, emit } = fakeSource();
        const el = mountConsoleWindow(ACC, source);
        await el.updateComplete;
        expect(document.body.children).toHaveLength(1);
        expect(el.windowed).toBe(true);
        expect(el.hasAttribute('windowed')).toBe(true);
        expect(document.title).toBe(`XML console — ${ACC}`);
        expect(asked).toEqual([true]);
        const root = el.shadowRoot!;
        // No sheet around it: the console is the page.
        expect(root.querySelector('aim-sheet')).toBeNull();
        expect(root.querySelector('.info .traffic')).not.toBeNull();
        expect(root.querySelector('.filter')).not.toBeNull();
        expect(root.querySelector('.kinds button.in')).not.toBeNull();
        // No Stop in a window of its own: closing the window ends the capture.
        expect(root.querySelector('.stop')).toBeNull();
        expect(root.querySelector('.pause')).not.toBeNull();
        expect(root.querySelector('.clear')).not.toBeNull();
        expect(root.querySelector('input[type=checkbox]')).toBeNull();
        emit({ xml: "<message><body>Hi</body></message>", bytes: 2048 });
        emit({ dir: 'out', xml: '<r/>' });
        await el.updateComplete;
        expect(root.querySelectorAll('.entry')).toHaveLength(2);
        expect(root.querySelector('.info .rx')!.textContent).toBe('← 1');
        expect(root.querySelector('.info .traffic')!.getAttribute('title')).toContain('2.0 KB');

        // Copy has no store to toast through; the traffic bar says it.
        const write = vi.fn(async () => {});
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
        root.querySelectorAll<HTMLButtonElement>('.copy-one')[1]!.click();
        await flush();
        await el.updateComplete;
        expect(write).toHaveBeenCalledWith('<r/>');
        expect(root.querySelector('.copied')!.textContent).toBe('Copied');

        window.dispatchEvent(new Event('pagehide'));
        expect(el.isConnected).toBe(false);
        expect(asked).toEqual([true, false]);
    });

    it('saves through the window\'s source where it has a save, says so in the bar, and keeps quiet about a closed dialog', async () => {
        const { source, emit } = fakeSource();
        const save = vi.fn(async () => '/home/ann/Downloads/c.txt');
        source.save = save;
        const el = mountConsoleWindow(ACC, source);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const button = root.querySelector<HTMLButtonElement>('.save')!;
        expect(button.disabled).toBe(true);
        emit({ xml: '<a/>' });
        emit({ dir: 'out', xml: '<b/>', bytes: 4 });
        await el.updateComplete;
        expect(button.disabled).toBe(false);
        button.click();
        await flush();
        await el.updateComplete;
        expect(save).toHaveBeenCalledTimes(1);
        const [name, bytes] = save.mock.calls[0] as unknown as [string, Uint8Array];
        expect(name).toMatch(/^another-im-xml-ann@another\.im-\d{8}-\d{6}\.txt$/);
        const text = new TextDecoder().decode(bytes);
        expect(text).toContain('<-- 4 bytes\n<a/>');
        expect(text).toContain('--> 4 bytes\n<b/>');
        expect(root.querySelector('.copied')!.textContent).toBe('Saved to /home/ann/Downloads/c.txt.');

        save.mockRejectedValueOnce(new Error('cancelled'));
        button.click();
        await flush();
        await el.updateComplete;
        // Still the earlier word, not a complaint.
        expect(root.querySelector('.copied')!.textContent).toBe('Saved to /home/ann/Downloads/c.txt.');
        save.mockRejectedValueOnce(new Error('no space'));
        button.click();
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.copied')!.textContent).toBe('Could not save the file.');
        el.remove();
    });

    it('saves as the page\'s own download in a browser popup, whose source has no save', async () => {
        const { source, emit } = fakeSource();
        const el = mountConsoleWindow(ACC, source);
        await el.updateComplete;
        emit({ xml: '<a/>' });
        await el.updateComplete;
        const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        el.shadowRoot!.querySelector<HTMLButtonElement>('.save')!.click();
        await flush();
        await el.updateComplete;
        expect(url).toHaveBeenCalledTimes(1);
        expect(click).toHaveBeenCalledTimes(1);
        expect(el.shadowRoot!.querySelector('.copied')!.textContent).toBe('Saved');
        el.remove();
    });

    it('keeps its size for the next window and follows the palette picked in the main window', async () => {
        const { source } = fakeSource();
        mountConsoleWindow(ACC, source);
        vi.useFakeTimers();
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1111, configurable: true });
            Object.defineProperty(window, 'innerHeight', { value: 777, configurable: true });
            window.dispatchEvent(new Event('resize'));
            vi.advanceTimersByTime(500);
        } finally {
            vi.useRealTimers();
        }
        expect(storedSize()).toEqual({ width: 1111, height: 777 });
        localStorage.setItem(THEME_KEY, 'day');
        window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }));
        expect(document.documentElement.dataset.theme).toBe('day');
    });
});

describe('the popup bridge', () => {
    it("turns the main window's console on for the popup, passes its events on and turns it off again", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const [mainEnd, popupEnd] = pair();
        const win = fakeWindow();
        const host = new PopupHost(store.api, ACC, win, mainEnd);
        const bridge = new BridgeSource(popupEnd, { onBye: () => {} });
        const seen: string[] = [];
        bridge.onXmlConsole(ACC, (e) => seen.push(e.xml));

        const on = bridge.accountXmlConsole(ACC, true);
        await flush();
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([{ acc: ACC, enabled: 1 }]);
        const backlog = [{ dir: 'in', xml: '<earlier/>', bytes: 9, ts: 1 }];
        transport.answer('account', 'xml_console', { enabled: 1, backlog });
        // The backend's backlog crosses to the popup with the state.
        await expect(on).resolves.toEqual({ enabled: true, backlog });

        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<a/>', bytes: 4, ts: 1 });
        transport.event('account', 'XmlConsole', { acc: 'bob@x', dir: 'in', xml: '<not-ours/>', bytes: 4, ts: 1 });
        await flush();
        expect(seen).toEqual(['<a/>']);

        await bridge.accountXmlConsole(ACC, false);
        await flush();
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([
            { acc: ACC, enabled: 1 },
            { acc: ACC, enabled: 0 },
        ]);
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<late/>', bytes: 4, ts: 1 });
        await flush();
        expect(seen).toEqual(['<a/>']);
        host.dispose();
    });

    it("says the backend's refusal in the popup", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const [mainEnd, popupEnd] = pair();
        const host = new PopupHost(store.api, ACC, fakeWindow(), mainEnd);
        const bridge = new BridgeSource(popupEnd, { onBye: () => {} });
        const on = bridge.accountXmlConsole(ACC, true);
        await flush();
        transport.fail('account', 'xml_console', 'no such account');
        await expect(on).rejects.toThrow('no such account');
        host.dispose();
    });

    it('gives up on a main window that does not answer', async () => {
        const [, popupEnd] = pair();
        const bridge = new BridgeSource(popupEnd, { timeoutMs: 20, onBye: () => {} });
        await expect(bridge.accountXmlConsole(ACC, true)).rejects.toThrow('not answering');
    });

    it('closes the popup when the main window says goodbye, and turns the console off', async () => {
        const { source, asked } = fakeSource();
        const [mainEnd, popupEnd] = pair();
        const host = new PopupHost(source, ACC, fakeWindow(), mainEnd);
        const bye = vi.fn();
        const bridge = new BridgeSource(popupEnd, { onBye: bye });
        await bridge.accountXmlConsole(ACC, true);
        host.bye();
        await flush();
        expect(bye).toHaveBeenCalledOnce();
        expect(asked).toEqual([true, false]);
        expect(mainEnd.closed).toBe(true);
    });

    it('turns the console off for a popup that went without a word', async () => {
        const { source, asked } = fakeSource();
        const [mainEnd, popupEnd] = pair();
        const win = fakeWindow();
        const gone = vi.fn();
        new PopupHost(source, ACC, win, mainEnd, gone, 10);
        await new BridgeSource(popupEnd, { onBye: () => {} }).accountXmlConsole(ACC, true);
        win.closed = true;
        await new Promise((r) => setTimeout(r, 30));
        expect(asked).toEqual([true, false]);
        expect(gone).toHaveBeenCalledOnce();
    });

    it('works over a real BroadcastChannel', async () => {
        const { source, emit } = fakeSource();
        const host = new PopupHost(source, ACC, fakeWindow(), new BroadcastChannel('anotherim.xml-console.test'));
        const bridge = new BridgeSource(new BroadcastChannel('anotherim.xml-console.test'), { onBye: () => {} });
        const seen: string[] = [];
        bridge.onXmlConsole(ACC, (e) => seen.push(e.xml));
        await expect(bridge.accountXmlConsole(ACC, true)).resolves.toEqual({ enabled: true, backlog: [] });
        emit({ xml: '<b/>' });
        await new Promise((r) => setTimeout(r, 20));
        expect(seen).toEqual(['<b/>']);
        host.dispose();
        bridge.close();
    });
});

describe('popping the console out', () => {
    async function aStore() {
        const { backend, transport } = await fakeBackend();
        return { store: new Store(backend), transport };
    }

    it('stays docked on Android, where there is no other window', async () => {
        const { store } = await aStore();
        const e = env({ android: true });
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('dock');
        expect(e.open).not.toHaveBeenCalled();
        expect(e.invoke).not.toHaveBeenCalled();
        expect(xmlConsoleDock(store)).toMatchObject({ shown: true, acc: ACC });
        expect(store.ui.state.sheets).toHaveLength(0);
    });

    it("asks the desktop shell for the account's window, with the size it had, every time (the shell focuses one that is open)", async () => {
        const { store } = await aStore();
        localStorage.setItem(SIZE_KEY, JSON.stringify({ width: 1000, height: 700 }));
        const e = env({ tauri: true });
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('window');
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('window');
        const call = ['xml_console_window', { acc: ACC, title: `XML console — ${ACC}`, width: 1000, height: 700 }];
        expect(vi.mocked(e.invoke).mock.calls).toEqual([call, call]);
        expect(e.open).not.toHaveBeenCalled();
        expect(store.ui.state.sheets).toHaveLength(0);
    });

    it("stops the docked capture, and waits for the backend's off, before the window turns the console on", async () => {
        const { store, transport } = await aStore();
        const dock = xmlConsoleDock(store);
        dock.open(ACC);
        expect(transport.calls('account', 'xml_console').map(([a]) => a.enabled)).toEqual([1]);
        const e = env({ tauri: true });
        const out = popOutXmlConsole(store, ACC, e);
        await flush();
        expect(dock).toMatchObject({ recording: false, shown: false });
        expect(transport.calls('account', 'xml_console').map(([a]) => a.enabled)).toEqual([1, 0]);
        expect(e.invoke).not.toHaveBeenCalled();
        transport.answer('account', 'xml_console', { enabled: 0, backlog: [] });
        await expect(out).resolves.toBe('window');
        expect(vi.mocked(e.invoke).mock.calls.map((c) => c[0])).toEqual(['xml_console_window']);
    });

    it('docks when the shell cannot make the window', async () => {
        const { store } = await aStore();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const e = env({ tauri: true, invoke: vi.fn(async () => Promise.reject(new Error('no'))) });
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('dock');
        expect(xmlConsoleDock(store)).toMatchObject({ shown: true, recording: true, acc: ACC });
    });

    it('opens a popup in a browser, and focuses it when asked again', async () => {
        const { store } = await aStore();
        const e = env();
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('popup');
        expect(e.open).toHaveBeenCalledWith(
            'https://web.another.im/app/index.html?view=xml-console&acc=ann%40another.im&ch=id1',
            'anotherim-xml-console-id1',
            'popup,width=900,height=640',
        );
        const win = vi.mocked(e.open).mock.results[0]!.value as ReturnType<typeof fakeWindow>;
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('popup');
        expect(e.open).toHaveBeenCalledOnce();
        expect(win.focus).toHaveBeenCalledOnce();
        // Another account has a popup of its own.
        await popOutXmlConsole(store, 'bob@another.im', e);
        expect(e.open).toHaveBeenCalledTimes(2);
        // Closed, it is opened anew.
        win.closed = true;
        await popOutXmlConsole(store, ACC, e);
        expect(e.open).toHaveBeenCalledTimes(3);
        expect(store.ui.state.sheets).toHaveLength(0);
    });

    it('docks when the browser blocks the popup', async () => {
        const { store } = await aStore();
        const e = env({ open: vi.fn(() => null) });
        await expect(popOutXmlConsole(store, ACC, e)).resolves.toBe('dock');
        expect(xmlConsoleDock(store)).toMatchObject({ shown: true, acc: ACC });
    });

    it('says goodbye to its popups when the page goes', async () => {
        const { store } = await aStore();
        const e = env();
        const told: unknown[] = [];
        e.channel = () => {
            const [mine, theirs] = pair();
            theirs.onmessage = (ev) => told.push(ev.data);
            return mine;
        };
        await popOutXmlConsole(store, ACC, e);
        e.listeners.get('pagehide')!(new Event('pagehide'));
        await flush();
        expect(told).toEqual([{ t: 'bye' }]);
    });
});

describe("the desktop console window's source", () => {
    it('attaches a channel to the shell, takes the console events off it and lets go', async () => {
        let ch: ShellChannel | null = null;
        const backlog = [{ dir: 'out', xml: '<earlier/>', bytes: 9, ts: 1 }];
        const invoke = vi.fn(async (cmd: string) => (cmd === 'xml_console_attach' ? { acc: ACC, enabled: true, backlog } : null));
        const src = new TauriConsoleSource(invoke, async () => {
            ch = { onmessage: () => {} };
            return ch;
        });
        const seen: string[] = [];
        src.onXmlConsole(ACC, (e) => seen.push(e.xml));
        // The shell's attach answer carries the backend's backlog.
        await expect(src.accountXmlConsole(ACC, true)).resolves.toEqual({ enabled: true, backlog });
        expect(invoke).toHaveBeenCalledWith('xml_console_attach', { events: ch });
        ch!.onmessage(JSON.stringify(['event', 'account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<a/>', bytes: 4, ts: 1 }]));
        ch!.onmessage(JSON.stringify(['event', 'account', 'Connected', { acc: ACC }]));
        expect(seen).toEqual(['<a/>']);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        ch!.onmessage('not json');
        expect(seen).toEqual(['<a/>']);
        await expect(src.accountXmlConsole(ACC, false)).resolves.toEqual({ enabled: false });
        expect(invoke).toHaveBeenLastCalledWith('xml_console_detach');
    });

    it("saves the console's text through the shell's file_save, the name and size in the headers", async () => {
        const invoke = vi.fn(async () => '/home/ann/Downloads/c.txt');
        const src = new TauriConsoleSource(invoke, async () => ({ onmessage: () => {} }));
        const bytes = new TextEncoder().encode('# ...\n<a/>\n\n');
        await expect(src.save('c.txt', bytes)).resolves.toBe('/home/ann/Downloads/c.txt');
        expect(invoke).toHaveBeenCalledWith('file_save', bytes, { headers: { 'x-name': 'c.txt', 'x-size': String(bytes.byteLength), 'x-title': 'Save' } });
    });

    it("carries the shell's refusal to the console", async () => {
        const src = new TauriConsoleSource(
            vi.fn(async () => Promise.reject('not an XML console window')),
            async () => ({ onmessage: () => {} }),
        );
        await expect(src.accountXmlConsole(ACC, true)).rejects.toBe('not an XML console window');
    });
});

describe("the console window's own title bar", () => {
    /** The window's shell, as the console page's (state/window-frame.ts), on Linux with no system frame or under macOS's overlay. */
    function consoleShell(platform: 'linux' | 'macos') {
        const calls: string[] = [];
        const status: FrameStatus = { available: true, platform, csd: platform === 'linux', overlay: platform === 'macos', systemTitleBar: false };
        const shell: WindowShell = {
            status: async () => status,
            desktop: async () => ({ buttonLayout: ':minimize,maximize,close', doubleClick: 'toggle-maximize' }),
            setSystemTitleBar: async () => status,
            minimize: async () => void calls.push('minimize'),
            toggleMaximize: async () => void calls.push('toggle-maximize'),
            close: async () => void calls.push('close'),
            isMaximized: async () => false,
            isFullscreen: async () => false,
            startDragging: async () => void calls.push('drag'),
            startTouchDragging: async () => undefined,
            startResizeDragging: async () => undefined,
            onResized: () => {},
        };
        return { calls, shell };
    }

    afterEach(() => {
        useWindowShell(null);
        document.querySelectorAll('aim-window-frame').forEach((n) => n.remove());
        document.documentElement.removeAttribute('data-csd');
        document.documentElement.removeAttribute('data-overlay');
        document.documentElement.removeAttribute('style');
    });

    async function mounted(platform: 'linux' | 'macos') {
        const { calls, shell } = consoleShell(platform);
        useWindowShell(() => shell);
        const el = mountConsoleWindow(ACC, fakeSource().source);
        await windowFrame()!.refresh();
        await el.updateComplete;
        const bar = el.shadowRoot!.querySelector<HTMLElement>('header.titlebar');
        const controls = [...(bar?.querySelectorAll('aim-window-controls') ?? [])];
        await Promise.all(controls.map((c) => c.updateComplete));
        return { el, bar, controls, calls };
    }

    it('draws the title, the window buttons and a drag region on Linux, in the page and so in its theme', async () => {
        const { bar, controls, calls } = await mounted('linux');
        expect(bar).not.toBeNull();
        expect(bar!.hasAttribute('data-window-drag')).toBe(true);
        expect(bar!.querySelector('.heading')!.textContent).toBe(`XML console — ${ACC}`);
        const end = controls.find((c) => c.getAttribute('side') === 'end')!;
        const buttons = [...end.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.window-button')];
        expect(buttons.map((b) => b.dataset.button)).toEqual(['minimize', 'maximize', 'close']);
        for (const b of buttons) b.click();
        await flush();
        // The buttons act on this window's own shell, not the main window's.
        expect(calls).toEqual(['minimize', 'toggle-maximize', 'close']);
        // The resize edges and the drag listeners are installed beside the body.
        expect(document.documentElement.querySelector('aim-window-frame')).not.toBeNull();
    });

    it("leaves the buttons to macOS's traffic lights under the overlay, the title and the drag region kept", async () => {
        const { bar, controls } = await mounted('macos');
        expect(bar).not.toBeNull();
        expect(bar!.querySelector('.heading')!.textContent).toBe(`XML console — ${ACC}`);
        for (const c of controls) expect(c.shadowRoot!.querySelectorAll('button.window-button')).toHaveLength(0);
    });

    it('draws none where the window has the system title bar or there is no shell (a browser popup)', async () => {
        const el = mountConsoleWindow(ACC, fakeSource().source);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('header.titlebar')).toBeNull();
    });
});
