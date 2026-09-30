import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { installNetworkWatch, installShellBack, installShellLiveness } from '../src/state/shell.js';
import { chatSearch } from '../src/state/chat-search.js';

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
    it('poke the session on resume, on a network change, and flip CSI', async () => {
        const store = await onMock();
        const sent: Array<[string, string, unknown]> = [];
        vi.spyOn(store.backend, 'notify').mockImplementation((m, n, a) => void sent.push([m, n, a]));
        installShellLiveness(store);
        const g = globalThis as {
            __anotherResumed?: (online?: boolean) => void;
            __anotherPaused?: () => void;
            __anotherNetworkChanged?: () => void;
            __anotherNetwork?: (online: boolean) => void;
        };
        g.__anotherNetworkChanged!();
        g.__anotherResumed!();
        g.__anotherPaused!();
        expect(sent).toEqual([
            ['conn', 'network_changed', {}],
            ['conn', 'network_changed', {}],
            ['conn', 'set_active', { active: 1 }],
            ['conn', 'set_active', { active: 0 }],
        ]);
        // The shell that knows says so (LIVENESS §9): the network gone is
        // the word alone, the network back is the word and a poke, and a
        // resume that carries the flag says it before poking.
        sent.length = 0;
        g.__anotherNetwork!(false);
        g.__anotherNetwork!(true);
        g.__anotherResumed!(false);
        expect(sent).toEqual([
            ['conn', 'set_online', { online: 0 }],
            ['conn', 'set_online', { online: 1 }],
            ['conn', 'network_changed', {}],
            ['conn', 'set_online', { online: 0 }],
            ['conn', 'network_changed', {}],
            ['conn', 'set_active', { active: 1 }],
        ]);
        delete g.__anotherResumed;
        delete g.__anotherPaused;
        delete g.__anotherNetworkChanged;
        delete g.__anotherNetwork;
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
