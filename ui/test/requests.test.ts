// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { subscriptionRequests, withRequestRows } from '../src/state/requests.js';
import { mailChats } from '../src/state/chatmail.js';
import { gateways, startResolved } from '../src/state/gateways.js';
import { chatActions } from '../src/state/chat-actions.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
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
    it('never makes a request of a room or channel of ours (lane SR)', async () => {
        const { transport, store, requests } = await setup();
        store.state.chats = [
            chat({ jid: 'room@mux.example', groupchat: true, mux_room: 'room@mux.example' }),
            chat({ jid: 'room.dev@mux.example', groupchat: true, mux_room: 'room@mux.example' }),
            chat({ jid: 'plain@conf.example?join', groupchat: true }),
        ];
        for (const jid of ['room@mux.example', 'room.dev@mux.example', 'plain@conf.example']) transport.event('roster', 'Subscribe', knock({ jid }));
        // libtacky's own word for one (since 1.3.0-rc7).
        transport.event('roster', 'Subscribe', knock({ jid: 'other@mux.example', preauth: true, reason: 'room' }));
        expect(requests.rows(ACC)).toEqual([]);
        transport.event('roster', 'Subscribe', knock());
        expect(requests.rows(ACC).map((r) => r.jid)).toEqual(['lena@example.org']);
    });

    it('Add contact on one who asks already answers their request too (a server without pre-approval: Openfire)', async () => {
        const { transport, store, requests } = await setup();
        const verbs = () => transport.sent.filter((f) => f[0] === 'roster' && f[1] !== 'get').map((f) => [f[1], (f[2] as { reciprocate?: boolean }).reciprocate]);
        transport.event('roster', 'Subscribe', knock());
        chatActions(store).addContact(ACC, 'lena@example.org');
        expect(verbs()).toEqual([['add', undefined], ['approve', false]]);
        expect(requests.rows(ACC)).toEqual([]);
        // The sheet's Add goes through startResolved.
        transport.event('roster', 'Subscribe', knock({ jid: 'b@x' }));
        void startResolved(store, ACC, { ok: true, jid: 'b@x' } as never, { add: true, vetted: true }).catch(() => undefined);
        await flush();
        expect(verbs().slice(2)).toEqual([['add', undefined], ['approve', false]]);
        // Nobody asks: added as ever.
        chatActions(store).addContact(ACC, 'c@x');
        expect(verbs().slice(4)).toEqual([['add', undefined]]);
    });

    it('adds a row on a subscribe and asks for the asker\'s vCard', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        expect(requests.rows(ACC)).toEqual([{ jid: 'lena@example.org', nick: 'lena', status: '', name: 'lena', at: expect.any(Number) }]);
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

    it('approves and adds a linked gateway\'s contact without a row; an unlinked gateway\'s asks (#54)', async () => {
        const { transport, store, requests } = await setup();
        const TG = { jid: 'tg.x', name: 'Telegram', category: 'gateway', type: 'telegram', features: ['jabber:iq:register'], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] };
        gateways(store).apply(ACC, [TG] as never);
        gateways(store).setRegistered(ACC, 'tg.x', true);
        transport.sent = [];
        transport.event('roster', 'Subscribe', knock({ jid: '100200300@tg.x', nick: 'Mari' }));
        expect(requests.rows(ACC)).toEqual([]);
        // approve asks back itself: no add beside it, and no roster name of
        // ours from their nick: "Mom" is theirs to claim, not ours to give.
        expect(transport.calls('roster', 'approve').map(([a]) => a)).toEqual([{ acc: ACC, jid: '100200300@tg.x' }]);
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(transport.calls('roster', 'item')).toEqual([]);
        gateways(store).setRegistered(ACC, 'tg.x', false);
        transport.event('roster', 'Subscribe', knock({ jid: '500600700@tg.x', nick: 'Riho' }));
        expect(requests.rows(ACC).map((r) => r.jid)).toEqual(['500600700@tg.x']);
        expect(transport.calls('roster', 'approve')).toHaveLength(1);
    });

    it('a stranger who writes through the linked mail gateway asks, and is approved by nobody but the user', async () => {
        const { transport, store, requests } = await setup();
        const MAIL = { jid: 'delta.x', name: 'Delta Chat', category: 'gateway', type: 'smtp', features: ['jabber:iq:register', 'https://ns.another.im/mail/0'], identities: [] };
        gateways(store).apply(ACC, [MAIL] as never);
        gateways(store).setRegistered(ACC, 'delta.x', true);
        transport.sent = [];
        transport.event('roster', 'Subscribe', knock({ jid: 'carol\\40example.com@delta.x', nick: 'Carol' }));
        expect(transport.calls('roster', 'approve')).toEqual([]);
        expect(requests.rows(ACC).map((r) => [r.jid, r.nick])).toEqual([['carol\\40example.com@delta.x', 'Carol']]);
        requests.accept(ACC, 'carol\\40example.com@delta.x');
        expect(transport.calls('roster', 'approve').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'carol\\40example.com@delta.x' }]);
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

    it('accepts in one action: the name as the item, then approve, which asks back itself; declines with deny', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ jid: 'b@x' }));
        transport.sent = [];
        requests.accept(ACC, 'lena@example.org', 'Lena Kask');
        requests.decline(ACC, 'b@x');
        expect(transport.sent).toEqual([
            ['roster', 'item', { acc: ACC, jid: 'lena@example.org', name: 'Lena Kask' }],
            ['roster', 'approve', { acc: ACC, jid: 'lena@example.org' }],
            ['roster', 'deny', { acc: ACC, jid: 'b@x' }],
        ]);
        expect(requests.rows(ACC)).toEqual([]);
    });

    it('sends approve alone when there is no name, and never a second subscribe (add)', async () => {
        const { transport, requests } = await setup();
        transport.sent = [];
        requests.accept(ACC, 'z@x');
        expect(transport.sent).toEqual([['roster', 'approve', { acc: ACC, jid: 'z@x' }]]);
    });

    it('shares one way with approve reciprocate false', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.sent = [];
        requests.share(ACC, 'lena@example.org');
        expect(transport.sent).toEqual([['roster', 'approve', { acc: ACC, jid: 'lena@example.org', reciprocate: false }]]);
        expect(requests.rows(ACC)).toEqual([]);
    });

    it('raises no row for a request libtacky answered itself as asked back (reason asked)', async () => {
        const { transport, requests } = await setup();
        transport.sent = [];
        transport.event('roster', 'Subscribe', knock({ preauth: true, reason: 'asked' }));
        expect(requests.rows(ACC)).toEqual([]);
        expect(transport.sent).toEqual([]);
    });
});

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        acc: ACC,
        name: over.jid.split('@')[0],
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

