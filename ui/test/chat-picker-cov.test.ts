// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import type { AimChatPicker } from '../src/views/chat-picker.js';
import '../src/views/chat-picker.js';
import { flush } from './fake-transport.js';

/*
 * The new chat picker's address row (views/chat-picker.ts): tapped to take
 * the choice back from a row and tapped again to start, the lookup's
 * failure under it, a start asked for before the lookup answered, and Enter
 * on the sheet outside the field confirming.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';

async function picker() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    vi.spyOn(store.api, 'chatList').mockResolvedValue(CHATS);
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue([]);
    await store.refreshChats(ACC);
    const el = document.createElement('aim-chat-picker') as AimChatPicker;
    el.mode = 'new-chat';
    el.store = store;
    el.acc = ACC;
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const type = async (value: string) => {
        const input = root.querySelector<HTMLInputElement>('#new-chat-jid')!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    const address = () => root.querySelector<HTMLButtonElement>('.picker-address');
    const row = (jid: string) => root.querySelector<HTMLButtonElement>(`.picker-row:not(.picker-address)[data-jid="${jid}"]`)!;
    const action = () => root.querySelector<HTMLButtonElement>('.picker-action')!;
    const open = vi.spyOn(store, 'openChat').mockResolvedValue();
    let closed = 0;
    el.addEventListener('close', () => closed++);
    return { store, el, root, type, address, row, action, open, closed: () => closed };
}

const settle = async (el: AimChatPicker) => {
    for (let i = 0; i < 4; i++) await flush();
    await el.updateComplete;
};

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the new chat picker, by address', () => {
    it('takes the choice back from a row on a tap of the address, and starts the chat on a second tap', async () => {
        const p = await picker();
        await p.type(MIRA);
        p.row(MIRA).click();
        await p.el.updateComplete;
        expect(p.address()!.getAttribute('aria-pressed')).toBe('false');
        p.address()!.click();
        await p.el.updateComplete;
        expect(p.address()!.getAttribute('aria-pressed')).toBe('true');
        expect(p.open).not.toHaveBeenCalled();
        p.address()!.click();
        await settle(p.el);
        expect(p.open).toHaveBeenCalledWith(MIRA, ACC);
        expect(p.closed()).toBe(1);
    });

    it("says what went wrong under an address nothing could resolve, and a tap on it then starts nothing", async () => {
        const p = await picker();
        const request = vi.spyOn(p.store.backend, 'request').mockImplementation(async (m: string, f: string) => {
            if (m === 'gateway' && f === 'resolve') throw new Error('the gateway is down');
            return null as never;
        });
        await p.type('+372 5550 1234');
        expect(p.el.resolver!.state.busy).toBe(true);
        // Start is not offered without an answer; the chosen address tapped again asks at once and waits.
        expect(p.action().disabled).toBe(true);
        p.address()!.click();
        await settle(p.el);
        expect(request.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'resolve')).toHaveLength(1);
        const verdict = p.root.querySelector('.picker-address .resolution')!;
        expect(verdict.classList.contains('bad')).toBe(true);
        expect(verdict.textContent).toContain('the gateway is down');
        expect(p.open).not.toHaveBeenCalled();
        expect(p.closed()).toBe(0);
        expect(p.action().disabled).toBe(true);
    });

    it('starts the chat once a start asked for before the lookup answered gets its answer', async () => {
        const p = await picker();
        let answer: (v: unknown) => void = () => {};
        vi.spyOn(p.store.backend, 'request').mockImplementation((m: string, f: string) => {
            if (m === 'gateway' && f === 'resolve') return new Promise((r) => (answer = r)) as never;
            return Promise.resolve(null as never);
        });
        await p.type('+372 5550 1234');
        p.address()!.click();
        await p.el.updateComplete;
        // A second tap while it waits does nothing more.
        p.address()!.click();
        answer({ kind: 'sip', jid: '+37255501234@sip.another.im', gateway: 'sip.another.im', label: '+372 5550 1234', ok: 1 });
        await settle(p.el);
        expect(p.open).toHaveBeenCalledTimes(1);
        expect(p.open.mock.calls[0]![0]).toBe('+37255501234@sip.another.im');
        expect(p.closed()).toBe(1);
    });

    it('confirms on Enter pressed on the sheet outside the field, but not on a row button', async () => {
        const p = await picker();
        await settle(p.el);
        p.row(MIRA).click();
        await p.el.updateComplete;
        // Enter on a button is that button's own (it toggles itself).
        p.row(MIRA).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
        expect(p.open).not.toHaveBeenCalled();
        // Another key on the list is nothing.
        const list = p.root.querySelector('.picker-list')!;
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, composed: true, cancelable: true }));
        expect(p.open).not.toHaveBeenCalled();
        const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true });
        list.dispatchEvent(enter);
        expect(enter.defaultPrevented).toBe(true);
        expect(p.open).toHaveBeenCalledWith(MIRA, ACC);
        expect(p.closed()).toBe(1);
    });
});
