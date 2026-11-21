// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { roomInviteOf, type Message, type MessageContent } from '../src/protocol/model.js';
import { roomInvites } from '../src/state/room-invites.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/rows/room-invite-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimRoomInviteRow } from '../src/views/rows/room-invite-row.js';
import { fakeBackend, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * An invitation to a room kept as a row (libtacky's `invite`): drawn as a
 * card with Decline and Join in the chat it sits in (rows/room-invite-row.ts),
 * so a direct invitation (XEP-0249, in the inviter's chat) is answered there
 * after a restart or a catch-up, when no `muc <Invite>` came and the list's
 * card is empty. Join is `muc accept_invite`, Decline `muc decline_invite`.
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'design@conference.another.im';

function invite(over: Record<string, unknown> = {}, row: Partial<Message> = {}): Message {
    return {
        id: 'inv-row-1',
        timestamp: 500,
        from_jid: MIRA,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: {
            type: 'invite',
            room: ROOM,
            inviter: MIRA,
            reason: '',
            state: 'pending',
            body: `${MIRA} invites you to the room ${ROOM}`,
            ...over,
        } as unknown as MessageContent,
        ...row,
    };
}

describe('roomInviteOf', () => {
    it('reads an invite row, its state defaulting to pending; nothing for other rows, a retracted one or one with no room', () => {
        expect(roomInviteOf(invite({ reason: 'come' }))).toEqual({ room: ROOM, inviter: MIRA, reason: 'come', state: 'pending' });
        expect(roomInviteOf(invite({ state: 'joined' }))?.state).toBe('joined');
        expect(roomInviteOf(invite({ state: 'declined' }))?.state).toBe('declined');
        expect(roomInviteOf(invite({ state: 'odd' }))?.state).toBe('pending');
        expect(roomInviteOf(invite({}, { retracted: true }))).toBeNull();
        expect(roomInviteOf(invite({ room: '' }))).toBeNull();
        expect(roomInviteOf(invite({ type: 'call_invite' }))).toBeNull();
    });
});

describe('the row', () => {
    async function draw(m: Message, props: Partial<AimRoomInviteRow> = {}): Promise<AimRoomInviteRow> {
        const el = document.createElement('aim-room-invite-row') as AimRoomInviteRow;
        el.message = m;
        el.acc = ACC;
        el.chat = MIRA;
        Object.assign(el, props);
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    const buttons = (el: AimRoomInviteRow) => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.dataset.action);
    const words = (el: AimRoomInviteRow) => el.shadowRoot!.querySelector('.card')!.textContent!.replace(/\s+/g, ' ').trim();

    it('names the room and who invites, with their line, Decline and Join', async () => {
        const el = await draw(invite({ reason: 'The redesign crew' }), { inviter: 'Mira', roomName: 'Design' });
        expect(words(el)).toContain('Invitation to Design');
        expect(words(el)).toContain('Mira invites you');
        expect(words(el)).toContain('The redesign crew');
        expect(buttons(el)).toEqual(['decline', 'join']);
        expect(el.shadowRoot!.querySelector('.card')!.getAttribute('aria-label')).toBe('Invitation to Design');
    });

    it('falls back to the room address and the row\'s inviter', async () => {
        const el = await draw(invite({ inviter: 'mira@example.org/desk' }));
        expect(words(el)).toContain(`Invitation to ${ROOM}`);
        expect(words(el)).toContain('mira@example.org invites you');
    });

    it('says joined with no button, declined with Join still offered, and ours with none', async () => {
        expect(buttons(await draw(invite({ state: 'joined' })))).toEqual([]);
        expect(words(await draw(invite({ state: 'joined' })))).toContain('You joined');
        const declined = await draw(invite({ state: 'declined' }));
        expect(words(declined)).toContain('Declined');
        expect(buttons(declined)).toEqual(['join']);
        const own = await draw(invite({}, { is_outgoing: true }));
        expect(words(own)).toContain('You sent this invitation');
        expect(buttons(own)).toEqual([]);
    });

    it('draws nothing for a row that is no invitation', async () => {
        const el = await draw(invite({ type: 'text' }));
        expect(el.shadowRoot!.querySelector('.card')).toBeNull();
    });
});

describe('RoomInvites answering a row', () => {
    async function setup() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        return { transport, store, invites: roomInvites(store) };
    }

    it('joins with accept_invite by the row id, settles the card and opens the room', async () => {
        const { transport, store, invites } = await setup();
        store.state.activeAccount = ACC;
        transport.event('muc', 'Invite', { acc: ACC, jid: ROOM, from: MIRA, reason: '', password: 'pw', request: 0 });
        await flush();
        expect(invites.rows(ACC)).toHaveLength(1);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue(undefined as never);
        const done = invites.acceptRow(ACC, MIRA, 'inv-row-1', ROOM);
        await flush();
        expect(transport.calls('muc', 'accept_invite').map(([a]) => a)).toEqual([{ acc: ACC, chat: MIRA, id: 'inv-row-1' }]);
        transport.answer('muc', 'accept_invite', '');
        await done;
        expect(invites.rows(ACC)).toEqual([]);
        expect(open).toHaveBeenCalledWith(`${ROOM}?join`, ACC);
    });

    it('a refused join is a toast and keeps the card', async () => {
        const { transport, store, invites } = await setup();
        transport.event('muc', 'Invite', { acc: ACC, jid: ROOM, from: MIRA, reason: '', password: '', request: 0 });
        await flush();
        const done = invites.acceptRow(ACC, MIRA, 'inv-row-1', ROOM);
        await flush();
        expect(transport.calls('muc', 'accept_invite').map(([a]) => a)).toEqual([{ acc: ACC, chat: MIRA, id: 'inv-row-1' }]);
        transport.fail('muc', 'accept_invite', 'item-not-found');
        await done;
        expect(store.ui.state.toast).toBe(`Could not join ${ROOM}: item-not-found`);
        expect(invites.rows(ACC)).toHaveLength(1);
    });

    it('declines with decline_invite and the reason, settling the card; a refusal is a toast', async () => {
        const { transport, store, invites } = await setup();
        transport.event('muc', 'Invite', { acc: ACC, jid: ROOM, from: MIRA, reason: '', password: '', request: 0 });
        await flush();
        const done = invites.declineRow(ACC, MIRA, 'inv-row-1', ROOM, '  busy ');
        await flush();
        expect(transport.calls('muc', 'decline_invite').map(([a]) => a)).toEqual([{ acc: ACC, chat: MIRA, id: 'inv-row-1', reason: 'busy' }]);
        transport.answer('muc', 'decline_invite', '');
        await done;
        expect(invites.rows(ACC)).toEqual([]);

        const again = invites.declineRow(ACC, MIRA, 'inv-row-1', ROOM);
        await flush();
        expect(transport.calls('muc', 'decline_invite').at(-1)![0]).toEqual({ acc: ACC, chat: MIRA, id: 'inv-row-1' });
        transport.fail('muc', 'decline_invite', 'forbidden');
        await again;
        expect(store.ui.state.toast).toBe('Could not decline the invitation: forbidden');
    });
});

describe('in the chat', () => {
    it("Mira's direct invitation is a card in her chat: Decline asks a reason, Join then joins the room, the row following", async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(MIRA);
        const sent: Array<[string, string, Args]> = [];
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
            sent.push([m, n, a ?? {}]);
            return request(m, n, a);
        }) as typeof backend.request);
        const view = document.createElement('aim-chat-view') as AimChatView;
        const s = store.state;
        view.store = store;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        await waitUntil(() => store.state.messages.some((m) => m.content?.type === 'invite'));
        view.messages = store.state.messages;
        store.subscribe((st) => (view.messages = st.messages));
        document.body.appendChild(view);
        await waitUntil(() => !!view.shadowRoot!.querySelector('aim-room-invite-row'));
        const row = () => view.shadowRoot!.querySelector('aim-room-invite-row') as AimRoomInviteRow;
        await row().updateComplete;
        const press = (action: string) => row().shadowRoot!.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!.click();
        const frames = (n: string) => sent.filter((f) => f[0] === 'muc' && f[1] === n).map((f) => f[2]);
        expect(row().shadowRoot!.querySelector('.card')!.textContent).toContain('The redesign crew');

        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValueOnce(null).mockResolvedValueOnce('not now');
        press('decline');
        await flush();
        expect(prompt).toHaveBeenCalledTimes(1);
        expect(frames('decline_invite')).toEqual([]);
        press('decline');
        await waitUntil(() => frames('decline_invite').length > 0);
        expect(frames('decline_invite')[0]).toEqual({ acc: s.activeAccount, chat: MIRA, id: row().message!.id, reason: 'not now' });
        await waitUntil(() => !row().shadowRoot!.querySelector('button[data-action="decline"]'));
        expect(row().shadowRoot!.querySelector('.status')!.textContent).toBe('Declined');

        vi.spyOn(store, 'openChat').mockResolvedValue(undefined as never);
        press('join');
        await waitUntil(() => frames('accept_invite').length > 0);
        expect(frames('accept_invite')[0]).toEqual({ acc: s.activeAccount, chat: MIRA, id: row().message!.id });
        await waitUntil(() => !row().shadowRoot!.querySelector('button'));
        expect(row().shadowRoot!.querySelector('.status')!.textContent).toBe('You joined');
        await waitUntil(() => store.state.chats.some((c) => c.jid === `${ROOM}?join` && c.groupchat));
        await backend.stop();
    });
});
