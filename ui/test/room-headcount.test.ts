// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { hereCount, hereTip, membersTip, roomHeadcount, roomSubtitle } from '../src/state/room-headcount.js';
import { memberTotals } from '../src/state/muc-room.js';
import type { Occupant } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * The line under a room's name (the user, 2026-10-25: "In room we may show
 * the description or what do we have in room metadata; if no
 * description/etc we can show here count of members"): its subject, else
 * its description, else how many are in it, else its bare address.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

const person = (nick: string, jid = '') => ({ nick, role: 'participant', affiliation: 'none', show: '', status: '', ...(jid ? { jid } : {}) });

describe('roomSubtitle', () => {
    it('is the subject, one line, else "No topic set"', () => {
        expect(roomSubtitle({ subject: 'Stage 5', description: 'The lobby', count: 7 }, `${ROOM}?join`)).toBe('Stage 5');
        expect(roomSubtitle({ subject: 'Stage 5\n\nis  the crux', description: '', count: null }, ROOM)).toBe('Stage 5 is the crux');
        expect(roomSubtitle({ subject: '  ', description: 'The lobby', count: 7 }, ROOM)).toBe('No topic set');
        expect(roomSubtitle(null, `${ROOM}?join`)).toBe('No topic set');
    });

    /*
     * 0.10.0-rc2 (the owner, 2026-12-14): discuss@ said "25 members" under
     * its name on the desktop and "31 members" on a phone, with 12 people
     * in it -- the count was those here plus whoever that device's absent
     * roster had collected, not the room's members. The line under the
     * name never counts anyone.
     */
    it('never shows a member count, whatever is known of the room', () => {
        for (const about of [
            { subject: '', description: '', count: 25, online: 12, active: 25 },
            { subject: '', description: 'The lobby', count: 31, online: 25 },
            { subject: '', description: '', count: null, online: 12 },
            { subject: '', description: '', count: 1 },
        ]) {
            const line = roomSubtitle(about, ROOM);
            expect(line).toBe('No topic set');
            expect(line).not.toMatch(/\d/);
        }
    });
});

