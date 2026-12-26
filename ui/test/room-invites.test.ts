// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { roomInvites } from '../src/state/room-invites.js';
import '../src/views/room-invites-card.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const ROOM = 'pond@conference.another.im';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const invites = roomInvites(store);
    return { transport, store, invites };
}

const direct = (over: Record<string, string | boolean | number> = {}) => ({
    acc: ACC,
    jid: ROOM,
    from: 'pavel@another.im/laptop',
    reason: 'Thursday',
    password: 'quack',
    continue: '',
    request: false,
    ...over,
});

const mediated = (over: Record<string, string | boolean | number> = {}) => ({
    acc: ACC,
    jid: 'meetup@rooms.example.org',
    from: 'mira@example.org',
    reason: '',
    password: '',
    request: 1,
    ...over,
});

describe('RoomInvites', () => {
    it('keeps a direct invitation and a mediated request alike, each with what it carried', async () => {
        const { transport, invites } = await setup();
        transport.event('muc', 'Invite', direct());
        transport.event('muc', 'Invite', mediated());
        expect(invites.rows(ACC)).toEqual([
            { room: ROOM, from: 'pavel@another.im/laptop', reason: 'Thursday', password: 'quack', request: false },
            { room: 'meetup@rooms.example.org', from: 'mira@example.org', reason: '', password: '', request: true },
        ]);
        // Nothing is joined unasked.
        expect(transport.sent).toEqual([]);
    });

    it('replaces an invitation to the same room, and keeps accounts apart', async () => {
        const { transport, invites } = await setup();
        transport.event('muc', 'Invite', direct());
        transport.event('muc', 'Invite', direct({ reason: 'Friday now', password: '' }));
        transport.event('muc', 'Invite', direct({ acc: 'other@x' }));
        expect(invites.rows(ACC)).toHaveLength(1);
        expect(invites.rows(ACC)[0]!.reason).toBe('Friday now');
        expect(invites.rows('other@x')).toHaveLength(1);
    });

    it('accepts by joining with the password and opening the room', async () => {
        const { transport, store, invites } = await setup();
        store.selectAccount(ACC);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.event('muc', 'Invite', direct());
        transport.sent = [];
        invites.accept(ACC, ROOM);
        expect(transport.sent).toEqual([['bookmarks', 'item', { acc: ACC, jid: ROOM, autojoin: 1, password: 'quack' }]]);
        // The room's own row (`room?join`), never a 1:1 chat with the room's address (#28).
        expect(open).toHaveBeenCalledWith(`${ROOM}?join`, ACC);
        expect(invites.rows(ACC)).toEqual([]);
    });

    it("accepts on the stored row when there is one (muc accept_invite)", async () => {
        const { transport, store, invites } = await setup();
        store.selectAccount(ACC);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const CH = 'pond.sec@mux.another.im';
        transport.event('muc', 'Invite', direct({ jid: CH, password: 'TOKEN' }));
        transport.event('message', 'New', {
            acc: ACC,
            chat: 'pavel@another.im',
            message: { id: 'd1', timestamp: 1, from_jid: 'pavel@another.im', content: { type: 'invite', room: CH, state: 'pending' } },
        });
        transport.sent = [];
        invites.accept(ACC, CH);
        expect(transport.sent.map((f) => [f[0], f[1], f[2]])).toEqual([['muc', 'accept_invite', { acc: ACC, chat: 'pavel@another.im', id: 'd1' }]]);
        transport.answer('muc', 'accept_invite', '');
        await flush();
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
        expect(open).toHaveBeenCalledWith(`${CH}?join`, ACC);
        expect(invites.rows(ACC)).toEqual([]);
    });

    it('declines on the stored row, which knows direct from relayed, and through the room only without one', async () => {
        const { transport, invites } = await setup();
        // A direct invitation, stored in the inviter's chat; a relayed one, in room?join.
        transport.event('muc', 'Invite', direct());
        transport.event('message', 'New', {
            acc: ACC,
            chat: 'pavel@another.im',
            message: { id: 'd1', timestamp: 1, from_jid: 'pavel@another.im', content: { type: 'invite', room: ROOM, state: 'pending' } },
        });
        transport.event('muc', 'Invite', mediated({ request: 0 }));
        transport.event('message', 'New', {
            acc: ACC,
            chat: 'meetup@rooms.example.org?join',
            message: { id: 'm1', timestamp: 2, from_jid: 'meetup@rooms.example.org', content: { type: 'invite', room: 'meetup@rooms.example.org', state: 'pending' } },
        });
        // Something else in the same chat is no invite.
        transport.event('message', 'New', { acc: ACC, chat: 'pavel@another.im', message: { id: 'x', content: { type: 'text', body: 'hi' } } });
        transport.sent = [];
        invites.decline(ACC, ROOM, ' busy ');
        invites.decline(ACC, 'meetup@rooms.example.org');
        expect(transport.sent.map((f) => [f[0], f[1], f[2]])).toEqual([
            ['muc', 'decline_invite', { acc: ACC, chat: 'pavel@another.im', id: 'd1', reason: 'busy' }],
            ['muc', 'decline_invite', { acc: ACC, chat: 'meetup@rooms.example.org?join', id: 'm1' }],
        ]);
        expect(transport.calls('muc', 'decline')).toEqual([]);
        expect(invites.rows(ACC)).toEqual([]);
    });

    it('declines to the inviter, with the reason only when one is given, when no stored row came', async () => {
        const { transport, invites } = await setup();
        transport.event('muc', 'Invite', direct());
        transport.event('muc', 'Invite', mediated());
        transport.sent = [];
        invites.decline(ACC, ROOM, '  busy  ');
        invites.decline(ACC, 'meetup@rooms.example.org');
        expect(transport.sent).toEqual([
            ['muc', 'decline', { acc: ACC, jid: ROOM, to: 'pavel@another.im/laptop', reason: 'busy' }],
            ['muc', 'decline', { acc: ACC, jid: 'meetup@rooms.example.org', to: 'mira@example.org' }],
        ]);
        expect(invites.rows(ACC)).toEqual([]);
    });

    it('settles an invitation when the room is joined some other way', async () => {
        const { transport, invites } = await setup();
        transport.event('muc', 'Invite', direct());
        transport.event('muc', 'Joined', { acc: ACC, jid: ROOM, nick: 'ann' });
        expect(invites.rows(ACC)).toEqual([]);
    });
});

