// @vitest-environment happy-dom
import { refusalOf } from '../src/state/room-refusals.js';
import { afterEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { DEFAULT_FAILURE, REFUSED_ROOMS, failureFor, parseFailures, splitCondition } from '../src/protocol/mock/fail.js';
import { joinFailure, roomGate, roomStatusLine } from '../src/state/chat-actions.js';
import { rawReason } from '../src/state/reason.js';
import type { ChatEntry } from '../src/protocol/model.js';

/*
 * `?fail=` and `mock.fail` (mock/fail.ts): a request refused on demand in
 * libtacky's shape, its reason the error frame's text as the UI reads it.
 */

const acc = ACCOUNT;
const ROOM = 'tacky@conference.another.im';
let rig: MockRig;
afterEach(async () => {
    await rig?.stop();
});

describe('the switch read', () => {
    it('takes rules with and without a reason, a comma inside a reason kept', () => {
        const rules = parseFailures('polls.send,muc.invite:forbidden: only members, and owners, may invite,calls.*:no relay');
        expect(Object.fromEntries(rules)).toEqual({
            'polls.send': DEFAULT_FAILURE,
            'muc.invite': 'forbidden: only members, and owners, may invite',
            'calls.*': 'no relay',
        });
        expect(failureFor(rules, 'calls', 'start')).toBe('no relay');
        expect(failureFor(rules, 'polls', 'close')).toBeUndefined();
    });

    it('never fails the mock itself, and skips words that are no module.method', () => {
        expect([...parseFailures('mock.fail,nonsense,,mock.*').keys()]).toEqual([]);
        expect(failureFor(parseFailures('mock.*'), 'mock', 'emit')).toBeUndefined();
    });

    it('splits a reason into its condition and its words', () => {
        expect(splitCondition('conflict: nick in use')).toEqual(['conflict', 'nick in use']);
        expect(splitCondition('remote-server-not-found')).toEqual(['remote-server-not-found', '']);
        expect(splitCondition('the server said no')).toEqual(['', 'the server said no']);
    });
});

describe('a refused request', () => {
    it('answers with an error frame whose text is the reason, shown without the method', async () => {
        rig = await mockRig({ fail: 'polls.send:not-acceptable: the room takes no polls,vcard.*' });
        const words = await rig.refused('polls', 'send', { acc, chat: ROOM, question: 'Q', options: ['a', 'b'] });
        expect(words).toBe('not-acceptable: the room takes no polls');
        let err: unknown;
        await rig.call('vcard', 'set_name', { acc, name: 'Ann' }).catch((e: unknown) => (err = e));
        expect(rawReason(err)).toBe(DEFAULT_FAILURE);
        // Anything not named is answered as ever.
        expect(await rig.call('setting', 'get', { key: 'theme' })).toBe('duck');
    });

    it('adds and takes back rules at run time with mock.fail, which is never refused', async () => {
        rig = await mockRig({ fail: 'mock.*' });
        expect(await rig.call('mock', 'fail', { method: 'setting.get', reason: 'internal-server-error' })).toEqual({ 'setting.get': 'internal-server-error' });
        expect(await rig.refused('setting', 'get', { key: 'theme' })).toBe('internal-server-error');
        expect(await rig.call('mock', 'fail', { method: 'setting.get', clear: 1 })).toEqual({});
        expect(await rig.call('setting', 'get', { key: 'theme' })).toBe('duck');
        await rig.call('mock', 'fail', { method: 'a.b,c.d' });
        expect(await rig.call('mock', 'fail', { clear: 1 })).toEqual({});
    });
});

describe('a refused room join', () => {
    function row(jid: string): ChatEntry {
        const rows = rig.seen('chatlist', 'Item').map((a) => a.item as unknown as ChatEntry);
        return rows.filter((r) => r.jid.replace(/\?join$/, '') === jid).at(-1)!;
    }

    it('puts the room in error with the condition and words, as bookmarks.tcl tells it', async () => {
        rig = await mockRig({ fail: 'bookmarks.force_join:conflict: That nickname is already in use' });
        await rig.tell('bookmarks', 'force_join', { acc, jid: ROOM });
        await rig.after(400);
        const r = row(ROOM);
        expect(r).toMatchObject({ room_state: 'error', room_error: 'conflict', room_reason: 'That nickname is already in use' });
        expect(rig.seen('bookmarks', 'RoomState').at(-1)).toMatchObject({ jid: ROOM, state: 'error', error: 'conflict' });
        expect(roomStatusLine(r)).toBe('Join failed: Someone in this room already uses your nickname.');
        expect(roomGate(r, true)).toMatchObject({ failed: true, nick: true });
    });

    it('keeps a new bookmark and refuses its join, and refuses muc.join with an error too', async () => {
        rig = await mockRig({ fail: 'bookmarks.item:registration-required,muc.join:forbidden' });
        await rig.tell('bookmarks', 'item', { acc, jid: 'club@conference.another.im', autojoin: 1 });
        await rig.after(400);
        expect(joinFailure(row('club@conference.another.im'))).toBe('This room is for members only.');
        expect(await rig.refused('muc', 'join', { acc, jid: ROOM, nick: 'ann' })).toBe('forbidden');
        await rig.after(400);
        expect(joinFailure(row(ROOM))).toBe('You may not join this room now.');
    });

    it('puts one room in each refusal with mock.refusedRooms, each worded apart', async () => {
        rig = await mockRig();
        const made = await rig.call<string[]>('mock', 'refusedRooms', { acc });
        expect(made).toHaveLength(REFUSED_ROOMS.length);
        // `full` and `faraway` are no gate: libtacky joins them again and keeps what is written (state/room-away.ts).
        const said = new Map(rig.seen('muc', 'Error').map((a) => [a.jid, refusalOf(String(a.stanza))]));
        const words = made.map((j) => roomGate(row(j), true, false, undefined, undefined, false, said.get(j))?.why ?? roomStatusLine(row(j)));
        expect(made.filter((j) => !roomGate(row(j), true)).map((j) => j.split('@')[0])).toEqual(['full', 'faraway']);
        expect(new Set(words).size).toBe(made.length);
        expect(words).toContain('The room did not let you in.');
        expect(words).toContain('You are banned from this room.');
        expect(words).toContain('You may not join this room now.');
        expect(words.some((w) => w.startsWith('You are not a member of this group on Telegram'))).toBe(true);
        expect(words).toContain('The server does not accept this nickname. Try one without emoji.');
        expect(words.some((w) => w.includes('🦆'))).toBe(true);
        expect(roomStatusLine(row(made.at(-1)!))).toBe('Join failed');
    });
});
