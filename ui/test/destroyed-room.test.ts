// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { roomGate, roomStatusLine } from '../src/state/chat-actions.js';
import { destroyedRooms } from '../src/state/destroyed-rooms.js';
import { Store } from '../src/state/store.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/muc-details.js';
import { waitUntil } from './timing.js';

/*
 * A destroyed room (interop issue 1, comment 1015: the owner destroyed it,
 * the row stayed as if nothing happened, and the next sign-in made it
 * again): on `muc <Destroyed>` -- and libtacky 1.2.2's `muc <Gone>`, a room
 * found not there when it went to join it by itself -- the room's chat says
 * "This room was destroyed" in its header and over the composer, with
 * Remove (`bookmarks remove`, the chat closed) and, when the owner named a
 * new room, "Go to the new room" (joined and opened); no Join, which would
 * make it again. The row menu says it too, and the row's name is struck.
 */

const ROOM = 'tacky@conference.another.im';
const ALT = 'tacky2@conference.another.im';

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

type Shadowed = HTMLElement & { updateComplete: Promise<unknown>; shadowRoot: ShadowRoot };

function room(over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid: `${ROOM}?join`,
        name: 'tacky',
        groupchat: true,
        autojoin: false,
        approved: true,
        groups: [],
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        room_state: 'idle',
        ...over,
    } as ChatEntry;
}

describe('the destroyed rooms', () => {
    async function store() {
        const transport = new MockTransport({ autoScript: false });
        let inject: (f: InboundFrame) => void = () => undefined;
        const start = transport.start.bind(transport);
        transport.start = (fn) => {
            inject = fn;
            return start(fn);
        };
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const s = new Store(backend);
        const d = destroyedRooms(s);
        const event = (name: string, args: Record<string, JsonValue>) => inject(['event', 'muc', name, args]);
        return { d, event, done: () => backend.stop() };
    }

    it('marks a room on <Destroyed> with its new room and reason, and on <Gone>; a join that gets in clears it', async () => {
        const { d, event, done } = await store();
        const seen = vi.fn();
        d.subscribe(seen);
        event('Destroyed', { acc: 'ann@another.im', jid: ROOM, altRoom: `${ALT}?join`, reason: 'moved' });
        expect(d.get('ann@another.im', `${ROOM}?join`)).toEqual({ altRoom: ALT, reason: 'moved' });
        expect(d.get('ann@another.im', 'TACKY@conference.another.im')).toEqual({ altRoom: ALT, reason: 'moved' });
        expect(d.get('bob@another.im', ROOM)).toBeUndefined();
        // libtacky's <Gone> at the next sign-in keeps the venue the destroy named.
        event('Gone', { acc: 'ann@another.im', jid: ROOM, error: 'item-not-found' });
        expect(d.get('ann@another.im', ROOM)?.altRoom).toBe(ALT);
        event('Gone', { acc: 'ann@another.im', jid: 'other@conference.another.im', error: 'gone' });
        expect(d.get('ann@another.im', 'other@conference.another.im')).toEqual({ altRoom: '', reason: '' });
        event('Joined', { acc: 'ann@another.im', jid: ROOM, nick: 'ann' });
        expect(d.get('ann@another.im', ROOM)).toBeUndefined();
        expect(seen).toHaveBeenCalledTimes(4);
        d.forget('ann@another.im', ROOM);
        expect(seen).toHaveBeenCalledTimes(4);
        await done();
    });

    it('gates the room whatever the connection, never once we are in it again, and says so in the row menu', () => {
        const end = { altRoom: ALT, reason: '' };
        expect(roomGate(room(), true, false, end)).toEqual({ why: 'This room was destroyed.', failed: false, nick: false, destroyed: end });
        expect(roomGate(room(), false, false, end)?.destroyed).toEqual(end);
        expect(roomGate(room({ room_state: 'joined' }), true, false, end)).toBeNull();
        expect(roomGate(room({ room_state: 'joining' }), true, false, end)).toBeNull();
        expect(roomGate(room({ groupchat: false, jid: 'a@b' }), true, false, end)).toBeNull();
        expect(roomStatusLine(room({ room_state: 'error' }), false, end)).toBe('This room was destroyed');
        expect(roomStatusLine(room({ room_state: 'error' }))).toBe('Join failed');
    });
});