describe('<aim-room-invites-card>', () => {
    async function mount() {
        const s = await setup();
        const el = document.createElement('aim-room-invites-card');
        el.store = s.store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        return { ...s, el };
    }

    it('draws nothing until invited, then both kinds with inviter, reason and password', async () => {
        const { transport, el } = await mount();
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();

        transport.event('muc', 'Invite', direct());
        transport.event('muc', 'Invite', mediated());
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.label')!.textContent).toBe('Room invitations');
        const rows = el.shadowRoot!.querySelectorAll('.row');
        expect(rows).toHaveLength(2);

        const [a, b] = [rows[0]!, rows[1]!];
        expect(a.getAttribute('data-jid')).toBe(ROOM);
        expect(a.querySelector('.name')!.textContent).toBe('pond');
        expect(a.querySelector('.inviter')!.textContent).toBe('pavel@another.im invites you');
        expect(a.querySelector('.reason')!.textContent).toBe('Thursday');
        expect(a.querySelector('.password')!.textContent).toBe('Password: quack');
        expect(a.classList.contains('request')).toBe(false);

        expect(b.classList.contains('request')).toBe(true);
        expect(b.querySelector('.inviter')!.textContent).toBe('The room says mira@example.org invites you');
        expect(b.querySelector('.reason')).toBeNull();
        expect(b.querySelector('.password')).toBeNull();
        expect(b.querySelector('.accept')).not.toBeNull();
        expect(b.querySelector('.decline')).not.toBeNull();
        el.remove();
    });

    it('a room somebody subscribed us to names no inviter: read as an invitation, declined with no reason asked (libtacky 1.5)', async () => {
        const { transport, store, invites, el } = await mount();
        transport.event('muc', 'Invite', mediated({ from: '' }));
        await el.updateComplete;
        const r = el.shadowRoot!.querySelector('.row')!;
        expect(r.querySelector('.inviter')!.textContent).toBe('You are invited');
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const why = vi.spyOn(store.ui, 'prompt');
        const no = vi.spyOn(invites, 'decline');
        r.querySelector<HTMLButtonElement>('.decline')!.click();
        await flush();
        expect(no).not.toHaveBeenCalled();
        r.querySelector<HTMLButtonElement>('.decline')!.click();
        await flush();
        expect(ask).toHaveBeenCalledTimes(2);
        expect(why).not.toHaveBeenCalled();
        expect(no).toHaveBeenCalledWith(ACC, 'meetup@rooms.example.org');
        el.remove();
    });

    it("is titled by the room's name, else its short name, never its address (issue #250, K131)", async () => {
        const { transport, store, el } = await mount();
        transport.event('muc', 'Invite', direct());
        await el.updateComplete;
        const title = () => el.shadowRoot!.querySelector(`.row[data-jid="${ROOM}"] .name`)!.textContent;
        expect(title()).toBe('pond');
        store.state.chats.push({ jid: `${ROOM}?join`, name: ROOM, groupchat: true, acc: ACC } as never);
        el.requestUpdate();
        await el.updateComplete;
        expect(title()).toBe('pond');
        store.state.chats.splice(-1, 1, { jid: `${ROOM}?join`, name: 'The duck pond', groupchat: true, acc: ACC } as never);
        el.requestUpdate();
        await el.updateComplete;
        expect(title()).toBe('The duck pond');
        el.remove();
    });

    it('Accept joins with the password and the row goes', async () => {
        const { transport, store, el } = await mount();
        store.selectAccount(ACC);
        vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.event('muc', 'Invite', direct());
        await el.updateComplete;
        transport.sent = [];
        el.shadowRoot!.querySelector<HTMLButtonElement>('.row .accept')!.click();
        await el.updateComplete;
        expect(transport.sent).toEqual([['bookmarks', 'item', { acc: ACC, jid: ROOM, autojoin: 1, password: 'quack' }]]);
        expect(store.openChat).toHaveBeenCalledWith(`${ROOM}?join`, ACC);
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();
        el.remove();
    });

    it('Decline asks for a reason and sends muc decline; cancelling keeps the invitation', async () => {
        const { transport, store, el } = await mount();
        transport.event('muc', 'Invite', mediated());
        await el.updateComplete;
        transport.sent = [];

        el.shadowRoot!.querySelector<HTMLButtonElement>('.row .decline')!.click();
        let d = store.ui.state.dialog!;
        expect(d.type).toBe('prompt');
        if (d.type === 'prompt') d.resolve(null);
        await flush();
        await el.updateComplete;
        expect(transport.sent).toEqual([]);
        expect(el.shadowRoot!.querySelector('.row')).not.toBeNull();

        el.shadowRoot!.querySelector<HTMLButtonElement>('.row .decline')!.click();
        d = store.ui.state.dialog!;
        if (d.type === 'prompt') d.resolve('not my kind of meetup');
        await flush();
        await el.updateComplete;
        expect(transport.sent).toEqual([
            ['muc', 'decline', { acc: ACC, jid: 'meetup@rooms.example.org', to: 'mira@example.org', reason: 'not my kind of meetup' }],
        ]);
        expect(el.shadowRoot!.querySelector('.row')).toBeNull();
        el.remove();
    });
});