describe('withRequestRows', () => {
    it('gives an asker without a chat a row at the request\'s time, and lists an asker\'s empty or closed chat', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ jid: 'kalev@x', nick: 'Kalev' }));
        transport.event('roster', 'Subscribe', knock({ jid: 'mari@x', nick: 'Mari' }));
        const at = requests.rows(ACC)[0]!.at;
        const chats = [
            chat({ jid: 'new@x', last_activity: at + 1 }),
            chat({ jid: 'kalev@x' }),
            chat({ jid: 'mari@x', last_activity: 5, closed: true }),
            chat({ jid: 'old@x', last_activity: 10 }),
        ];
        const rows = withRequestRows(chats, ACC, requests.rows(ACC));
        expect(rows.map((c) => c.jid)).toEqual(['new@x', 'lena@example.org', 'kalev@x', 'mari@x', 'old@x']);
        expect(rows[1]).toMatchObject({ acc: ACC, name: 'lena', last_activity: at, groupchat: false });
        expect(rows[2]!.last_activity).toBe(requests.rows(ACC)[1]!.at);
        expect(rows[3]).toMatchObject({ last_activity: 5, closed: false });
        expect(withRequestRows(chats, ACC, [])).toBe(chats);
    });

    it('keeps an accepted request a row for the session, and drops a declined one', async () => {
        const { transport, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        transport.event('roster', 'Subscribe', knock({ jid: 'b@x' }));
        requests.accept(ACC, 'lena@example.org', 'Lena');
        requests.decline(ACC, 'b@x');
        const rows = withRequestRows([chat({ jid: 'lena@example.org' })], ACC, requests.rows(ACC), requests.accepted(ACC));
        expect(rows.map((c) => c.jid)).toEqual(['lena@example.org']);
        expect(rows[0]!.last_activity).toBeGreaterThan(0);
        expect(withRequestRows([], ACC, requests.rows(ACC), requests.accepted(ACC)).map((c) => c.jid)).toEqual(['lena@example.org']);
    });
});

