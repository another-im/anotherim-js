import { describe, expect, it } from 'vitest';
import { filterCandidates, mentionRooms, mentionSource, mentionsIn, uriJid } from '../src/state/mentions.js';
import { PEOPLE_READ_MS, PRESENCE_BATCH_MS } from '../src/state/muc-room.js';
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

    it('offers nobody away under our own nick: a member list may have us by another address', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(2))!;
        src.people();
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([{ nick: 'me', self: true }, { nick: 'me', jid: '1000@gw.example', present: false }, { nick: 'Bob', present: false }]));
        await flush();
        expect(src.people().map((c) => c.nick)).toEqual(['Bob']);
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
        transport.answer('muc', 'room_info', { fetched: true, non_anonymous: true });
        await flush();
        expect(src.people()).toEqual([
            { nick: 'Zed', role: 'participant' },
            { nick: 'Ann', occupant_id: 'occ-ann', jid: 'ann@example.net', absent: true },
            { nick: 'tiiu', jid: 'tiiu@example.net', absent: true, byJid: true },
        ]);
    });

    it('shows an absent member by the name libtacky gives where it is not the nick, finds them by it, and still mentions them by nick (the user, 2026-11-24)', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(15))!;
        src.people();
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'me', role: 'participant', self: true },
            { nick: '', present: false, jid: 'tiiu@example.net', name: 'Tiiu Tamm' },
            { nick: 'bmt', present: false, jid: 'bmt@example.net', name: 'bmt' },
        ]));
        transport.answer('muc', 'room_info', { fetched: true, non_anonymous: true });
        await flush();
        const people = src.people();
        expect(people).toEqual([
            { nick: 'tiiu', jid: 'tiiu@example.net', absent: true, byJid: true, name: 'Tiiu Tamm' },
            { nick: 'bmt', jid: 'bmt@example.net', absent: true },
        ]);
        expect(filterCandidates(people, 'tamm').map((c) => c.nick)).toEqual(['tiiu']);
    });

    it('never offers a nick-less absent member in a room that does not show real JIDs: their address would reach all who read', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(14))!;
        src.people();
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'Zed', role: 'participant' },
            { nick: '', present: false, jid: 'tiiu@example.net', occupant_id: 'occ-tiiu' },
            { nick: 'Old', present: false, jid: 'old@example.net' },
        ]));
        // Semi-anonymous (and unanswered is no better): not offered, nothing of the address to send.
        transport.answer('muc', 'room_info', { fetched: true, non_anonymous: false });
        await flush();
        expect(src.people().map((c) => c.nick)).toEqual(['Zed', 'Old']);
        expect(JSON.stringify(src.people())).not.toContain('tiiu');
        // The room says it is non-anonymous: offered, by address.
        transport.event('muc', 'RoomInfo', { acc: ACC, jid: src.room, info: { fetched: true, non_anonymous: true } });
        expect(src.people().find((c) => c.jid === 'tiiu@example.net')).toMatchObject({ nick: 'tiiu', byJid: true, absent: true });
    });

    it('names a nick-less absent member by address in a non-anonymous room, and keeps two people who share a name apart (RV18 M2)', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(9))!;
        src.people();
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'ann', jid: 'ann@other.example/pc', role: 'participant' },
            // Another Ann: her address's name is a nick someone here has.
            { nick: '', present: false, jid: 'ann@example.net', occupant_id: 'occ-ann' },
            // The same person as one here, by address: offered once.
            { nick: '', present: false, jid: 'ann@other.example' },
        ]));
        transport.answer('muc', 'room_info', { fetched: true, non_anonymous: true });
        await flush();
        const people = src.people();
        expect(people).toEqual([
            { nick: 'ann', jid: 'ann@other.example', role: 'participant' },
            { nick: 'ann', jid: 'ann@example.net', occupant_id: 'occ-ann', absent: true, byJid: true },
        ]);
        // The pick sends her address, never the guessed `room/ann` (someone else's nick here).
        const away = people[1]!;
        const sent = mentionsIn('@ann hi', [{ nick: away.nick, room: src.room, jid: away.jid!, occupant_id: away.occupant_id!, byJid: true }]);
        expect(sent).toEqual([{ begin: 0, end: 4, uri: 'xmpp:ann@example.net', occupant_id: 'occ-ann', jid: 'ann@example.net' }]);
        // Someone here is still named as the room names them.
        expect(mentionsIn('@ann hi', [{ nick: 'ann', room: src.room, jid: 'ann@other.example' }])[0]!.uri).toBe(`xmpp:${src.room}/ann`);
    });

    it("gives the hats of whoever wrote under a nick, here or away, for the room's author lines", async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(8))!;
        expect(src.hatsOf!('Ann')).toBeUndefined();
        // The author lines' read is the cheap one: no scan of the archive (RV18 M3).
        expect(transport.calls('muc', 'people').map(([a]) => a.senders)).toEqual([undefined]);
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

