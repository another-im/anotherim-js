// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { callInvite, cardPreview, messagePreview, type CallInvite, type Message, type MessageContent } from '../src/protocol/model.js';
import { inviteActions, joinGroupCall } from '../src/state/group-calls.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { muxVoice } from '../src/state/mux-voice.js';
import { isLeg } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/rows/call-invite-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimCallInviteRow } from '../src/views/rows/call-invite-row.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { waitUntil } from './timing.js';

/*
 * Group calls, 0.7.9's minimum (state/group-calls.ts): a `call_invite` row
 * (XEP-0482 with Muji) drawn as a card with Join, Decline and Leave as its
 * state allows, each a `groupcall` request, and the call's legs kept out
 * of the one-to-one screens.
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

function invite(over: Record<string, unknown> = {}, row: Partial<Message> = {}): Message {
    return {
        id: 'r500',
        timestamp: 500,
        from_jid: `${ROOM}/mira`,
        nick: 'mira',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: {
            type: 'call_invite',
            room: 'call-1@muc.another.im',
            id: 'inv-1',
            inviter: 'mira@example.org',
            video: false,
            state: 'pending',
            active: false,
            body: 'mira invites you to a group call',
            ...over,
        } as unknown as MessageContent,
        ...row,
    };
}

function inv(over: Partial<CallInvite> = {}): CallInvite {
    return { room: 'r@muc', id: 'i', inviter: 'm@x', video: false, state: 'pending', active: false, live: null, ...over };
}

describe('the invite in the model', () => {
    it('reads a call_invite row, and nothing else or a retracted one', () => {
        expect(callInvite(invite({ live: true, video: true }))).toEqual({
            room: 'call-1@muc.another.im',
            id: 'inv-1',
            inviter: 'mira@example.org',
            video: true,
            state: 'pending',
            active: false,
            live: true,
        });
        expect(callInvite(invite())!.live).toBeNull();
        expect(callInvite(invite({ state: 'something new' }))!.state).toBe('pending');
        expect(callInvite(invite({}, { retracted: true }))).toBeNull();
        expect(callInvite({ ...invite(), content: { type: 'text', body: 'hi' } })).toBeNull();
    });

    it('reads as a group call in the chat list', () => {
        expect(cardPreview(invite())).toBe('Group call');
        expect(cardPreview(invite({ video: true }))).toBe('Video group call');
        expect(messagePreview(invite(), true)).toBe('mira: Group call');
    });
});

describe('what an invite offers', () => {
    it('Join and Decline while pending, Join alone for our own', () => {
        expect(inviteActions(inv(), false)).toEqual({ join: true, decline: true, leave: false });
        expect(inviteActions(inv({ live: true }), true)).toEqual({ join: true, decline: false, leave: false });
    });

    it('Leave while we are in it, and nothing else', () => {
        expect(inviteActions(inv({ active: true, state: 'joined', live: true }), false)).toEqual({ join: false, decline: false, leave: true });
    });

    it('Join again into a call that is still on, after leaving, declining or answering elsewhere', () => {
        for (const state of ['joined', 'declined', 'elsewhere'] as const) {
            expect(inviteActions(inv({ state, live: true }), false)).toEqual({ join: true, decline: false, leave: false });
            expect(inviteActions(inv({ state, live: null }), false)).toEqual({ join: false, decline: false, leave: false });
        }
    });

    it('nothing for a call that is over, called off, or has no room', () => {
        expect(inviteActions(inv({ live: false }), false)).toEqual({ join: false, decline: false, leave: false });
        expect(inviteActions(inv({ state: 'ended' }), false)).toEqual({ join: false, decline: false, leave: false });
        expect(inviteActions(inv({ state: 'missed' }), false)).toEqual({ join: false, decline: false, leave: false });
        expect(inviteActions(inv({ room: '' }), false)).toEqual({ join: false, decline: false, leave: false });
    });
});

describe('the legs', () => {
    it('a row with a room is a leg; a one-to-one call is not', () => {
        expect(isLeg({ group: 'call-1@muc.another.im' })).toBe(true);
        expect(isLeg({ group: '' })).toBe(false);
        expect(isLeg({})).toBe(false);
    });
});

describe('the row', () => {
    async function draw(m: Message, inviter = ''): Promise<AimCallInviteRow> {
        const el = document.createElement('aim-call-invite-row') as AimCallInviteRow;
        el.message = m;
        el.acc = ACC;
        el.chat = ROOM;
        el.inviter = inviter;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    const buttons = (el: AimCallInviteRow) => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.dataset.action);
    const words = (el: AimCallInviteRow) => el.shadowRoot!.querySelector('.card')!.textContent!.replace(/\s+/g, ' ').trim();

    it('says who invites, with Decline and Join', async () => {
        const el = await draw(invite(), 'Mira');
        expect(words(el)).toContain('Group call');
        expect(words(el)).toContain('Mira invites you');
        expect(buttons(el)).toEqual(['decline', 'join']);
        expect(el.shadowRoot!.querySelector('.card')!.getAttribute('aria-label')).toBe('Group call');
    });

    it('says we are in it, with Leave', async () => {
        const el = await draw(invite({ state: 'joined', active: true, live: true, video: true }));
        expect(words(el)).toContain('Video group call');
        expect(words(el)).toContain('You are in this call');
        expect(buttons(el)).toEqual(['leave']);
    });

    // Issue #253 K154: after leaving a call that goes on, the card said "You joined".
    it('says we left a call that goes on, with Join again', async () => {
        const el = await draw(invite({ state: 'joined', active: false, live: true }));
        expect(words(el)).toContain('You left');
        expect(words(el)).not.toContain('You joined');
        expect(buttons(el)).toEqual(['join']);
    });

    it('says it is over, with no button', async () => {
        const el = await draw(invite({ state: 'ended' }));
        expect(words(el)).toContain('Call ended');
        expect(buttons(el)).toEqual([]);
        expect(el.shadowRoot!.querySelector('.glyph--over')).not.toBeNull();
    });

    it('our own: who started it', async () => {
        const el = await draw(invite({ live: true }, { is_outgoing: true }));
        expect(words(el)).toContain('You started a group call');
        expect(words(el)).toContain('In progress');
        expect(buttons(el)).toEqual(['join']);
    });

    it('names the server of a call held in a room of its own, and not of the chat\'s own room', async () => {
        const el = await draw(invite(), 'Mira');
        expect(words(el)).toContain('Call room on muc.another.im');
        const own = await draw(invite({ room: ROOM }), 'Mira');
        expect(own.shadowRoot!.querySelector('.where')).toBeNull();
    });

    it('Join asks before entering a room we are not in; No sends nothing, the chat\'s own room is joined at once', async () => {
        const joins: unknown[] = [];
        const answers: boolean[] = [false, true];
        const titles: string[] = [];
        const store = {
            api: { wire: { groupcall: { join: async (a: unknown) => void joins.push(a) } } },
            ui: {
                toast: () => {},
                confirm: async (o: { title: string; text?: string }) => {
                    titles.push(`${o.title} ${o.text ?? ''}`);
                    return answers.shift() ?? false;
                },
            },
        } as unknown as Store;
        const el = await draw(invite(), 'Mira');
        el.store = store;
        const join = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button[data-action="join"]')!.click();
        join();
        await waitUntil(() => titles.length === 1);
        await waitUntil(() => !el.shadowRoot!.querySelector('button[disabled]'));
        expect(joins).toEqual([]);
        expect(titles[0]).toContain('Join this call?');
        expect(titles[0]).toContain('muc.another.im');
        join();
        await waitUntil(() => joins.length === 1);
        expect(joins[0]).toEqual({ acc: ACC, chat: ROOM, message_id: 'r500', video: false });
        const inRoom = await draw(invite({ room: ROOM }));
        inRoom.store = store;
        inRoom.shadowRoot!.querySelector<HTMLButtonElement>('button[data-action="join"]')!.click();
        await waitUntil(() => joins.length === 2);
        expect(titles).toHaveLength(2);
    });

    it('draws nothing for a row that is not an invite', async () => {
        const el = await draw({ ...invite(), content: { type: 'text', body: 'hi' } });
        expect(el.shadowRoot!.querySelector('.card')).toBeNull();
    });
});

describe('answering', () => {
    it('a refused join is a toast', async () => {
        const toasts: string[] = [];
        const store = {
            api: { wire: { groupcall: { join: async () => Promise.reject(new Error('calls are unavailable')) } } },
            ui: { toast: (text: string) => toasts.push(text) },
        } as unknown as Store;
        await joinGroupCall(store, ACC, ROOM, 'r500');
        expect(toasts).toEqual(['Could not join the call: calls are unavailable']);
    });

    it('on Android the microphone is asked for before the join, and one refused is said', async () => {
        const order: string[] = [];
        let granted = true;
        const g = globalThis as { AndroidShell?: unknown };
        g.AndroidShell = fakeAndroidShell({
            requestCallPermissions: (video: boolean) => {
                order.push(`ask ${video}`);
                queueMicrotask(() => androidCallbacks().__anotherCallPermission?.(granted));
            },
        });
        try {
            const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
            await backend.start();
            const store = new Store(backend);
            await store.begin();
            const request = backend.request.bind(backend);
            vi.spyOn(backend, 'request').mockImplementation(((module: string, method: string, args: Args) => {
                if (module !== 'groupcall' || method !== 'join') return request(module, method, args);
                order.push('join');
                return Promise.resolve('');
            }) as typeof backend.request);
            vi.spyOn(store.ui, 'toast').mockImplementation((text: string) => void order.push(text));
            await joinGroupCall(store, ACC, ROOM, 'r500');
            expect(order).toEqual(['ask false', 'join']);
            order.length = 0;
            granted = false;
            await muxVoice(store).join(ACC, 'voice@conference.another.im');
            expect(order).toEqual(['ask false', 'Microphone access is off for another.im.', 'join']);
        } finally {
            delete g.AndroidShell;
        }
    });

    it.each([
        ['its words', () => new Error("groupcall.join: the contact's client cannot encrypt a call, and it does not go unencrypted unless you allow it")],
        ['its code', () => new BackendError('groupcall', 'join', 'звонок не шифруется', 'TACKY GROUPCALL ENCRYPTED')],
    ])("a call libtacky can tell (by %s) would not be encrypted is asked about before joining: no joins nothing, Call anyway joins with allow_clear", async (_how, refused) => {
        const joins: unknown[] = [];
        let answer = false;
        const asked: string[] = [];
        const store = {
            api: {
                wire: {
                    groupcall: {
                        join: async (a: Record<string, unknown>) => {
                            joins.push(a);
                            if (!a.allow_clear) throw refused();
                            return null;
                        },
                    },
                },
            },
            ui: {
                toast: () => undefined,
                confirm: async (o: { title: string }) => {
                    asked.push(o.title);
                    return answer;
                },
            },
            state: { calls: {} },
        } as unknown as Store;
        await joinGroupCall(store, ACC, ROOM, 'r500');
        expect(asked).toEqual(['Call without encryption?']);
        expect(joins).toHaveLength(1);
        answer = true;
        await joinGroupCall(store, ACC, ROOM, 'r500');
        expect(joins).toHaveLength(3);
        expect(joins[2]).toEqual({ acc: ACC, chat: ROOM, message_id: 'r500', video: false, allow_clear: true });
    });

    it('in the room: Join, then Leave, through groupcall, the row following', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(ROOM);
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
        // As the app shell hands them over.
        await waitUntil(() => store.state.messages.some((m) => m.content?.type === 'call_invite'));
        view.messages = store.state.messages;
        store.subscribe((st) => (view.messages = st.messages));
        document.body.appendChild(view);
        await waitUntil(() => !!view.shadowRoot!.querySelector('aim-call-invite-row'));
        const row = view.shadowRoot!.querySelector('aim-call-invite-row') as AimCallInviteRow;
        await row.updateComplete;
        const press = (action: string) => row.shadowRoot!.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!.click();
        const frames = (n: string) => sent.filter((f) => f[0] === 'groupcall' && f[1] === n).map((f) => f[2]);
        // A hosted call's room is not the group chat: Join asks first.
        const asked = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        press('join');
        await waitUntil(() => frames('join').length > 0);
        expect(asked).toHaveBeenCalledTimes(1);
        expect(frames('join')[0]).toEqual({ acc: s.activeAccount, chat: ROOM, message_id: row.message!.id, video: false });
        await waitUntil(() => !!row.shadowRoot!.querySelector('button[data-action="leave"]'));
        press('leave');
        await waitUntil(() => frames('leave').length > 0);
        expect(frames('leave')[0]).toEqual({ acc: s.activeAccount, jid: 'call-7f3a@muc.another.im' });
        await waitUntil(() => !!row.shadowRoot!.querySelector('button[data-action="join"]'));
        await backend.stop();
    });
});
