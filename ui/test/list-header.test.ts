// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';
import { traffic } from '../src/state/traffic.js';
import { SHOW_TRAFFIC, preferences } from '../src/state/preferences.js';

/*
 * The conversations header, ChatListHeader.qml's: our avatar with the
 * connection's dot, our name over our presence (the connection's words
 * while the link is down), the burger and the pencil.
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

    it('names us, with the connection in words under the name until it is up', async () => {
        const { el } = await mounted();
        const heading = el.shadowRoot!.querySelector('.heading')!;
        expect(heading.querySelector('strong')!.textContent).toBe('ann');
        expect(heading.querySelector('.presence')!.textContent).toBe('checking…');
        el.remove();
    });

    it('says Online under the name once connected, and the status text when there is one', async () => {
        const { transport, el } = await mounted();
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.heading .presence')!.textContent).toBe('Online');
        transport.event('presence', 'Own', { acc: 'ann@another.im', show: 'dnd', status: 'In a meeting' });
        await flush();
        await el.updateComplete;
        const presence = el.shadowRoot!.querySelector('.heading .presence')!;
        expect(presence.textContent).toBe('In a meeting');
        expect(presence.classList.contains('presence--bad')).toBe(true);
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
        expect(el.shadowRoot!.querySelector('.me .state')!.classList.contains('state--good')).toBe(true);
        el.remove();
    });

    it("opens the account's menu from the name: add an account, then the account's own items", async () => {
        const { store, el } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        expect(store.ui.state.menu?.title).toBe('ann@another.im');
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        // Our presence comes first (the Qt header's tap), once connected.
        expect(labels[0]).toBe('Set status…');
        expect(labels[1]).toBe('Add an account…');
        expect(labels).toContain('Account details…');
        store.ui.state.menu!.items[0]!.run();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['presence']);
        // Running an item closed the menu; open it again for the next.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        let asked = 0;
        el.addEventListener('add-account', () => asked++);
        store.ui.state.menu!.items[1]!.run();
        expect(asked).toBe(1);
        el.remove();
    });

    it('opens the app menu from the burger beside the pencil', async () => {
        const { store, el } = await mounted();
        const burger = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .burger')!;
        expect(burger.nextElementSibling!.classList.contains('compose')).toBe(true);
        burger.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toContain('Preferences…');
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

describe('the traffic indicator', () => {
    async function connected() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = 'ann@another.im';
        document.body.appendChild(el);
        await el.updateComplete;
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        await el.updateComplete;
        return { transport, store, el };
    }

    it('asks conn traffic once connected, shows the counts right of the presence, lights the mark when they move, and stops when switched off', async () => {
        const { transport, store, el } = await connected();
        const acc = 'ann@another.im';
        expect(transport.calls('conn', 'traffic')[0]![0]).toEqual({ acc });
        expect(traffic(store).running(acc)).toBe(true);
        transport.answer('conn', 'traffic', { rx: 2048, tx: 100 });
        await flush();
        await el.updateComplete;
        const box = () => el.shadowRoot!.querySelector('.heading .traffic');
        expect(box()!.textContent!.replace(/\s+/g, ' ')).toContain('\u2193 2.0 KB');
        expect(box()!.textContent!.replace(/\s+/g, ' ')).toContain('\u2191 100 B');
        expect(box()!.querySelector('.mark')!.classList.contains('on')).toBe(false);

        // A later tick that moved lights the mark; a still one puts it out.
        let tick = traffic(store).poll(acc);
        transport.answer('conn', 'traffic', { rx: 4096, tx: 100 });
        await tick;
        await el.updateComplete;
        expect(box()!.querySelector('.mark')!.classList.contains('on')).toBe(true);
        expect(box()!.textContent).toContain('4.0 KB');
        tick = traffic(store).poll(acc);
        transport.answer('conn', 'traffic', { rx: 4096, tx: 100 });
        await tick;
        await el.updateComplete;
        expect(box()!.querySelector('.mark')!.classList.contains('on')).toBe(false);

        // Off: gone from the header, and no more questions.
        preferences(store).set(SHOW_TRAFFIC, '0');
        // The preferences observable speaks only once the settings have been
        // read from the backend, which this harness never answers; the app
        // repaints on that, so the repaint is asked for by hand here.
        el.requestUpdate();
        await flush();
        await el.updateComplete;
        expect(box()).toBeNull();
        expect(traffic(store).running(acc)).toBe(false);
        // A late answer to a meter that was stopped changes nothing.
        traffic(store).apply(acc, 9999, 9999);
        expect(traffic(store).of(acc).known).toBe(false);
        el.remove();
    });
});