describe('RoomHeadcount.about', () => {
    async function watched() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.sent = [];
        const rc = roomHeadcount(store);
        let news = 0;
        rc.subscribe(() => news++);
        expect(rc.about(ACC, `${ROOM}?join`)).toEqual({ subject: '', description: '', count: null, online: null, active: null });
        return { transport, rc, news: () => news };
    }

    it('fills from the room: its subject and occupants, and room_info for the description', async () => {
        const { transport, rc, news } = await watched();
        expect(transport.calls('muc', 'room_info')[0]![0]).toEqual({ acc: ACC, jid: ROOM });
        // The headcount's read and the room's own (whether it shows real JIDs) both get the answer.
        for (const [, token] of transport.calls('muc', 'room_info')) {
            transport.deliver(['result', token!, { jid: ROOM, fetched: true, description: 'The lobby', occupants: 9 } as JsonValue]);
        }
        await flush();
        // Not joined yet: the room's own count stands in.
        expect(rc.about(ACC, ROOM)).toEqual({ subject: '', description: 'The lobby', count: 9, online: null, active: null });
        transport.answer('muc', 'people', peopleAnswer([person('ann', ACC), person('bob', 'bob@x')]));
        transport.answer('muc', 'get_subject', 'Stage 5');
        await flush();
        expect(rc.about(ACC, ROOM)).toEqual({ subject: 'Stage 5', description: 'The lobby', count: 2, online: 2, active: 2 });
        expect(rc.count(ACC, ROOM)).toBe(2);
        expect(news()).toBeGreaterThanOrEqual(3);
        // A new subject, and a new description after a configuration change.
        transport.event('muc', 'Subject', { acc: ACC, jid: ROOM, subject: '' });
        transport.event('muc', 'RoomInfo', { acc: ACC, jid: ROOM, info: { jid: ROOM, fetched: true, description: 'Upstairs' } });
        await flush();
        expect(rc.about(ACC, ROOM)).toEqual({ subject: '', description: 'Upstairs', count: 2, online: 2, active: 2 });
        // Another room's word is not this one's.
        transport.event('muc', 'RoomInfo', { acc: ACC, jid: 'other@conference.another.im', info: { jid: 'x', fetched: true, description: 'No' } });
        await flush();
        expect(rc.about(ACC, ROOM)!.description).toBe('Upstairs');
        rc.dispose();
    });

    it('ignores a room that has not described itself', async () => {
        const { transport, rc } = await watched();
        transport.answer('muc', 'room_info', { jid: ROOM, fetched: false } as JsonValue);
        await flush();
        expect(rc.about(ACC, ROOM)).toEqual({ subject: '', description: '', count: null, online: null, active: null });
        rc.dispose();
    });

    it('counts every member, not who is online: the absent who belong too, and the count holds when one goes offline', async () => {
        const { transport, rc } = await watched();
        const absent = (nick: string, jid: string, extra: Record<string, unknown>) => ({ ...person(nick, jid), present: false, ...extra });
        transport.answer(
            'muc',
            'people',
            peopleAnswer([
                person('ann', ACC),
                person('bob', 'bob@x'),
                absent('cy', 'cy@x', { affiliation: 'member' }),
                absent('di', 'di@x', { affiliation: 'owner' }),
                absent('ed', 'ed@x', { subscribed: true }),
                // Known from their messages alone: not a member.
                absent('fi', 'fi@x', { sender: true }),
            ]),
        );
        await flush();
        expect(rc.about(ACC, ROOM)).toMatchObject({ count: 5, online: 2, active: 3 });
        // Bob leaves; a member, he is among the absent now: the count holds, the online goes down.
        const asked = transport.calls('muc', 'people').length;
        transport.event('muc', 'PeopleChanged', { acc: ACC, jid: ROOM });
        await vi.waitFor(() => expect(transport.calls('muc', 'people').length).toBeGreaterThan(asked), { timeout: 3000 });
        transport.answer(
            'muc',
            'people',
            peopleAnswer([
                person('ann', ACC),
                absent('bob', 'bob@x', { affiliation: 'member' }),
                absent('cy', 'cy@x', { affiliation: 'member' }),
                absent('di', 'di@x', { affiliation: 'owner' }),
                absent('ed', 'ed@x', { subscribed: true }),
            ]),
        );
        await flush();
        expect(rc.about(ACC, ROOM)).toMatchObject({ count: 5, online: 1, active: 2 });
        expect(roomSubtitle(rc.about(ACC, ROOM), ROOM)).toBe('No topic set');
        // The People button's number: who is here, the absent not counted.
        expect(rc.here(ACC, ROOM)).toBe(1);
        rc.dispose();
    });
});

