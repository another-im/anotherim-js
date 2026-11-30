// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { XmlConsole, type ConsoleSource } from '../src/state/xml-console.js';
import { CONSOLE_DEFAULT_WIDTH, CONSOLE_MIN_WIDTH, WIDTH_KEY, consoleFullScreen, xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { details } from '../src/state/details.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import type { AccountXmlConsoleEvent } from '../src/protocol/generated/api.js';
import '../src/views/features.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The XML console docked in the main window (state/xml-console-dock.ts,
 * views/app-shell.ts): the capture apart from the view -- recording while
 * hidden, the log intact when shown again, Stop ending it -- the column
 * beside the chat and the details column on a desktop, the whole window on
 * a phone with the chip that says it records, and the text bound of the
 * capture's ring.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    localStorage.clear();
});

/** `matchMedia` answering the shell's phone query as `narrow` says. */
function width(narrow: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: narrow && q.includes('720'), media: q, addEventListener() {}, removeEventListener() {} }));
    // A window that meets Auto's 1100 px, or a phone's.
    vi.stubGlobal('innerWidth', narrow ? 360 : 1280);
}

function source() {
    const fns = new Set<(e: AccountXmlConsoleEvent) => void>();
    const s: ConsoleSource = {
        onXmlConsole: (_acc, fn) => {
            fns.add(fn);
            return () => fns.delete(fn);
        },
        accountXmlConsole: async (_acc, enabled) => ({ enabled }),
    };
    const emit = (xml: string) => {
        for (const fn of fns) fn({ acc: ACC, dir: 'in', xml, bytes: xml.length, ts: Date.now() } as AccountXmlConsoleEvent);
    };
    return { s, emit };
}

describe("the capture's bounds", () => {
    it('keeps no more text than its cap, the oldest elements off the top, the newest always', async () => {
        const { s, emit } = source();
        const c = new XmlConsole(s, ACC, 100, 10);
        await c.open();
        for (const x of ['<a/>', '<b/>', '<c/>', '<d/>']) emit(x);
        expect(c.entries.map((e) => e.xml)).toEqual(['<c/>', '<d/>']);
        expect(c.chars).toBe(8);
        // One element over the cap on its own is kept, alone.
        emit('<big>0123456789</big>');
        expect(c.entries.map((e) => e.xml)).toEqual(['<big>0123456789</big>']);
        // The counters count everything all the same.
        expect(c.counters.stanzasIn).toBe(5);
        c.clear();
        expect(c.chars).toBe(0);
        await c.close();
    });
});

describe('the docked capture', () => {
    async function aStore() {
        const { transport, backend } = await fakeBackend();
        return { transport, store: new Store(backend) };
    }
    const toggles = (transport: Awaited<ReturnType<typeof fakeBackend>>['transport']) =>
        transport.calls('account', 'xml_console').map(([a]) => [a.acc, a.enabled]);

    it('records while hidden, shows the same log again, and only Stop turns the backend console off', async () => {
        const { transport, store } = await aStore();
        const dock = xmlConsoleDock(store);
        const told = vi.fn();
        dock.subscribe(told);
        dock.open(ACC);
        expect(dock).toMatchObject({ shown: true, recording: true, acc: ACC });
        expect(toggles(transport)).toEqual([[ACC, 1]]);
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        const c = dock.console!;
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<one/>', bytes: 6, ts: 1 });
        dock.hide();
        expect(dock).toMatchObject({ shown: false, recording: true });
        // Hidden, the stream is still taken.
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<two/>', bytes: 6, ts: 2 });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<three/>', bytes: 8, ts: 3 });
        expect(toggles(transport)).toEqual([[ACC, 1]]);
        dock.toggle(ACC);
        expect(dock.shown).toBe(true);
        expect(dock.console).toBe(c);
        expect(c.entries.map((e) => e.xml)).toEqual(['<one/>', '<two/>', '<three/>']);
        // The filter works on the whole buffer, what came while hidden too.
        c.setDir('out');
        expect(c.visible().map((e) => e.xml)).toEqual(['<two/>']);
        dock.toggle(ACC);
        expect(dock.shown).toBe(false);
        const stopped = dock.stop();
        expect(dock).toMatchObject({ shown: false, recording: false, console: null });
        expect(toggles(transport)).toEqual([
            [ACC, 1],
            [ACC, 0],
        ]);
        transport.answer('account', 'xml_console', { enabled: 0, backlog: [] });
        await stopped;
        // Stopped, nothing more is taken.
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<four/>', bytes: 7, ts: 4 });
        expect(c.entries).toHaveLength(3);
        expect(told.mock.calls.length).toBeGreaterThanOrEqual(5);
    });

    it("another account's console stops the first's", async () => {
        const { transport, store } = await aStore();
        const dock = xmlConsoleDock(store);
        dock.open(ACC);
        dock.open('bob@another.im');
        expect(dock.acc).toBe('bob@another.im');
        expect(toggles(transport)).toEqual([
            [ACC, 1],
            [ACC, 0],
            ['bob@another.im', 1],
        ]);
    });

    it("keeps the column's width the reader dragged, never under the narrowest", async () => {
        const { store } = await aStore();
        const dock = xmlConsoleDock(store);
        expect(dock.width).toBe(CONSOLE_DEFAULT_WIDTH);
        dock.setWidth(612.4);
        expect(dock.width).toBe(612);
        expect(localStorage.getItem(WIDTH_KEY)).toBe('612');
        dock.setWidth(10);
        expect(dock.width).toBe(CONSOLE_MIN_WIDTH);
    });

    it('goes over the whole window on a phone and in the Android app, docks elsewhere', () => {
        width(false);
        expect(consoleFullScreen()).toBe(false);
        width(true);
        expect(consoleFullScreen()).toBe(true);
        width(false);
        vi.stubGlobal('AndroidShell', { pushStatus: () => '' });
        expect(consoleFullScreen()).toBe(true);
    });
});