/** The mock backend with the room open, as muc-join-gate.test.ts has it. */
async function page() {
    const transport = new MockTransport({ autoScript: false });
    let inject: (f: InboundFrame) => void = () => undefined;
    const start = transport.start.bind(transport);
    transport.start = (fn) => {
        inject = fn;
        return start(fn);
    };
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    destroyedRooms(store);
    await store.begin();
    await store.openChat(ROOM);
    const chat = store.state.openChat;
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await waitUntil(() => store.state.connState[store.state.activeAccount] === 'connected');
    // The room on screen is read up to its newest message (`chats view`), and
    // the mock answers it by saying the row again, its own `joined` with
    // unread 0: on a loaded machine that came after a test's restated row and
    // undid it (the gate gone, the header back to the room's line). Wait for
    // it first, so the rows a test says are the last word.
    await waitUntil(() => store.state.chats.find((c) => c.jid === store.state.openChat)?.unread === 0);
    const acc = store.state.activeAccount;
    const gate = () => view.shadowRoot!.querySelector('aim-room-gate') as Shadowed | null;
    const redraw = async () => {
        await settle(60);
        await view.updateComplete;
        await gate()?.updateComplete;
    };
    const row = (over: Partial<ChatEntry>) => {
        const now = store.state.chats.find((c) => c.jid === chat)!;
        const { acc: _acc, ...item } = { ...now, ...over } as ChatEntry & { acc?: string };
        inject(['event', 'chatlist', 'Item', { acc, item: item as unknown as JsonValue }]);
    };
    const event = (module: string, name: string, args: Record<string, JsonValue>) => inject(['event', module, name, args]);
    const line = () => view.shadowRoot!.querySelector('header .subject')?.textContent?.trim();
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    await redraw();
    return { store, acc, chat, view, frames, gate, row, event, line, redraw, done };
}

describe('a destroyed room on screen', () => {
    it('says so in the header and over the composer, and goes to the new room the owner named', async () => {
        const p = await page();
        p.row({ room_state: 'idle', autojoin: false });
        p.event('muc', 'Destroyed', { acc: p.acc, jid: ROOM, altRoom: ALT, reason: 'moved' });
        await p.redraw();
        expect(p.line()).toBe('This room was destroyed');
        const gate = p.gate()!;
        expect(gate.shadowRoot.querySelector('.why')!.textContent).toBe('This room was destroyed.');
        expect(gate.shadowRoot.querySelector('.join')).toBeNull();
        const alt = gate.shadowRoot.querySelector<HTMLButtonElement>('.alt')!;
        expect(alt.textContent!.trim()).toBe('Go to the new room');
        alt.click();
        await settle();
        expect(p.frames('bookmarks', 'item')).toContainEqual(expect.objectContaining({ jid: ALT, autojoin: 1 }));
        await p.done();
    });

    it('removes the bookmark and closes the chat on Remove; a room found gone offers no new room', async () => {
        const p = await page();
        p.row({ room_state: 'error', room_error: 'item-not-found', autojoin: true });
        p.event('muc', 'Gone', { acc: p.acc, jid: ROOM, error: 'item-not-found' });
        await p.redraw();
        const gate = p.gate()!;
        expect(gate.shadowRoot.querySelector('.why')!.textContent).toBe('This room was destroyed.');
        expect(gate.shadowRoot.querySelector('.alt')).toBeNull();
        gate.shadowRoot.querySelector<HTMLButtonElement>('.remove')!.click();
        expect(p.frames('bookmarks', 'remove')).toContainEqual(expect.objectContaining({ jid: ROOM }));
        expect(p.frames('chatlist', 'close')).toContainEqual(expect.objectContaining({ jid: p.chat }));
        await p.done();
    });

    it('is a room like any other again once a join of ours gets in', async () => {
        const p = await page();
        p.event('muc', 'Destroyed', { acc: p.acc, jid: ROOM, altRoom: '', reason: '' });
        p.row({ room_state: 'idle', autojoin: false });
        await p.redraw();
        expect(p.gate()!.shadowRoot.querySelector('.remove')).not.toBeNull();
        p.row({ room_state: 'joined', autojoin: true });
        p.event('muc', 'Joined', { acc: p.acc, jid: ROOM, nick: 'ann' });
        await p.redraw();
        expect(p.gate()).toBeNull();
        expect(p.line()).not.toBe('This room was destroyed');
        await p.done();
    });

    it('says so on the room page too, with Remove', async () => {
        const p = await page();
        p.row({ room_state: 'idle', autojoin: false });
        p.event('muc', 'Destroyed', { acc: p.acc, jid: ROOM, altRoom: '', reason: '' });
        await p.redraw();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.store = p.store;
        el.acc = p.acc;
        el.jid = p.chat;
        document.body.appendChild(el);
        await settle();
        await el.updateComplete;
        const gate = el.shadowRoot!.querySelector('aim-room-gate') as Shadowed;
        await gate.updateComplete;
        expect(gate.shadowRoot.querySelector('.why')!.textContent).toBe('This room was destroyed.');
        expect(gate.shadowRoot.querySelector('.remove')).not.toBeNull();
        el.remove();
        await p.done();
    });

    it("the mock's destroy_room leaves the room idle with autojoin off, as libtacky 1.2.2 does, and tells <Destroyed>", async () => {
        const p = await page();
        await p.store.api.wire.muc.destroy_room({ acc: p.acc, jid: ROOM, altRoom: ALT, reason: 'moved' });
        await waitUntil(() => !!destroyedRooms(p.store).get(p.acc, ROOM));
        const now = p.store.state.chats.find((c) => c.jid === p.chat)!;
        expect([now.room_state, now.autojoin]).toEqual(['idle', false]);
        expect(destroyedRooms(p.store).get(p.acc, ROOM)).toEqual({ altRoom: ALT, reason: 'moved' });
        await p.done();
    });
});
