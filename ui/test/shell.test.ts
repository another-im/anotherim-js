import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { CSI_HIDDEN_MS, CSI_UNFOCUSED_MS, backAtRoot, installCsiWatch, installNetworkWatch, installShellBack, installShellLiveness, onDismissLayer, pageWatchesNetwork, resetBackHandled } from '../src/state/shell.js';
import { certificates } from '../src/state/certificates.js';
import { chatSearch } from '../src/state/chat-search.js';
import { selection } from '../src/state/selection.js';

/*
 * The Android shell's back gesture, answered by the page (`state/shell.ts`):
 * one layer at a time, outermost first, and false when there is nothing to
 * go back from -- that is when MainActivity backgrounds the app.
 */
const PAVEL = 'pavel@another.im';

type Back = () => boolean;
const back = () => (globalThis as { __anotherBack?: Back }).__anotherBack!;

/** A phone, or a desktop: what `(max-width: 720px)` answers. */
function width(narrow: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: narrow && q.includes('720'), media: q }));
}

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    installShellBack(store);
    return store;
}

afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as { __anotherBack?: Back }).__anotherBack;
});

describe("the shell back gesture's owner (android-14: predictive back at the root)", () => {
    afterEach(() => resetBackHandled());

    async function withShell() {
        const said: boolean[] = [];
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}', setBackHandled: (h: boolean) => void said.push(h) });
        width(true);
        const store = await onMock();
        return { store, said };
    }

    it('says the list is the root, and that anything open or floating is the page\'s', async () => {
        const { store, said } = await withShell();
        expect(said).toEqual([false]);
        await store.openChat(PAVEL);
        expect(said.at(-1)).toBe(true);
        // The back gesture closes the chat: the root again, said at once.
        expect(back()()).toBe(true);
        expect(said.at(-1)).toBe(false);
        store.ui.open('preferences');
        expect(said.at(-1)).toBe(true);
        store.ui.close();
        expect(said.at(-1)).toBe(false);
        store.ui.menu({ x: 0, y: 0, items: [{ label: 'One', run: () => {} }] });
        expect(said.at(-1)).toBe(true);
        store.ui.closeMenu();
        expect(said.at(-1)).toBe(false);
        // Only a change goes over the bridge.
        const n = said.length;
        store.ui.toast('hello');
        expect(said).toHaveLength(n);
    });

    it('counts a layer that may be open, and one that cannot say, as open', async () => {
        const { store } = await withShell();
        expect(backAtRoot(store)).toBe(true);
        let open = true;
        const off = onDismissLayer(() => false, () => open);
        expect(backAtRoot(store)).toBe(false);
        open = false;
        expect(backAtRoot(store)).toBe(true);
        off();
        const offUnsaid = onDismissLayer(() => false);
        expect(backAtRoot(store)).toBe(false);
        offUnsaid();
        expect(certificates(store).pending).toBeNull();
        store.ui.shellModal = true;
        expect(backAtRoot(store)).toBe(false);
        store.ui.shellModal = false;
    });

    it('says nothing to a shell without setBackHandled', async () => {
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}' });
        width(true);
        const store = await onMock();
        await store.openChat(PAVEL);
        expect(back()()).toBe(true);
    });
});

describe('the shell back gesture', () => {
    it('has nothing to leave on the list, so the shell backgrounds the app', async () => {
        width(true);
        await onMock();
        expect(back()()).toBe(false);
    });

    it('closes the open chat at phone width, and not on a desktop', async () => {
        width(true);
        const store = await onMock();
        await store.openChat(PAVEL);
        expect(store.state.openChat).toBe(PAVEL);
        expect(back()()).toBe(true);
        expect(store.state.openChat).toBe('');
        expect(back()()).toBe(false);

        width(false);
        await store.openChat(PAVEL);
        expect(back()()).toBe(false);
        expect(store.state.openChat).toBe(PAVEL);
    });

    it('clears picked messages before it closes the search over them', async () => {
        width(false);
        const store = await onMock();
        await store.openChat(PAVEL);
        chatSearch(store).open();
        selection(store).toggle(store.state.messages[0]!);
        expect(back()()).toBe(true);
        expect(selection(store).count).toBe(0);
        expect(chatSearch(store).state.open).toBe(true);
        expect(back()()).toBe(true);
        expect(chatSearch(store).state.open).toBe(false);
        expect(store.state.openChat).toBe(PAVEL);
    });

    it('takes the layers down one at a time: menu, dialog, sheet, search, then the chat', async () => {
        width(true);
        const store = await onMock();
        await store.openChat(PAVEL);
        chatSearch(store).open();
        store.ui.open('preferences');
        const confirmed = store.ui.confirm({ title: 'Sure?' });
        store.ui.menu({ x: 0, y: 0, items: [{ label: 'One', run: () => {} }] });

        expect(store.ui.state.menu).not.toBeNull();
        expect(back()()).toBe(true);
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.dialog).not.toBeNull();

        expect(back()()).toBe(true);
        expect(store.ui.state.dialog).toBeNull();
        await expect(confirmed).resolves.toBe(false);
        expect(store.ui.state.sheets).toHaveLength(1);

        expect(back()()).toBe(true);
        expect(store.ui.state.sheets).toHaveLength(0);
        expect(chatSearch(store).state.open).toBe(true);

        expect(back()()).toBe(true);
        expect(chatSearch(store).state.open).toBe(false);
        expect(store.state.openChat).toBe(PAVEL);

        expect(back()()).toBe(true);
        expect(store.state.openChat).toBe('');
        expect(back()()).toBe(false);
    });
});

