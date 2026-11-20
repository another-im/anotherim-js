import { describe, expect, it } from 'vitest';
import { mentionSource, uriJid } from '../src/state/mentions.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * The @-picker's people for a room: the occupants the room lists (asked
 * once, ourselves left out, each with what is known of them), one source per
 * room kept for the next composer, the four most recent rooms at most.
 */

const ACC = 'me@example.net';
const room = (n: number) => ({ jid: `room${n}@muc.example.net`, groupchat: true });

describe('the room people the picker offers', () => {
    it('asks the room once and offers its occupants but ourselves, with jid, id and role where known', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(1))!;
        expect(src.room).toBe('room1@muc.example.net');
        expect(src.people()).toEqual([]);
        expect(transport.calls('muc', 'people')).toHaveLength(1);
        let told = 0;
        src.subscribe(() => told++);
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'me', role: 'participant' },
            { nick: 'Ann Lee', jid: 'ann@example.net/phone', occupant_id: 'occ-ann', role: 'moderator' },
            { nick: 'Bob' },
            { nick: '' },
        ]));
        await flush();
        expect(told).toBeGreaterThan(0);
        expect(src.people()).toEqual([{ nick: 'Ann Lee', jid: 'ann@example.net', occupant_id: 'occ-ann', role: 'moderator' }, { nick: 'Bob' }]);
        expect(transport.calls('muc', 'people')).toHaveLength(1);
    });

    it('asks for the recent senders too, and offers the absent after those here, by occupant id and address where known (the user, 2026-11-20)', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(7))!;
        src.people();
        expect(transport.calls('muc', 'people')[0]![0]).toMatchObject({ jid: 'room7@muc.example.net', senders: true });
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'me', role: 'participant', self: true },
            { nick: 'Zed', role: 'participant' },
            { nick: 'Ann', present: false, occupant_id: 'occ-ann', jid: 'ann@example.net' },
            { nick: 'Zed', present: false },
            { nick: '', present: false, jid: 'tiiu@example.net' },
        ]));
        await flush();
        expect(src.people()).toEqual([
            { nick: 'Zed', role: 'participant' },
            { nick: 'Ann', occupant_id: 'occ-ann', jid: 'ann@example.net', absent: true },
            { nick: 'tiiu', jid: 'tiiu@example.net', absent: true },
        ]);
    });

    it("gives the hats of whoever wrote under a nick, here or away, for the room's author lines", async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(8))!;
        expect(src.hatsOf!('Ann')).toBeUndefined();
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'Ann', also: ['Ann-phone'], hats: [{ uri: 'urn:h', title: 'Host' }] },
            { nick: 'Bob', present: false, hats: [{ uri: 'urn:d', title: 'Docs' }] },
        ]));
        await flush();
        expect(src.hatsOf!('Ann-phone')!.map((h) => h.title)).toEqual(['Host']);
        expect(src.hatsOf!('Bob')!.map((h) => h.title)).toEqual(['Docs']);
        expect(src.hatsOf!('Nobody')).toBeUndefined();
    });

    it('keeps one source per room for the next composer, and lets the oldest of five go', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const first = mentionSource(store, ACC, room(1))!;
        first.people();
        expect(mentionSource(store, ACC, { jid: 'room1@muc.example.net?join', groupchat: true })).toBe(first);
        for (const n of [2, 3, 4]) mentionSource(store, ACC, room(n));
        // Asked again, a room is the most recent.
        expect(mentionSource(store, ACC, room(1))).toBe(first);
        const two = mentionSource(store, ACC, room(2))!;
        mentionSource(store, ACC, room(1));
        mentionSource(store, ACC, room(5));
        // 3 went (oldest); 2 and 1 stay.
        expect(mentionSource(store, ACC, room(2))).toBe(two);
        expect(mentionSource(store, ACC, room(1))).toBe(first);
        // The room let go hears no more: its occupants never come back to the old source.
        transport.sent = [];
        const three = mentionSource(store, ACC, room(3))!;
        three.people();
        expect(transport.calls('muc', 'people').map(([a]) => a.jid)).toEqual(['room3@muc.example.net']);
    });

    it('has no picker outside a room or without an account', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        expect(mentionSource(store, ACC, { jid: 'ann@example.net', groupchat: false })).toBeNull();
        expect(mentionSource(store, '', room(1))).toBeNull();
        expect(mentionSource(store, ACC, null)).toBeNull();
    });
});

describe('uriJid', () => {
    it('undoes the escapes, keeping a JID whose escapes are broken as written', () => {
        expect(uriJid('xmpp:room@muc.x/Ann%20Lee?join')).toBe('room@muc.x/Ann Lee');
        expect(uriJid('xmpp:room@muc.x/100%')).toBe('room@muc.x/100%');
        expect(uriJid('https://x')).toBe('');
    });
});