describe('the console in the window', () => {
    async function boot() {
        // The mock's console ticks every 1.2 s: those ticks are the test's.
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        // No layout in happy-dom: the window has room for every column.
        vi.stubGlobal('ResizeObserver', undefined);
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await shell.updateComplete;
        return { backend, store, shell };
    }

    const root = (shell: AimAppShell) => shell.shadowRoot!;
    const docked = (shell: AimAppShell) => root(shell).querySelector<AimXmlConsole>('.panes aside.console aim-xml-console');
    const over = (shell: AimAppShell) => root(shell).querySelector<AimXmlConsole>('aim-xml-console:not([docked])');
    const chip = (shell: AimAppShell) => root(shell).querySelector('aim-xml-console-chip')!;
    async function settle(shell: AimAppShell) {
        for (let i = 0; i < 3; i++) {
            await flush();
            await shell.updateComplete;
        }
        await chip(shell).updateComplete;
    }
    /** Ticks of the mock's stream, and the console's burst told. */
    async function ticks(shell: AimAppShell, n: number) {
        vi.advanceTimersByTime(1200 * n);
        await settle(shell);
    }
    async function esc(shell: AimAppShell) {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
        await settle(shell);
    }

    it('docks at the right edge beside the details column, hides on Esc recording on, and the chip brings it back with its log', async () => {
        width(false);
        const { backend, store, shell } = await boot();
        await store.openChat('pavel@another.im');
        details(store).open(ACCOUNT, 'pavel@another.im', false);
        const dock = xmlConsoleDock(store);
        dock.open(ACCOUNT);
        await settle(shell);
        // Its own column, after the details column: both up.
        const panes = [...root(shell).querySelectorAll('.panes aside')].map((a) => a.className);
        expect(panes).toEqual(['details ', 'console']);
        expect(root(shell).querySelector('.panes > aim-column-divider')).not.toBeNull();
        const el = docked(shell)!;
        expect(el.docked).toBe(true);
        expect(over(shell)).toBeNull();
        expect(chip(shell).hidden).toBe(true);
        await ticks(shell, 2);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.entry')).toHaveLength(2);

        // Esc: the console goes first, the details column stays; the capture records on.
        await esc(shell);
        expect(dock).toMatchObject({ shown: false, recording: true });
        expect(docked(shell)).toBeNull();
        expect(details(store).shown).toBe(true);
        expect(chip(shell).hidden).toBe(false);
        await ticks(shell, 3);
        expect(dock.console!.entries).toHaveLength(5);
        expect(chip(shell).shadowRoot!.querySelector('.count')!.textContent).toBe('5 stanzas');

        // The chip shows it again, the whole log there.
        chip(shell).shadowRoot!.querySelector<HTMLButtonElement>('.show')!.click();
        await settle(shell);
        const again = docked(shell)!;
        await again.updateComplete;
        expect(again.shadowRoot!.querySelectorAll('.entry')).toHaveLength(5);
        expect(chip(shell).hidden).toBe(true);

        // Dragging its edge sets the width, within the room.
        root(shell).querySelector('.panes > aim-column-divider')!.dispatchEvent(new CustomEvent('resize-column', { detail: { width: 640 }, bubbles: true, composed: true }));
        await settle(shell);
        expect(dock.width).toBe(640);
        expect(root(shell).querySelector<HTMLElement>('aside.console')!.style.getPropertyValue('--console-width')).toBe('640px');

        // Stop: gone, no chip, the backend's console off.
        const off = vi.spyOn(store.api, 'accountXmlConsole');
        again.shadowRoot!.querySelector<HTMLButtonElement>('button.stop')!.click();
        await settle(shell);
        expect(dock.recording).toBe(false);
        expect(docked(shell)).toBeNull();
        expect(chip(shell).hidden).toBe(true);
        expect(off).toHaveBeenCalledWith(ACCOUNT, false);
        await backend.stop();
    });

    it('takes the whole window on a phone: hidden by its minimize button it records on, and comes back with its log', async () => {
        width(true);
        const { backend, store, shell } = await boot();
        const dock = xmlConsoleDock(store);
        dock.open(ACCOUNT);
        await settle(shell);
        expect(docked(shell)).toBeNull();
        const el = over(shell)!;
        expect(el.docked).toBe(false);
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        expect(sheet.inline).toBe(false);
        expect(sheet.minimize).toBe(true);
        await ticks(shell, 1);

        // Its minimize button (the sheet's ✕ place): hidden, recording.
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('header .x')!.click();
        await settle(shell);
        expect(over(shell)).toBeNull();
        expect(dock).toMatchObject({ shown: false, recording: true });
        expect(chip(shell).hidden).toBe(false);
        await ticks(shell, 2);

        chip(shell).shadowRoot!.querySelector<HTMLButtonElement>('.show')!.click();
        await settle(shell);
        const back = over(shell)!;
        await back.updateComplete;
        expect(back.shadowRoot!.querySelectorAll('.entry')).toHaveLength(3);
        // The back gesture (Esc's way, state/shell.ts) hides it again.
        await esc(shell);
        expect(dock).toMatchObject({ shown: false, recording: true });

        // The chip's own stop ends it.
        chip(shell).shadowRoot!.querySelector<HTMLButtonElement>('.stop')!.click();
        await settle(shell);
        expect(dock.recording).toBe(false);
        expect(chip(shell).hidden).toBe(true);
        await backend.stop();
    });
});
