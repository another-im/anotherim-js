// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { installShellBack, resetBackHandled } from '../src/state/shell.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/chat-actions.js';

/*
 * Issue #233: the Android back gesture from an open thread went to the
 * chat list. The thread is a level of its own: chat list -> chat ->
 * thread, and a step back (the gesture, Esc) closes the thread first and
 * leaves the chat open, at any width.
 */

const MIRA = 'mira@another.im';
type Back = () => boolean;
const back = () => (globalThis as { __anotherBack?: Back }).__anotherBack!;

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    store.settings.set(USE_THREADS, '1');
    await store.openChat(MIRA);
    return { backend, store };
}

function width(phone: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: phone && q.includes('720'), media: q }));
}

afterEach(() => {
    vi.unstubAllGlobals();
    resetBackHandled();
    delete (globalThis as { __anotherBack?: Back }).__anotherBack;
});

describe('a step back from an open thread', () => {
    it.each([
        ['phone', true],
        ['wide', false],
    ])('closes the thread and keeps the chat (%s)', async (_name, phone) => {
        width(phone);
        const { backend, store } = await onMock();
        installShellBack(store);
        threads(store).openPane('oid-thread', '', null);
        expect(threads(store).pane).not.toBeNull();
        expect(back()()).toBe(true);
        expect(threads(store).pane).toBeNull();
        expect(store.state.openChat).toBe(MIRA);
        if (phone) {
            // The second back is the chat's own: to the list.
            expect(back()()).toBe(true);
            expect(store.state.openChat).toBe('');
        }
        await backend.stop();
    });

    it('Esc closes the thread before the chat', async () => {
        const { backend, store } = await onMock();
        threads(store).openPane('oid-thread', '', null);
        const esc = () => dispatchShortcut(new KeyboardEvent('keydown', { key: 'Escape' }), store);
        expect(esc()).toBe(true);
        expect(threads(store).pane).toBeNull();
        expect(store.state.openChat).toBe(MIRA);
        expect(esc()).toBe(true);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });
});
