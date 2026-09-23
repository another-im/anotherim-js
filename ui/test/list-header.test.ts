// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The conversations header: "Chats", the account, and its badge with the
 * connection's dot -- ConversationsPage.qml's accountStatusBadge.
 */
describe('the chat list header', () => {
    async function mounted() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = 'ann@another.im';
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el };
    }

    it('names the account under "Chats"', async () => {
        const { el } = await mounted();
        const heading = el.shadowRoot!.querySelector('.heading')!;
        expect(heading.querySelector('strong')!.textContent).toBe('Chats');
        expect(heading.querySelector('span')!.textContent).toBe('ann@another.im');
        el.remove();
    });

    it('turns its dot good once the account is connected', async () => {
        const { transport, el } = await mounted();
        // Nothing is claimed until the enabled set is known (`statusKnown`).
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.badge-btn .state')!.classList.contains('state--good')).toBe(true);
        el.remove();
    });

    it("opens the account's menu from the badge", async () => {
        const { store, el } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.badge-btn')!.click();
        expect(store.ui.state.menu?.title).toBe('ann@another.im');
        el.remove();
    });

    it('draws no header line without an account', async () => {
        const { el } = await mounted();
        el.acc = '';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.title')).toBeNull();
        el.remove();
    });
});
