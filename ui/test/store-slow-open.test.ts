// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { Store } from '../src/state/store.js';
import type { InboundFrame } from '../src/protocol/frames.js';
import { FakeTransport } from './fake-transport.js';
import { answerLists, chatRow } from './seeded-store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { STILL_WORKING_MS } from '../src/views/storage-gate.js';
import { mockTrayShell, useTrayShell } from '../src/state/tray.js';

/** A fake transport whose backend can go away (the worker's `fatal`, the shell's process gone). */
class DyingTransport extends FakeTransport {
    #onClosed: ((reason: string) => void) | undefined;

    override async start(onFrame: (f: InboundFrame) => void, onClosed?: (reason: string) => void) {
        this.#onClosed = onClosed;
        await super.start(onFrame);
    }

    die(reason: string) {
        this.#onClosed?.(reason);
    }
}

/*
 * A store whose open takes minutes (libtacky rebuilding its indexes after
 * an update, a big store on a slow disk): libtacky answers neither the
 * first `storage status` nor a `storage unlock` before every account's
 * store is open. The page waits for both, with the backend's own 30 s
 * clock in force for everything else, and says after two minutes that it
 * is still working.
 */

const ACC = 'ann@another.im';
const MINUTES = 5 * 60_000;

async function slowStore() {
    vi.useFakeTimers();
    const transport = new DyingTransport();
    // The real clock: every request but the store's open is given up after 30 s.
    const backend = new Backend(transport);
    await backend.start();
    const store = new Store(backend);
    return { transport, backend, store };
}

/** The words after the store is open, answered as they come. */
async function load(transport: FakeTransport, rows = [chatRow({ jid: 'bob@x', acc: ACC })]) {
    await vi.advanceTimersByTimeAsync(1);
    transport.answerSettings();
    await vi.advanceTimersByTimeAsync(1);
    transport.answer('audio', 'engine', 'native');
    await vi.advanceTimersByTimeAsync(1);
    transport.answer('account', 'list', [ACC]);
    await vi.advanceTimersByTimeAsync(1);
    answerLists(transport, { [ACC]: rows });
    transport.answer('roster', 'get', []);
    await vi.advanceTimersByTimeAsync(1);
    transport.answer('calls', 'list', []);
    await vi.advanceTimersByTimeAsync(1);
}

/** A request asked now, as "" when answered or its error's words. */
const outcome = (p: Promise<unknown>) =>
    p.then(
        () => '',
        (err: unknown) => String(err),
    );

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('a slow open of the store', () => {
    it('waits minutes for the first storage.status, and opens as ever', async () => {
        const { transport, store } = await slowStore();
        const begun = store.begin();
        await vi.advanceTimersByTimeAsync(MINUTES);
        expect(store.state.fatal).toBe('');
        expect(store.state.storageBlocked).toBe(true);
        transport.answer('storage', 'status', 'plaintext');
        await vi.advanceTimersByTimeAsync(1);
        expect(store.state.storageBlocked).toBe(false);
        await load(transport);
        await begun;
        expect(store.state).toMatchObject({ fatal: '', accounts: [ACC], chatsListed: [ACC] });
        expect(store.state.chats.map((c) => c.jid)).toEqual(['bob@x']);
        // What is asked from now on has the backend's clock.
        const late = outcome(store.api.accountList());
        await vi.advanceTimersByTimeAsync(Backend.DEFAULT_TIMEOUT_MS + 1);
        expect(await late).toMatch(/must answer every token/);
    });

    it('waits minutes for an unlock and the status after it, then loads', async () => {
        const { transport, store } = await slowStore();
        const begun = store.begin();
        transport.answer('storage', 'status', 'locked');
        await begun;
        expect(store.state).toMatchObject({ storageBlocked: true, storageStatus: 'locked', fatal: '' });
        // This device's key, as the desktop's start sends it.
        const unlocked = outcome(store.api.storageUnlockWithKey('a2V5'));
        await vi.advanceTimersByTimeAsync(MINUTES);
        transport.answer('storage', 'unlock', true);
        expect(await unlocked).toBe('');
        const rechecked = store.recheckStorage();
        await vi.advanceTimersByTimeAsync(MINUTES);
        transport.answer('storage', 'status', 'unlocked');
        await load(transport);
        await rechecked;
        expect(store.state).toMatchObject({ storageBlocked: false, fatal: '', accounts: [ACC], chatsListed: [ACC] });
    });

    it('shows an error reply to the status at once', async () => {
        const { transport, store } = await slowStore();
        const begun = store.begin();
        await vi.advanceTimersByTimeAsync(MINUTES);
        transport.fail('storage', 'status', 'store is corrupt');
        await begun;
        expect(store.state.fatal).toMatch(/storage.status did not answer: .*store is corrupt/);
    });

    it('shows the error when the backend goes away while the store opens', async () => {
        const { transport, store } = await slowStore();
        const begun = store.begin();
        await vi.advanceTimersByTimeAsync(MINUTES);
        transport.die('wasm trap');
        await begun;
        expect(store.state.fatal).toMatch(/storage.status did not answer: .*wasm trap/);
    });

    it('shows the error after the open bound when the backend never answers the status', async () => {
        const { store } = await slowStore();
        const begun = store.begin();
        await vi.advanceTimersByTimeAsync(Backend.OPEN_TIMEOUT_MS - 1);
        expect(store.state.fatal).toBe('');
        await vi.advanceTimersByTimeAsync(2);
        await begun;
        expect(store.state.fatal).toMatch(/storage.status did not answer: .*must answer every token/);
    });

    // ann's review of #163: half an hour of "Loading…" needs a way out.
    it('says it is still working after two minutes, with Quit where the app can, and no longer once the status answered', async () => {
        const quit = vi.fn(() => Promise.resolve());
        const { transport, store } = await slowStore();
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        void store.begin();
        const gate = () => shell.shadowRoot!.querySelector('aim-storage-gate')?.shadowRoot;
        const still = () => gate()?.querySelector('.still-working') ?? null;
        await vi.advanceTimersByTimeAsync(STILL_WORKING_MS - 1000);
        expect(still()).toBeNull();
        // No tray, no Quit: a browser's tab and a phone's app are closed by their own means.
        await vi.advanceTimersByTimeAsync(2000);
        expect(still()?.textContent).toBe('Still working. This can take several minutes.');
        expect(gate()!.querySelector('button.quit')).toBeNull();
        useTrayShell(() => ({ ...mockTrayShell(true), quit }));
        try {
            transport.event('storage', 'Upgrading', { acc: ACC });
            await vi.advanceTimersByTimeAsync(1);
            expect(still()).not.toBeNull();
            gate()!.querySelector<HTMLButtonElement>('button.quit')!.click();
            expect(quit).toHaveBeenCalledOnce();
            transport.event('storage', 'Upgraded', { acc: ACC });
            transport.answer('storage', 'status', 'locked');
            await vi.advanceTimersByTimeAsync(1);
            expect(still()).toBeNull();
        } finally {
            useTrayShell(null);
        }
    });
});