describe('a contact request in the chat list', () => {
    it('is an ordinary row saying "wants to be a contact", with no card and no buttons', async () => {
        const { transport, store, requests } = await setup();
        transport.event('roster', 'Subscribe', knock({ nick: 'Lena' }));
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACC;
        el.chats = withRequestRows([chat({ jid: 'mira@x', last_activity: 10, last_message: undefined })], ACC, requests.rows(ACC));
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-requests-card')).toBeNull();
        expect(root.textContent).not.toContain('Contact requests');
        const li = [...root.querySelectorAll('li')];
        expect(li.map((l) => l.querySelector('.name')!.textContent)).toEqual(['Lena', 'mira']);
        expect(li[0]!.querySelector('.preview .asking')!.textContent).toBe('wants to be a contact');
        expect(li[0]!.querySelector('.accept, .decline')).toBeNull();
        expect(li[1]!.querySelector('.asking')).toBeNull();

        // Answered: the row goes with the request.
        requests.decline(ACC, 'lena@example.org');
        el.chats = withRequestRows(el.chats.filter((c) => c.jid !== 'lena@example.org'), ACC, requests.rows(ACC));
        await el.updateComplete;
        expect([...root.querySelectorAll('li .name')].map((n) => n.textContent)).toEqual(['mira']);
        el.remove();
    });

    it('shows the last message of an asker who also wrote, with only a small mark', async () => {
        const { transport, store, requests } = await setup();
        transport.event('roster', 'Subscribe', knock());
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACC;
        el.chats = withRequestRows(
            [
                chat({
                    jid: 'lena@example.org',
                    last_activity: 10,
                    last_message: { ...CHATS[0]!.last_message!, is_outgoing: false, retracted: false, content: { type: 'text', body: 'hello there' } },
                }),
            ],
            ACC,
            requests.rows(ACC),
        );
        document.body.appendChild(el);
        await el.updateComplete;
        const li = el.shadowRoot!.querySelector('li')!;
        expect(li.querySelector('.preview')!.textContent).toContain('hello there');
        expect(li.querySelector('.preview .asking')).toBeNull();
        expect(li.querySelector('.marks .asking')!.getAttribute('title')).toBe('wants to be a contact');
        el.remove();
    });
});

