// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT, HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { AimChatView } from '../src/views/chat-view.js';
import { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/features.js';
import { WAIT, bootLanded } from './timing.js';

/*
 * The chat already open, picked again (the user, 2026-11-08: "anotherim-js
 * redraws active chat even if we click to already selected chat"): its own
 * row in the list, a notification, a link. Nothing is read again, the
 * window keeps its rows, and neither the chat pane nor a message row is
 * drawn again.
 */

const PAVEL = 'pavel@another.im';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function boot() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    const echoed = bootLanded(backend, ACCOUNT);
    await backend.start();
    await store.begin();
    await store.openChat(PAVEL);
    // Everything the mock's boot sends of itself landed too: one after this would patch the store while a test counts.
    await vi.waitFor(() => {
        expect(store.state.connState[ACCOUNT]).toBe('connected');
        expect(store.history.state.messages.length).toBe(HISTORY[PAVEL]!.length);
        expect(echoed()).toBe(true);
    }, WAIT);
    await settle(shell);
    return { backend, store, shell };
}

async function settle(shell: AimAppShell) {
    for (let i = 0; i < 5; i++) {
        await wait(0);
        await shell.updateComplete;
        const v = view(shell);
        if (v) await v.updateComplete;
    }
}

const view = (shell: AimAppShell) => shell.shadowRoot!.querySelector<AimChatView>('aim-chat-view')!;
const row = (shell: AimAppShell, jid: string) =>
    shell.shadowRoot!.querySelector('aim-chat-list')!.shadowRoot!.querySelector<HTMLButtonElement>(`li[data-jid="${jid}"] button.row`)!;

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the open chat picked again', () => {
    it("by its row: no history read, no state patched, the chat pane and its rows not redrawn", async () => {
        const { backend, store, shell } = await boot();
        const rowsBefore = [...view(shell).shadowRoot!.querySelectorAll('aim-message-row')];
        expect(rowsBefore.length).toBeGreaterThan(0);
        const opens = vi.spyOn(store.history, 'open');
        const patched = vi.fn();
        const off = store.subscribe(patched);
        const panes = vi.spyOn(AimChatView.prototype as unknown as { updated: () => void }, 'updated');
        const rows = vi.spyOn(AimMessageRow.prototype as unknown as { updated: () => void }, 'updated');
        const reads = vi.spyOn(store.api, 'messageHistory');
        row(shell, PAVEL).click();
        await settle(shell);
        await store.openChat(PAVEL, ACCOUNT);
        await settle(shell);
        off();
        expect(opens).not.toHaveBeenCalled();
        expect(reads).not.toHaveBeenCalled();
        expect(patched).not.toHaveBeenCalled();
        expect(panes).not.toHaveBeenCalled();
        expect(rows).not.toHaveBeenCalled();
        // The very rows drawn before, not a second set.
        expect([...view(shell).shadowRoot!.querySelectorAll('aim-message-row')]).toEqual(rowsBefore);
        expect(store.history.state.messages.length).toBe(HISTORY[PAVEL]!.length);
        await backend.stop();
    });

    it('twice in a row while its first page is out: one read, both resolve when it lands', async () => {
        const { backend, store } = await boot();
        await store.openChat('');
        const reads = vi.spyOn(store.api, 'messageHistory');
        const a = store.openChat(PAVEL, ACCOUNT);
        const b = store.openChat(PAVEL, ACCOUNT);
        await Promise.all([a, b]);
        expect(reads).toHaveBeenCalledOnce();
        expect(store.history.state.messages.length).toBe(HISTORY[PAVEL]!.length);
        await backend.stop();
    });

    it('off the tail after a jump: back to the newest page, as the arrow goes', async () => {
        const { backend, store, shell } = await boot();
        const v = view(shell) as unknown as { hist: { atTail: boolean } };
        v.hist = { ...v.hist, atTail: false };
        const back = vi.spyOn(store.history, 'resetToBottom').mockImplementation(() => {});
        const opens = vi.spyOn(store.history, 'open');
        await store.openChat(PAVEL, ACCOUNT);
        expect(back).toHaveBeenCalledOnce();
        expect(opens).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('reads again a window whose opening page failed', async () => {
        const { backend, store } = await boot();
        vi.spyOn(store.history, 'state', 'get').mockReturnValue({ ...store.history.state, loadError: 'Could not load' });
        const opens = vi.spyOn(store.history, 'open').mockResolvedValue();
        await store.openChat(PAVEL, ACCOUNT);
        expect(opens).toHaveBeenCalledOnce();
        await backend.stop();
    });

    it('at phone width: the row tapped from the list shows the chat pane, and a second tap keeps it', async () => {
        const { backend, store, shell } = await boot();
        store.closeChat();
        await settle(shell);
        expect(shell.dataset.pane).toBe('list');
        row(shell, PAVEL).click();
        await vi.waitFor(() => expect(shell.dataset.pane).toBe('chat'), WAIT);
        await settle(shell);
        const opens = vi.spyOn(store.history, 'open');
        row(shell, PAVEL).click();
        await settle(shell);
        expect(shell.dataset.pane).toBe('chat');
        expect(store.state.openChat).toBe(PAVEL);
        expect(opens).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('tells the reopen ears, and a chat of the other spelling or another one is opened as ever', async () => {
        const { backend, store } = await boot();
        const heard: string[] = [];
        store.onReopened((acc, jid) => heard.push(`${acc} ${jid}`));
        const opens = vi.spyOn(store.history, 'open');
        await store.openChat('Pavel@Another.IM');
        expect(heard).toEqual([`${ACCOUNT} ${PAVEL}`]);
        expect(opens).not.toHaveBeenCalled();
        const other = store.state.chats.find((c) => c.jid !== PAVEL && !c.groupchat)!;
        await store.openChat(other.jid);
        expect(opens).toHaveBeenCalledOnce();
        expect(heard.length).toBe(1);
        await backend.stop();
    });
});
