// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT, HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { appLock } from '../src/state/app-lock.js';
import { chatSearch } from '../src/state/chat-search.js';
import { drafts } from '../src/state/drafts.js';
import { AimAppShell } from '../src/views/app-shell.js';
import '../src/views/features.js';

/*
 * Esc closes the open chat (#25: "close open chat on esc"): the right side
 * goes back to the start screen's empty pane and no row is picked. What is
 * over the chat -- a menu, a sheet, the search bar, a reply or an edit in
 * the field -- takes the key first, the chat only the next one. The draft
 * stays and is published, as on a switch to another chat.
 */

const PAVEL = 'pavel@another.im';

async function boot() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await backend.start();
    await store.begin();
    // The window's keys wait for the lock to be read (`#behindLock`).
    for (let i = 0; i < 50 && !appLock(store).known; i++) await wait(5);
    await store.openChat(PAVEL);
    await shell.updateComplete;
    return { backend, store, shell };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Esc where the focus fell to the body, as the window gets it. */
async function esc(shell: AimAppShell) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
    await wait(0);
    await shell.updateComplete;
}

const list = (shell: AimAppShell) => shell.shadowRoot!.querySelector('aim-chat-list')!;
const view = (shell: AimAppShell) => shell.shadowRoot!.querySelector('aim-chat-view')!;

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('Esc on an open chat', () => {
    it('closes it: the empty pane of the start screen, no row picked', async () => {
        const { backend, store, shell } = await boot();
        expect(HISTORY[PAVEL]?.length).toBeGreaterThan(0);
        expect(list(shell).selected).toBe(PAVEL);
        await esc(shell);
        expect(store.state.openChat).toBe('');
        expect(list(shell).selected).toBe('');
        await view(shell).updateComplete;
        expect(view(shell).shadowRoot!.querySelector('.blank')?.textContent).toContain('Pick a conversation to start reading.');
        // Nothing left to close: the key goes by.
        await esc(shell);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('keeps the draft and publishes it, as a switch to another chat does', async () => {
        const { backend, store, shell } = await boot();
        const published = vi.spyOn(store.api, 'chatDraft');
        drafts(store).setText(ACCOUNT, PAVEL, 'half a thought');
        await esc(shell);
        expect(store.state.openChat).toBe('');
        expect(drafts(store).get(ACCOUNT, PAVEL).text).toBe('half a thought');
        expect(published).toHaveBeenCalledWith(ACCOUNT, PAVEL, 'half a thought');
        await store.openChat(PAVEL);
        expect(drafts(store).get(ACCOUNT, PAVEL).text).toBe('half a thought');
        await backend.stop();
    });

    it('closes a menu first, the chat on the next press', async () => {
        const { backend, store, shell } = await boot();
        store.ui.menu({ x: 1, y: 1, items: [{ label: 'Item', run: () => undefined }] });
        await esc(shell);
        expect(store.ui.state.menu).toBeNull();
        expect(store.state.openChat).toBe(PAVEL);
        await esc(shell);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('closes a sheet first, the chat on the next press', async () => {
        const { backend, store, shell } = await boot();
        store.ui.open('preferences');
        await esc(shell);
        expect(store.ui.state.sheets).toEqual([]);
        expect(store.state.openChat).toBe(PAVEL);
        await esc(shell);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it("closes the chat's search bar first", async () => {
        const { backend, store, shell } = await boot();
        chatSearch(store).open();
        await esc(shell);
        expect(chatSearch(store).state.open).toBe(false);
        expect(store.state.openChat).toBe(PAVEL);
        await esc(shell);
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('drops a reply, then an edit, waiting in the field before the chat, and keeps the words', async () => {
        const { backend, store, shell } = await boot();
        const message = HISTORY[PAVEL]!.at(-1)!;
        drafts(store).setText(ACCOUNT, PAVEL, 'my answer');
        drafts(store).replyTo(ACCOUNT, PAVEL, message);
        await esc(shell);
        expect(drafts(store).get(ACCOUNT, PAVEL).reply).toBeNull();
        expect(store.state.openChat).toBe(PAVEL);
        drafts(store).edit(ACCOUNT, PAVEL, { ...message, is_outgoing: true });
        await esc(shell);
        expect(drafts(store).get(ACCOUNT, PAVEL).editing).toBe(0);
        expect(drafts(store).get(ACCOUNT, PAVEL).text).toBe('my answer');
        expect(store.state.openChat).toBe(PAVEL);
        await esc(shell);
        expect(store.state.openChat).toBe('');
        expect(drafts(store).get(ACCOUNT, PAVEL).text).toBe('my answer');
        await backend.stop();
    });

    it('leaves a key another part of the page took alone', async () => {
        const { backend, store } = await boot();
        const taken = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true });
        taken.preventDefault();
        document.body.dispatchEvent(taken);
        await wait(0);
        expect(store.state.openChat).toBe(PAVEL);
        await backend.stop();
    });
});
