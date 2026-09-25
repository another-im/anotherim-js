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

    it('starts a new chat from the pencil and from the floating button, in the picker', async () => {
        const { store, el } = await mounted();
        const compose = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .compose')!;
        expect(compose.getAttribute('title')).toBe('New chat');
        expect(compose.querySelector('svg')!.getAttribute('data-icon')).toBe('edit');
        compose.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['new-chat', { acc: 'ann@another.im' }]]);
        store.ui.closeAll();
        const fab = el.shadowRoot!.querySelector<HTMLButtonElement>('.fab')!;
        expect(fab.getAttribute('title')).toBe('New chat');
        fab.click();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['new-chat']);
        el.remove();
    });

    it('leads the search field with the glass, and no New chat without an account', async () => {
        const { el } = await mounted();
        const box = el.shadowRoot!.querySelector('.search-box')!;
        expect(box.querySelector('svg')!.getAttribute('data-icon')).toBe('search');
        expect(box.querySelector('#chat-filter')!.getAttribute('placeholder')).toBe('Search');
        el.acc = '';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.compose')).toBeNull();
        expect(el.shadowRoot!.querySelector('.fab')).toBeNull();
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