describe('the request bar in the chat', () => {
    async function view() {
        const s = await setup();
        const v = document.createElement('aim-chat-view') as AimChatView;
        v.store = s.store;
        v.acc = ACC;
        v.chat = chat({ jid: 'lena@example.org', name: 'Lena Kask' });
        v.messages = [];
        document.body.appendChild(v);
        await v.updateComplete;
        const bar = () => v.shadowRoot!.querySelector('aim-request-bar')!.shadowRoot!.querySelector('.bar');
        const draw = async () => {
            await v.updateComplete;
            await v.shadowRoot!.querySelector('aim-request-bar')!.updateComplete;
        };
        return { ...s, v, bar, draw };
    }

    it('sits right under the header while they ask, and Accept sends approve alone', async () => {
        const { transport, v, bar, draw } = await view();
        expect(bar()).toBeNull();
        transport.event('roster', 'Subscribe', knock({ nick: 'Lena', status: 'from the meetup' }));
        await draw();
        // First under the header, in the chat's own column beside the right column's slot.
        expect(v.shadowRoot!.querySelector('header + .below > .main > :first-child')!.tagName).toBe('AIM-REQUEST-BAR');
        expect(bar()!.querySelector('.line')!.textContent).toBe('Lena · lena@example.org wants to be your contact');
        expect(bar()!.querySelector('.status')!.textContent).toBe('from the meetup');
        transport.sent = [];
        bar()!.querySelector<HTMLButtonElement>('.accept')!.click();
        await draw();
        expect(transport.sent).toEqual([['roster', 'approve', { acc: ACC, jid: 'lena@example.org' }]]);
        expect(bar()).toBeNull();
        v.remove();
    });

    it('names an asker who calls themselves by a contact\'s name by their address too, and saves no name for them', async () => {
        const { transport, v, bar, draw } = await view();
        v.chat = chat({ jid: 'eve@evil.example', name: 'Mom' });
        transport.event('roster', 'Subscribe', knock({ jid: 'eve@evil.example', nick: 'Mom' }));
        await draw();
        expect(bar()!.querySelector('.line')!.textContent).toBe('Mom · eve@evil.example wants to be your contact');
        transport.sent = [];
        bar()!.querySelector<HTMLButtonElement>('.accept')!.click();
        expect(transport.sent).toEqual([['roster', 'approve', { acc: ACC, jid: 'eve@evil.example' }]]);
        v.remove();
    });

    it('Decline sends deny and the bar goes', async () => {
        const { transport, bar, draw, v } = await view();
        transport.event('roster', 'Subscribe', knock({ nick: '' }));
        await draw();
        // A request that names nobody goes by what the header calls them.
        expect(bar()!.querySelector('.line')!.textContent).toBe('Lena Kask · lena@example.org wants to be your contact');
        transport.sent = [];
        bar()!.querySelector<HTMLButtonElement>('.decline')!.click();
        await draw();
        expect(transport.sent).toEqual([['roster', 'deny', { acc: ACC, jid: 'lena@example.org' }]]);
        expect(bar()).toBeNull();
        v.remove();
    });

    it('tells a gateway\'s knock apart and accepts it under the gateway\'s name', async () => {
        const { transport, v, bar, draw } = await view();
        v.chat = chat({ jid: 'telegram.example.org', name: '' });
        transport.event('roster', 'Subscribe', knock({ jid: 'telegram.example.org', nick: '' }));
        await draw();
        expect(transport.calls('search', 'services')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        transport.answer('search', 'services', [
            {
                jid: 'telegram.example.org',
                name: 'Telegram',
                category: 'gateway',
                type: 'telegram',
                features: ['http://jabber.org/protocol/commands'],
                identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
            },
        ]);
        await flush();
        await draw();
        expect(bar()!.getAttribute('data-kind')).toBe('telegram');
        expect(bar()!.querySelector('.line')!.textContent).toBe('The Telegram gateway you linked asks to see your status.');
        transport.sent = [];
        bar()!.querySelector<HTMLButtonElement>('.accept')!.click();
        expect(transport.sent).toEqual([
            ['roster', 'item', { acc: ACC, jid: 'telegram.example.org', name: 'Telegram' }],
            ['roster', 'approve', { acc: ACC, jid: 'telegram.example.org' }],
        ]);
        v.remove();
    });

    it('names a Delta Chat stranger by their mail address, with no message in the chat yet', async () => {
        const { v, bar, draw, transport, store } = await view();
        const jid = 'carol\\40example.com@delta.x';
        vi.spyOn(mailChats(store), 'carries').mockImplementation((_, j) => j === jid);
        v.chat = chat({ jid, name: '' });
        transport.event('roster', 'Subscribe', knock({ jid, nick: 'Carol' }));
        await draw();
        expect(bar()!.querySelector('.line')!.textContent).toBe('Carol · carol@example.com wants to be your contact');
        expect(bar()!.querySelectorAll('.buttons button')).toHaveLength(2);
        v.remove();
    });

    it('is not drawn in a room', async () => {
        const { transport, v } = await view();
        v.chat = chat({ jid: 'lena@example.org', groupchat: true });
        transport.event('roster', 'Subscribe', knock());
        await v.updateComplete;
        expect(v.shadowRoot!.querySelector('aim-request-bar')).toBeNull();
        v.remove();
    });
});