describe('the hats of a room\'s author lines (RV18 M3)', () => {
    it('reads the recent senders once per opening of the chat, not with each burst, and keeps those it found', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(11))!;
        const people = () => transport.calls('muc', 'people').map(([a]) => a.senders === true);
        src.hatsOf!('Ann');
        transport.answer('muc', 'people', peopleAnswer([{ nick: 'Ann', role: 'participant' }]));
        await flush();
        expect(people()).toEqual([false]);
        // The picker opens: one read with the senders, however often it refills.
        src.people();
        src.people();
        expect(people()).toEqual([false, true]);
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'Ann', role: 'participant' },
            { nick: 'Old', present: false, sender: true },
        ]));
        await flush();
        expect(src.people().map((c) => c.nick)).toEqual(['Ann', 'Old']);
        // A burst of presences: one read, without the senders, and Old stays offered.
        for (const nick of ['Bob', 'Cy', 'Dee']) {
            transport.event('muc', 'Presence', { acc: ACC, jid: src.room, nick, occupant: { nick, role: 'participant' } });
        }
        await new Promise((r) => setTimeout(r, PRESENCE_BATCH_MS + PEOPLE_READ_MS + 20));
        expect(people()).toEqual([false, true, false]);
        transport.answer('muc', 'people', peopleAnswer(['Ann', 'Bob', 'Cy', 'Dee'].map((nick) => ({ nick, role: 'participant' }))));
        await flush();
        expect(src.people().map((c) => c.nick)).toEqual(['Ann', 'Bob', 'Cy', 'Dee', 'Old']);
        expect(people()).toEqual([false, true, false]);
        // The chat opened again: the next picker reads them afresh.
        mentionRooms(store).opened(ACC, `${src.room}?join`);
        src.people();
        expect(people()).toEqual([false, true, false, true]);
    });

    it("tells the chats about a room only when its hats moved, naming the room", async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const told: string[] = [];
        mentionRooms(store).onHats((acc, r) => told.push(`${acc} ${r}`));
        const a = mentionSource(store, ACC, room(12))!;
        a.hatsOf!('Ann');
        transport.answer('muc', 'people', peopleAnswer([{ nick: 'Ann', role: 'participant', hats: [{ uri: 'urn:h', title: 'Host' }] }]));
        await flush();
        expect(told).toEqual([`${ACC} ${a.room}`]);
        // Presences that move no hats: nothing to redraw.
        transport.event('muc', 'Presence', { acc: ACC, jid: a.room, nick: 'Bob', occupant: { nick: 'Bob', role: 'participant' } });
        // Ann away, her presence carrying her hats as ever.
        transport.event('muc', 'Presence', { acc: ACC, jid: a.room, nick: 'Ann', occupant: { nick: 'Ann', role: 'participant', show: 'away', hats: [{ uri: 'urn:h', title: 'Host' }] } });
        await new Promise((r) => setTimeout(r, PRESENCE_BATCH_MS + 10));
        expect(told).toHaveLength(1);
        expect(a.hatsOf!('Ann')!.map((h) => h.title)).toEqual(['Host']);
        // Ann's hats changed: told again.
        transport.event('muc', 'Presence', { acc: ACC, jid: a.room, nick: 'Ann', occupant: { nick: 'Ann', role: 'participant', hats: [{ uri: 'urn:d', title: 'Docs' }] } });
        await new Promise((r) => setTimeout(r, PRESENCE_BATCH_MS + 10));
        expect(told).toEqual([`${ACC} ${a.room}`, `${ACC} ${a.room}`]);
    });

    it("finds a row's author by occupant id first: an old row does not wear the hats of whoever holds its nick now (RV18 L7)", async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const src = mentionSource(store, ACC, room(13))!;
        src.hatsOf!('Ann');
        transport.answer('muc', 'people', peopleAnswer([
            { nick: 'Ann', occupant_id: 'occ-new', hats: [{ uri: 'urn:h', title: 'Host' }] },
            { nick: 'Old', present: false, occupant_id: 'occ-old', hats: [{ uri: 'urn:d', title: 'Docs' }] },
        ]));
        await flush();
        expect(src.hatsOf!('Ann', 'occ-new')!.map((h) => h.title)).toEqual(['Host']);
        // The Ann who wrote this row was someone else.
        expect(src.hatsOf!('Ann', 'occ-gone')).toBeUndefined();
        // Found by id under the nick they had then.
        expect(src.hatsOf!('Ann', 'occ-old')!.map((h) => h.title)).toEqual(['Docs']);
        // No id on the row: by nick, as before.
        expect(src.hatsOf!('Ann')!.map((h) => h.title)).toEqual(['Host']);
    });
});