describe('memberTotals and the tooltip', () => {
    const o = (nick: string, extra: Partial<Occupant> = {}): Occupant => ({ nick, caps: {} as Occupant['caps'], ...extra });

    it('dedupes by real JID and key, skips the ignored and those who only wrote here', () => {
        const here = [o('ann', { jid: 'ann@x/phone' }), o('bob', { jid: 'bob@x' }), o('troll', { jid: 'troll@x' })];
        const away = [
            o('ann2', { jid: 'ANN@x', present: false, affiliation: 'member' }),
            o('cy', { key: 'occ:1', present: false, affiliation: 'admin' }),
            o('cy', { key: 'occ:1', present: false, affiliation: 'admin' }),
            o('dee', { jid: 'dee@x', present: false, affiliation: 'outcast' }),
            o('eve', { jid: 'eve@x', present: false, sender: true }),
            o('fay', { jid: 'fay@x', present: false, subscribed: true }),
        ];
        expect(memberTotals(here, away, (p) => p.nick === 'troll')).toEqual({ online: 2, active: 3, total: 4 });
    });

    it('counts an occupant and their subscription under another nick once, by real JID or occupant id (issue 74)', () => {
        const here = [o('Maxх', { jid: 'assfg@x/phone' }), o('Lia', { occupant_id: 'occ-lia' })];
        const away = [
            o('Max', { jid: 'assfg@x', key: 'assfg@x', present: false, subscribed: true }),
            o('Li', { occupant_id: 'occ-lia', key: 'occ:occ-lia', present: false, subscribed: true }),
            o('Moe', { key: 'nick:Moe', present: false, subscribed: true }),
        ];
        expect(memberTotals(here, away, () => false)).toEqual({ online: 2, active: 3, total: 3 });
        expect(memberTotals([o('Maxх', { occupant_id: 'occ-other' })], away.slice(1), () => false)).toEqual({ online: 1, active: 3, total: 3 });
    });

    it('says how many are active of how many, short; the total alone while active is not known (the owner, 2026-12-06)', () => {
        expect(membersTip(24, 18)).toBe('18 active · 24 total');
        expect(membersTip(46, 1)).toBe('1 active · 46 total');
        expect(membersTip(9, null)).toBe('9 members');
        expect(membersTip(null, 3)).toBe('');
        expect(membersTip(0, 0)).toBe('');
    });

    /*
     * The People button's number (the owner, 2026-12-06): who can be
     * reached and mentioned now -- here, any role, and the MUC/Sub
     * subscribers away; an absent member without a subscription only in
     * the total the line under the name and the members pane show.
     */
    it('counts as active those here and the subscribers away, not the members away without a subscription', () => {
        const here = [o('ann', { jid: 'ann@x', role: 'moderator' }), o('vis', { jid: 'vis@x', role: 'visitor' }), o('anon', { key: 'nick:anon' })];
        const away = [
            o('sub', { jid: 'sub@x', present: false, subscribed: true }),
            o('subm', { jid: 'subm@x', present: false, affiliation: 'member', subscribed: true }),
            o('mem', { jid: 'mem@x', present: false, affiliation: 'member' }),
            o('own', { jid: 'own@x', present: false, affiliation: 'owner' }),
            o('wrote', { jid: 'wrote@x', present: false, sender: true }),
        ];
        expect(memberTotals(here, away, () => false)).toEqual({ online: 3, active: 5, total: 7 });
        // Nobody here: only the subscribers can be reached.
        expect(memberTotals([], away, () => false)).toEqual({ online: 0, active: 2, total: 4 });
    });

    it('counts one person once in active and total: two devices here, here and subscribed, subscribed and a member under two nicks', () => {
        const here = [o('ann', { jid: 'ann@x/phone', key: 'ann@x' }), o('ann-pc', { jid: 'ann@x/pc', key: 'ann@x' }), o('bo', { occupant_id: 'occ-bo' })];
        const away = [
            // Here under another nick and subscribed: the occupant only.
            o('ann-old', { jid: 'ann@x', present: false, subscribed: true }),
            o('bo-old', { occupant_id: 'occ-bo', present: false, affiliation: 'member' }),
            // Listed twice away: a bare member row before the subscription row is still one reachable person.
            o('cy', { jid: 'cy@x', present: false, affiliation: 'member' }),
            o('cy2', { jid: 'cy@x', present: false, subscribed: true }),
            o('di', { jid: 'di@x', present: false, affiliation: 'member' }),
            o('di', { jid: 'di@x', present: false, affiliation: 'member' }),
        ];
        expect(memberTotals(here, away, () => false)).toEqual({ online: 2, active: 3, total: 4 });
    });

    it('leaves the ignored out of every number', () => {
        const here = [o('troll', { jid: 'troll@x' }), o('ann', { jid: 'ann@x' })];
        const away = [o('troll2', { jid: 'troll2@x', present: false, subscribed: true }), o('cy', { jid: 'cy@x', present: false, subscribed: true })];
        expect(memberTotals(here, away, (p) => p.nick.startsWith('troll'))).toEqual({ online: 1, active: 2, total: 2 });
    });
});

describe('hereCount and hereTip', () => {
    const o = (nick: string, extra: Partial<Occupant> = {}): Occupant => ({ nick, caps: {} as Occupant['caps'], ...extra });

    it('counts who is here, each person once, the ignored and the absent not counted', () => {
        const here = [o('ann', { jid: 'ann@x/phone' }), o('ann-pc', { jid: 'ann@x/pc' }), o('bob', { jid: 'bob@x' }), o('troll', { jid: 'troll@x' })];
        const away = [o('cy', { jid: 'cy@x', present: false, affiliation: 'member' }), o('di', { jid: 'di@x', present: false, subscribed: true })];
        expect(hereCount(here, away, (p) => p.nick === 'troll')).toBe(2);
        expect(hereCount([], away, () => false)).toBeNull();
        expect(hereTip(12)).toBe('12 here');
        expect(hereTip(null)).toBe('');
        expect(hereTip(0)).toBe('');
    });
});