describe('the shell liveness pokes', () => {
    it('poke the session on resume and flip CSI', async () => {
        const store = await onMock();
        const sent: Array<[string, string, unknown]> = [];
        vi.spyOn(store.backend, 'notify').mockImplementation((m, n, a) => void sent.push([m, n, a]));
        installShellLiveness(store);
        const g = globalThis as {
            __anotherResumed?: (online?: boolean) => void;
            __anotherPaused?: () => void;
        };
        g.__anotherResumed!();
        g.__anotherPaused!();
        expect(sent).toEqual([
            ['conn', 'network_changed', {}],
            ['conn', 'set_active', { active: 1 }],
            ['conn', 'set_active', { active: 0 }],
        ]);
        // A resume that carries the network flag (LIVENESS §9) says it
        // before poking.
        sent.length = 0;
        g.__anotherResumed!(false);
        expect(sent).toEqual([
            ['conn', 'set_online', { online: 0 }],
            ['conn', 'network_changed', {}],
            ['conn', 'set_active', { active: 1 }],
        ]);
        delete g.__anotherResumed;
        delete g.__anotherPaused;
    });

    it("report the page engine's own online and offline events, and an offline start", async () => {
        const store = await onMock();
        const sent: Array<[string, string, unknown]> = [];
        vi.spyOn(store.backend, 'notify').mockImplementation((m, n, a) => void sent.push([m, n, a]));
        const handlers = new Map<string, () => void>();
        const win = {
            addEventListener: (name: string, fn: EventListenerOrEventListenerObject) => void handlers.set(name, fn as () => void),
            navigator: { onLine: false },
        };
        installNetworkWatch(store, win);
        expect(sent).toEqual([['conn', 'set_online', { online: 0 }]]);
        sent.length = 0;
        handlers.get('online')!();
        handlers.get('offline')!();
        expect(sent).toEqual([
            ['conn', 'set_online', { online: 1 }],
            ['conn', 'network_changed', {}],
            ['conn', 'set_online', { online: 0 }],
        ]);
        // A start that says online says nothing: online is where the sessions begin.
        sent.length = 0;
        installNetworkWatch(store, { addEventListener: () => {}, navigator: { onLine: true } });
        expect(sent).toEqual([]);
    });
});

describe("the page's network word beside the Android shell's (one sender, the round of 2026-11-03)", () => {
    it('is said only where no shell watches the network itself', () => {
        // A browser, the desktop: no Android shell, the page says it.
        expect(pageWatchesNetwork(null)).toBe(true);
        // An older shell without the method, or one whose callback could not be registered.
        expect(pageWatchesNetwork({})).toBe(true);
        expect(pageWatchesNetwork({ networkWatched: () => false })).toBe(true);
        // NetworkWatch.kt says set_online itself: the WebView's word would be a second, late one.
        expect(pageWatchesNetwork({ networkWatched: () => true })).toBe(false);
        // A bridge that throws, or answers what the smoke's proxy answers (''): the page's word, as before.
        expect(pageWatchesNetwork({ networkWatched: () => { throw new Error('gone'); } })).toBe(true);
        expect(pageWatchesNetwork({ networkWatched: (() => '') as unknown as () => boolean })).toBe(true);
    });
});

