// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { subscriptionRequests } from '../src/state/requests.js';
import '../src/views/requests-card.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const requests = subscriptionRequests(store);
    return { transport, store, requests };
}

const knock = (over: Record<string, string | boolean> = {}) => ({
    acc: ACC,
    jid: 'lena@example.org',
    type: 'subscribe',
    nick: 'lena',
    status: '',
    preauth: false,
    ...over,
});

describe('SubscriptionRequests', () => {
    it('adds a row on a subscribe and asks for the asker\'s vCard', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        expect(requests.rows(ACC)).toEqual([{ jid: 'lena@example.org', nick: 'lena', status: '', name: 'lena' }]);
        expect(transport.calls('vcard', 'fetch')).toEqual([[{ acc: ACC, jid: 'lena@example.org' }, expect.any(Number)]]);
        transport.answer('vcard', 'fetch', { fn: '', given: 'Lena', family: 'Kask', nickname: 'l' });
        await flush();
        expect(requests.rows(ACC)[0]!.name).toBe('Lena Kask');
    });

    it('keeps the nick when the vCard names nobody, and takes fn over the rest', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.answer('vcard', 'fetch', { fn: '', given: '', family: '', nickname: '' });
        await flush();
        expect(requests.rows(ACC)[0]!.name).toBe('lena');
        transport.event('roster', 'Subscribe', knock({ jid: 'b@x' }));
        transport.answer('vcard', 'fetch', { fn: 'Bee', given: 'B', family: 'X' });
        await flush();
        expect(requests.rows(ACC)[1]!.name).toBe('Bee');
    });

    it('ignores a preauthenticated subscribe, and drops a withdrawn one', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock({ preauth: true }));
        expect(requests.rows(ACC)).toEqual([]);
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ type: 'unsubscribe' }));
        expect(requests.rows(ACC)).toEqual([]);
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ type: 'unsubscribed' }));
        expect(requests.rows(ACC)).toEqual([]);
    });

    it('replaces the words of a request asked again, without a second fetch', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ status: 'me again' }));
        expect(requests.rows(ACC)).toHaveLength(1);
        expect(requests.rows(ACC)[0]!.status).toBe('me again');
        expect(transport.calls('vcard', 'fetch')).toHaveLength(1);
    });

    it('keeps each account\'s requests apart', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock({ acc: 'other@x' }));
        expect(requests.rows(ACC)).toEqual([]);
        expect(requests.rows('other@x')).toHaveLength(1);
    });

    it('accepts with approve then add, and declines with deny, both as notifies', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ jid: 'b@x' }));
        transport.sent = [];
        requests.accept(ACC, 'lena@example.org', 'Lena Kask');
        requests.decline(ACC, 'b@x');
        expect(transport.sent).toEqual([
            ['roster', 'approve', { acc: ACC, jid: 'lena@example.org' }],
            ['roster', 'add', { acc: ACC, jid: 'lena@example.org', name: 'Lena Kask' }],
            ['roster', 'deny', { acc: ACC, jid: 'b@x' }],
        ]);
        expect(requests.rows(ACC)).toEqual([]);
    });

    it('leaves the name out of the add when there is none', async () => {
        const { transport, requests } = await setup();
        transport.sent = [];
        requests.accept(ACC, 'z@x');
        expect(transport.sent[1]).toEqual(['roster', 'add', { acc: ACC, jid: 'z@x' }]);
    });
});

describe('<aim-requests-card>', () => {
    it('draws nothing until someone asks, then a row with Accept and Decline', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-requests-card');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();

        transport.event('roster', 'Subscribe', knock({ status: 'hi' }));
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector('.row')!;
        expect(row.querySelector('.name')!.textContent).toBe('lena');
        expect(row.querySelector('.sub')!.textContent).toBe('hi');
        expect(el.shadowRoot!.querySelector('.label')!.textContent).toBe('Contact requests');

        transport.sent = [];
        row.querySelector<HTMLButtonElement>('.accept')!.click();
        await el.updateComplete;
        expect(transport.sent[0]).toEqual(['roster', 'approve', { acc: ACC, jid: 'lena@example.org' }]);
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();
        el.remove();
    });

    it('tells a gateway\'s knock apart: the network\'s icon and name, and that it is the one you linked', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-requests-card');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        transport.event('roster', 'Subscribe', knock({ jid: 'telegram.another.im', nick: '' }));
        await el.updateComplete;
        // Nobody has listed the services: the card asks once.
        expect(transport.calls('search', 'services')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        expect(el.shadowRoot!.querySelector('.row.gateway')).toBeNull();
        transport.answer('search', 'services', [
            {
                jid: 'telegram.another.im',
                name: 'Telegram',
                category: 'gateway',
                type: 'telegram',
                features: ['http://jabber.org/protocol/commands'],
                identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
            },
        ]);
        await flush();
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector('.row.gateway')!;
        expect(row.getAttribute('data-kind')).toBe('telegram');
        expect(row.querySelector('[data-icon]')!.getAttribute('data-icon')).toBe('telegram');
        expect(row.querySelector('.name')!.textContent).toBe('Telegram');
        expect(row.querySelector('.sub')!.textContent).toBe('The Telegram gateway you linked asks to see your status.');
        expect(row.querySelector('aim-avatar')).toBeNull();
        transport.sent = [];
        row.querySelector<HTMLButtonElement>('.accept')!.click();
        expect(transport.sent).toEqual([
            ['roster', 'approve', { acc: ACC, jid: 'telegram.another.im' }],
            ['roster', 'add', { acc: ACC, jid: 'telegram.another.im', name: 'Telegram' }],
        ]);
        el.remove();
    });

    it('says what the row is about when the asker gave no name', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-requests-card');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        transport.event('roster', 'Subscribe', knock({ nick: '' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.name')!.textContent).toBe('lena@example.org');
        expect(el.shadowRoot!.querySelector('.sub')!.textContent).toBe('wants to be a contact');
        el.remove();
    });
});
