// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { roomGate } from '../src/state/chat-actions.js';
import { destroyedRooms } from '../src/state/destroyed-rooms.js';
import { roomRemovals } from '../src/state/room-removals.js';
import { chatRow, seededStore } from './seeded-store.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';

/*
 * Issue #299: kicked or banned, the room said only "You are not in this
 * room." with Join, as after a leave of our own. libtacky tells <Kicked> or
 * <Banned> with the actor and the reason and then our own <Left> with the
 * status codes; the room says how it put us out, by whom and why.
 */

const ANN = 'ann@another.im';
const ROOM = 'room@muc.another.im';
const row = (over: Partial<ChatEntry> = {}) => chatRow({ jid: `${ROOM}?join`, groupchat: true, autojoin: false, room_state: 'idle', ...over });

async function setup() {
    const { transport, store } = await seededStore({ [ANN]: [row()] });
    const r = roomRemovals(store);
    const muc = (name: string, args: Record<string, JsonValue> = {}) => transport.event('muc', name, { acc: ANN, jid: ROOM, ...args });
    const left = (...codes: number[]) => muc('Left', { nick: 'ann', involuntary: true, codes });
    const gate = (over: Partial<ChatEntry> = {}) => roomGate(row(over), true, false, undefined, r.get(ANN, `${ROOM}?join`));
    return { transport, store, r, muc, left, gate };
}

describe('a room that put us out', () => {
    it('says a kick: who, why, and Join', async () => {
        const { muc, left, gate } = await setup();
        muc('Kicked', { nick: 'ann', actor: 'vm-gajim', reason: 'kiwi kick' });
        left(307, 110);
        const said = { why: 'You were kicked from this room by vm-gajim.', reason: 'kiwi kick', failed: false, nick: false };
        expect(gate()).toEqual({ ...said, left: true });
        // An autojoin room reads `disconnected`.
        expect(gate({ room_state: 'disconnected', autojoin: true })).toEqual(said);
    });

    it('says a ban, and the way back is a try, not a plain Join', async () => {
        const { muc, left, gate } = await setup();
        muc('Banned', { nick: 'ann', actor: '', reason: '' });
        left(301, 110);
        expect(gate()).toEqual({ why: 'You were banned from this room.', failed: true, nick: false, left: true });
        // The refused try has its own words.
        expect(gate({ room_state: 'error', room_error: 'forbidden' })?.why).toBe('You are banned from this room.');
    });

    it('has words for the other ways of being put out', async () => {
        const { left, gate } = await setup();
        for (const [codes, why] of [
            [[321, 110], 'You are no longer a member of this room.'],
            [[322, 110], 'This room is now for members only.'],
            [[332, 110], "The room's server shut down."],
            [[307, 333, 110], 'The room lost its connection to you.'],
        ] as const) {
            left(...codes);
            expect(gate()).toEqual({ why, failed: false, nick: false, left: true });
        }
    });

    it("takes neither someone else's kick nor a lost stream for ours, and no other room's reason", async () => {
        const { transport, muc, left, gate, r } = await setup();
        muc('Kicked', { nick: 'bob', actor: 'mod', reason: 'spam' });
        expect(gate()?.why).toBe('You are not in this room.');
        left();
        expect(r.get(ANN, ROOM)).toBeUndefined();
        transport.event('muc', 'Kicked', { acc: ANN, jid: 'other@muc.another.im', nick: 'ann', actor: 'mod', reason: 'spam' });
        left(307);
        expect(r.get(ANN, ROOM)).toEqual({ how: 'kicked', actor: '', reason: '' });
    });

    it('is over once we are in again, or left by ourselves', async () => {
        const { muc, left, r } = await setup();
        left(307);
        muc('Joined', { nick: 'ann' });
        expect(r.get(ANN, ROOM)).toBeUndefined();
        left(307);
        muc('Left', { nick: 'ann', involuntary: false, codes: [110] });
        expect(r.get(ANN, ROOM)).toBeUndefined();
    });

    it('hears it of a room followed without being joined', async () => {
        const { transport, muc, gate } = await setup();
        muc('Banned', { nick: 'ann', actor: 'mod', reason: 'spam' });
        transport.event('mucsub', 'Unsubscribed', { acc: ANN, jid: ROOM, reason: 'banned' });
        expect(gate({ followed: true })).toMatchObject({ why: 'You were banned from this room by mod.', reason: 'spam', failed: true });
    });

    it("keeps a stranger's nick and reason to one short plain line", async () => {
        const { store, muc, left, r } = await setup();
        muc('Kicked', { nick: 'ann', actor: `\u202Eevil\n${'x'.repeat(500)}`, reason: `a\n\n\u0007b \u2067c${'😀'.repeat(500)}` });
        left(307);
        const got = r.get(ANN, ROOM)!;
        expect(got.actor.startsWith('evil xxx')).toBe(true);
        expect([...got.actor]).toHaveLength(64);
        expect(got.reason.startsWith('a b c😀')).toBe(true);
        expect([...got.reason]).toHaveLength(200);
        expect(got.reason.endsWith('😀…')).toBe(true);
        destroyedRooms(store);
        muc('Destroyed', { altRoom: '', reason: 'moved\nout' });
        expect(roomGate(row(), true, false, destroyedRooms(store).get(ANN, ROOM))).toMatchObject({ why: 'This room was destroyed.', reason: 'moved out' });
    });

    it('is on screen over the composer: the reason as text, "Try again" after a ban', async () => {
        const { transport, store, muc, left } = await setup();
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ANN;
        view.chat = store.state.chats.find((c) => c.jid === `${ROOM}?join`)!;
        document.body.appendChild(view);
        muc('Banned', { nick: 'ann', actor: 'mod', reason: '<img src=x>' });
        left(301, 110);
        await view.updateComplete;
        const gate = view.shadowRoot!.querySelector('aim-room-gate') as HTMLElement & { updateComplete: Promise<unknown> };
        await gate.updateComplete;
        const $ = (s: string) => gate.shadowRoot!.querySelector(s);
        expect($('.why')!.textContent).toBe('You were banned from this room by mod.');
        expect($('.reason')!.textContent).toBe('Reason: <img src=x>');
        expect($('img')).toBeNull();
        expect($('.join')!.textContent!.trim()).toBe('Try again');
        view.remove();
    });
});