describe('the shell hooks before the backend is up', () => {
    it('never throw: what they say waits and goes out once it starts', async () => {
        const transport = { sent: [] as unknown[], start: async () => {}, send(f: unknown) { this.sent.push(f); }, stop: async () => {} };
        const backend = new Backend(transport as never);
        const store = new Store(backend);
        installShellLiveness(store);
        const g = globalThis as { __anotherResumed?: (online?: boolean) => void; __anotherPaused?: () => void };
        expect(() => g.__anotherResumed!(false)).not.toThrow();
        expect(() => g.__anotherPaused!()).not.toThrow();
        expect(transport.sent).toEqual([]);
        await backend.start();
        expect(transport.sent).toEqual([
            ['conn', 'set_online', { online: 0 }],
            ['conn', 'network_changed', {}],
            ['conn', 'set_active', { active: 0 }],
        ]);
        // After a stop a notify throws, and the hooks still do not.
        await backend.stop();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(() => g.__anotherResumed!(true)).not.toThrow();
        expect(() => g.__anotherPaused!()).not.toThrow();
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
        delete g.__anotherResumed;
        delete g.__anotherPaused;
    });

    it('the network watch never throws out of an event handler', async () => {
        const backend = new Backend({ start: async () => {}, send() {}, stop: async () => {} } as never);
        const store = new Store(backend);
        await backend.start();
        await backend.stop();
        const handlers = new Map<string, () => void>();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(() =>
            installNetworkWatch(store, { addEventListener: (n: string, fn: EventListenerOrEventListenerObject) => void handlers.set(n, fn as () => void), navigator: { onLine: false } }),
        ).not.toThrow();
        expect(() => handlers.get('online')!()).not.toThrow();
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe('CSI from the page (browser and desktop)', () => {
    /** A document and a window under the test's hand, and a clock. */
    function world(desktop: boolean) {
        vi.useFakeTimers();
        const docHandlers = new Map<string, () => void>();
        const winHandlers = new Map<string, () => void>();
        const doc = {
            visibilityState: 'visible' as DocumentVisibilityState,
            focused: true,
            hasFocus() {
                return this.focused;
            },
            addEventListener: (n: string, fn: EventListenerOrEventListenerObject) => void docHandlers.set(n, fn as () => void),
            removeEventListener: (n: string) => void docHandlers.delete(n),
        };
        const win = {
            addEventListener: (n: string, fn: EventListenerOrEventListenerObject) => void winHandlers.set(n, fn as () => void),
            removeEventListener: (n: string) => void winHandlers.delete(n),
        };
        const env = { doc, win, desktop, now: () => Date.now() };
        const hide = (hidden: boolean) => {
            doc.visibilityState = hidden ? 'hidden' : 'visible';
            docHandlers.get('visibilitychange')?.();
        };
        const focus = (on: boolean) => {
            doc.focused = on;
            winHandlers.get(on ? 'focus' : 'blur')?.();
            vi.advanceTimersByTime(0);
        };
        return { env, doc, hide, focus, docHandlers, winHandlers };
    }

    afterEach(() => vi.useRealTimers());

    async function sent() {
        const store = await onMock();
        const out: Array<[string, string, unknown]> = [];
        vi.spyOn(store.backend, 'notify').mockImplementation((m, n, a) => void out.push([m, n, a]));
        return { store, out };
    }

    it('says inactive once the page has been hidden a while, active at once when it is back', async () => {
        const { store, out } = await sent();
        const w = world(false);
        const off = installCsiWatch(store, w.env);
        // Visible at the start: the sessions begin active, nothing to say.
        expect(out).toEqual([]);
        w.hide(true);
        vi.advanceTimersByTime(CSI_HIDDEN_MS - 1);
        expect(out).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(out).toEqual([['conn', 'set_active', { active: 0 }]]);
        // Hidden longer says nothing more.
        vi.advanceTimersByTime(CSI_HIDDEN_MS * 5);
        w.hide(false);
        expect(out).toEqual([
            ['conn', 'set_active', { active: 0 }],
            ['conn', 'set_active', { active: 1 }],
        ]);
        // A browser's focus does not count, only its visibility.
        expect(w.winHandlers.size).toBe(0);
        off();
        expect(w.docHandlers.size).toBe(0);
    });

    it('lets a quick switch away and back say nothing', async () => {
        const { store, out } = await sent();
        const w = world(false);
        installCsiWatch(store, w.env);
        w.hide(true);
        vi.advanceTimersByTime(3000);
        w.hide(false);
        vi.advanceTimersByTime(CSI_HIDDEN_MS * 2);
        // And the wait starts over on the next hide.
        w.hide(true);
        vi.advanceTimersByTime(CSI_HIDDEN_MS - 1000);
        expect(out).toEqual([]);
        vi.advanceTimersByTime(1000);
        expect(out).toEqual([['conn', 'set_active', { active: 0 }]]);
    });

    it('starts hidden as hidden', async () => {
        const { store, out } = await sent();
        const w = world(false);
        w.doc.visibilityState = 'hidden';
        installCsiWatch(store, w.env);
        vi.advanceTimersByTime(CSI_HIDDEN_MS);
        expect(out).toEqual([['conn', 'set_active', { active: 0 }]]);
    });

    it("on the desktop, follows the window's focus too, with a longer wait", async () => {
        const { store, out } = await sent();
        const w = world(true);
        installCsiWatch(store, w.env);
        w.focus(false);
        vi.advanceTimersByTime(CSI_HIDDEN_MS);
        // Unfocused but in sight: not yet.
        expect(out).toEqual([]);
        vi.advanceTimersByTime(CSI_UNFOCUSED_MS - CSI_HIDDEN_MS);
        expect(out).toEqual([['conn', 'set_active', { active: 0 }]]);
        w.focus(true);
        expect(out.at(-1)).toEqual(['conn', 'set_active', { active: 1 }]);

        // Unfocused, then minimised: the hidden wait, counted from the blur.
        out.length = 0;
        w.focus(false);
        vi.advanceTimersByTime(4000);
        w.hide(true);
        vi.advanceTimersByTime(CSI_HIDDEN_MS - 4000 - 1);
        expect(out).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(out).toEqual([['conn', 'set_active', { active: 0 }]]);
        // Shown again but not focused is still away; focused is back.
        w.hide(false);
        expect(out).toHaveLength(1);
        w.focus(true);
        expect(out.at(-1)).toEqual(['conn', 'set_active', { active: 1 }]);
    });
});
