import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MOCK_GATEWAY_ROOM, absentCaps, withCaps } from '../src/protocol/mock/rooms.js';

/*
 * The MUC side of the mock (protocol/mock/rooms.ts), as the room page, the
 * occupant menu and the join sheet ask it: the service's rooms, who is in
 * the tacky room and what the owner may do to them, affiliation lists, the
 * subject, a nick change, invitations, and the gateway's room.
 */

const acc = ACCOUNT;
const ROOM = 'tacky@conference.another.im';

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

type Occ = { nick: string; role: string; affiliation: string; jid?: string; caps: Record<string, boolean> };

describe('discovery', () => {
    it('lists the service\'s rooms and refuses a service it cannot reach', async () => {
        const rooms = await rig.call<Array<{ jid: string; occupants: number }>>('muc', 'discover_rooms', { acc, jid: 'conference.another.im' });
        expect(rooms.map((r) => r.jid)).toEqual(['discuss@conference.another.im', ROOM, 'pond@conference.another.im', 'tcl@conference.another.im', 'quiet@conference.another.im']);
        await expect(rig.refused('muc', 'discover_rooms', { acc, jid: 'muc.example.org' })).resolves.toBe('remote-server-not-found: muc.example.org');
        await expect(rig.call('bookmarks', 'default_nick', { acc })).resolves.toBe('ann');
    });

    it('says what a room is: its own members-only and non-anonymous, any other unknown', async () => {
        await expect(rig.call('muc', 'room_info', { acc, jid: ROOM })).resolves.toEqual({ jid: ROOM, fetched: true, members_only: true, non_anonymous: true, public: true, moderated: false, persistent: true, password_protected: false, features: ['urn:xmpp:hats:0', 'urn:xmpp:mucsub:0'] });
        await expect(rig.call('muc', 'room_info', { acc, jid: 'pond@conference.another.im' })).resolves.toMatchObject({ fetched: false, members_only: false });
    });
});

describe('a joined room', () => {
    it("gives its people as libtacky's `people` does: those here by group and nick, then the absent by name, with their hats", async () => {
        type P = { key: string; nick: string; present: boolean; group: string; hats?: Array<{ title: string }>; subscribed?: boolean };
        const answer = await rig.call<{ people: P[] }>('muc', 'people', { acc, jid: ROOM });
        const rows = answer.people.map((p) => [p.nick, p.group, p.present]);
        expect(rows).toEqual([
            ['ann', 'moderator', true],
            ['pavel', 'moderator', true],
            ['bot', 'participant', true],
            ['Kalev', 'participant', true],
            ['mira', 'participant', true],
            ['reed', 'visitor', true],
            ['ilmar', 'absent', false],
            ['kadri', 'absent', false],
            ['lena', 'absent', false],
            ['oskar', 'absent', false],
            ['Tiiu', 'absent', false],
        ]);
        expect(answer.people.find((p) => p.nick === 'pavel')!.hats!.map((h) => h.title)).toEqual(['Release captain']);
        expect(answer.people.find((p) => p.nick === 'oskar')).toMatchObject({ key: 'nick:oskar', subscribed: true });
    });

    it("gives the absent the owner's affiliation verbs by real JID (libtacky's AbsentCaps), never a role verb", async () => {
        type P = { nick: string; present: boolean; left?: number; sender?: boolean; caps: Record<string, boolean> };
        const answer = await rig.call<{ people: P[] }>('muc', 'people', { acc, jid: ROOM });
        const by = (nick: string) => answer.people.find((p) => p.nick === nick && !p.present)!;
        const roleVerbs = ['kick', 'make_moderator', 'revoke_moderator', 'grant_voice', 'revoke_voice'];
        for (const p of answer.people.filter((x) => !x.present)) for (const k of roleVerbs) expect(p.caps[k]).toBe(false);
        expect(by('Tiiu').caps).toMatchObject({ ban: true, make_member: true, make_owner: true, make_admin: false, grant_membership: false });
        expect(by('Tiiu').left).toBeGreaterThan(0);
        expect(by('ilmar').caps).toMatchObject({ ban: true, revoke_membership: true, make_admin: true, unsubscribe: false });
        expect(by('kadri').caps).toMatchObject({ unsubscribe: true, revoke_membership: true });
        // No real JID: nothing to name them by.
        expect(Object.values(by('oskar').caps).some(Boolean)).toBe(false);
        expect(by('lena')).toMatchObject({ sender: true });
    });

    it('changes an absent person\'s affiliation and subscription, their row following with PeopleChanged', async () => {
        type P = { nick: string; present: boolean; affiliation: string; subscribed?: boolean };
        const absent = async () => (await rig.call<{ people: P[] }>('muc', 'people', { acc, jid: ROOM })).people.filter((p) => !p.present);
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'ilmar@another.im', affiliation: 'admin' });
        await rig.after(100);
        expect(rig.seen('muc', 'PeopleChanged')).toContainEqual({ acc, jid: ROOM });
        expect((await absent()).find((p) => p.nick === 'ilmar')).toMatchObject({ affiliation: 'admin' });
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'tiiu@example.org', affiliation: 'outcast' });
        await rig.call('mucsub', 'unsubscribe_user', { acc, jid: ROOM, user_jid: 'kadri@example.org' });
        await rig.after(100);
        const now = await absent();
        expect(now.map((p) => p.nick)).not.toContain('Tiiu');
        expect(now.find((p) => p.nick === 'kadri')).toMatchObject({ affiliation: 'member', subscribed: false });
        await expect(rig.refused('mucsub', 'unsubscribe_user', { acc, jid: ROOM, user_jid: 'kadri@example.org' })).resolves.toBe('item-not-found');
    });

    it('runs the hats commands: list, put on, take off, make, destroy', async () => {
        type H = { uri: string; title: string; jid?: string };
        const hats = await rig.call<H[]>('muc', 'hats', { acc, jid: ROOM });
        expect(hats.map((h) => h.title)).toEqual(['Release captain', 'Docs']);
        await rig.call('muc', 'assign_hat', { acc, jid: ROOM, user: 'mira@example.org', uri: hats[1]!.uri });
        let worn = await rig.call<H[]>('muc', 'assigned_hats', { acc, jid: ROOM });
        expect(worn.map((w) => [w.jid, w.title])).toContainEqual(['mira@example.org', 'Docs']);
        await rig.call('muc', 'unassign_hat', { acc, jid: ROOM, user: 'mira@example.org', uri: hats[1]!.uri });
        worn = await rig.call<H[]>('muc', 'assigned_hats', { acc, jid: ROOM });
        expect(worn.map((w) => w.jid)).not.toContain('mira@example.org');
        await rig.call('muc', 'create_hat', { acc, jid: ROOM, uri: 'urn:uuid:x', title: 'Host' });
        await rig.call('muc', 'destroy_hat', { acc, jid: ROOM, uri: hats[0]!.uri });
        expect((await rig.call<H[]>('muc', 'hats', { acc, jid: ROOM })).map((h) => h.title)).toEqual(['Docs', 'Host']);
    });

    it('gives our nick, the subject and who is in, with what an owner may do to each', async () => {
        await expect(rig.call('muc', 'is_joined', { acc, jid: ROOM })).resolves.toBe(true);
        await expect(rig.call('muc', 'my_nick', { acc, jid: ROOM })).resolves.toBe('ann');
        await expect(rig.call('muc', 'get_subject', { acc, jid: ROOM })).resolves.toBe('Tacky in the browser -- stage 5 is the crux');
        const occ = await rig.call<Occ[]>('muc', 'occupants', { acc, jid: ROOM });
        const by = (nick: string) => occ.find((o) => o.nick === nick)!.caps;
        expect(Object.values(by('ann')).every((c) => !c)).toBe(true);
        // An admin is not kicked (XEP-0045 8.2); the owner makes and unmakes admins and owners.
        expect(by('pavel')).toMatchObject({ kick: false, ban: true, make_moderator: false, revoke_membership: false, make_member: true, make_owner: true, make_admin: false });
        expect(by('mira')).toMatchObject({ make_moderator: true, revoke_voice: true, revoke_membership: true, grant_membership: false });
        expect(by('Kalev')).toMatchObject({ kick: true, ban: false, grant_membership: false });
        expect(by('reed')).toMatchObject({ grant_voice: true, revoke_voice: false, grant_membership: true });
    });

    it('answers nothing for a room it has not joined', async () => {
        await rig.tell('bookmarks', 'leave', { acc, jid: ROOM });
        await expect(rig.call('muc', 'is_joined', { acc, jid: ROOM })).resolves.toBe(false);
        await expect(rig.call('muc', 'my_nick', { acc, jid: ROOM })).resolves.toBe('');
        await expect(rig.call('muc', 'get_subject', { acc, jid: ROOM })).resolves.toBe('');
        await expect(rig.call('muc', 'occupants', { acc, jid: ROOM })).resolves.toEqual([]);
        await expect(rig.call('muc', 'is_joined', { acc, jid: 'nowhere@conference.another.im' })).resolves.toBe(false);
    });
});

describe('moderation', () => {
    it('kicks someone, gone a moment later, and refuses to kick an owner or someone not there', async () => {
        await expect(rig.call('muc', 'kick', { acc, jid: ROOM, nick: 'Kalev' })).resolves.toBe('');
        expect(rig.seen('muc', 'Unavailable')).toEqual([]);
        await rig.after(200);
        expect(rig.seen('muc', 'Unavailable')).toEqual([{ acc, jid: ROOM, nick: 'Kalev', reason: '', codes: [] }]);
        expect((await rig.call<Occ[]>('muc', 'occupants', { acc, jid: ROOM })).map((o) => o.nick)).not.toContain('Kalev');
        await expect(rig.refused('muc', 'kick', { acc, jid: ROOM, nick: 'ann' })).resolves.toBe('not-allowed: an owner cannot be kicked');
        await expect(rig.refused('muc', 'kick', { acc, jid: ROOM, nick: 'nobody' })).resolves.toBe('item-not-found');
    });

    it('gives voice by nick, the new role in the presence that follows', async () => {
        await rig.call('muc', 'role', { acc, jid: ROOM, nick: 'reed', role: 'participant' });
        await rig.after(200);
        expect(rig.seen('muc', 'Presence')).toEqual([
            { acc, jid: ROOM, nick: 'reed', occupant: expect.objectContaining({ role: 'participant', caps: expect.objectContaining({ grant_voice: false, revoke_voice: true }) }) },
        ]);
        await rig.call('muc', 'role', { acc, jid: ROOM, nick: 'reed' });
        await rig.after(200);
        expect(rig.seen('muc', 'Presence').at(-1)!.occupant).toMatchObject({ role: 'participant' });
    });

    it('makes an occupant a member by real JID, bans one, and keeps the affiliations of people not in the room', async () => {
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'reed@example.net', affiliation: 'member' });
        await rig.after(200);
        expect(rig.seen('muc', 'Presence').at(-1)).toMatchObject({ nick: 'reed', occupant: { affiliation: 'member' } });
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, nick: 'mira', affiliation: 'outcast' });
        await rig.after(200);
        expect(rig.seen('muc', 'Unavailable')).toEqual([expect.objectContaining({ nick: 'mira' })]);

        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'olev@example.org', affiliation: 'member' });
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'troll@example.org', affiliation: 'outcast' });
        const members = await rig.call<Array<{ jid: string }>>('muc', 'get_list', { acc, jid: ROOM, what: 'members' });
        expect(members.map((m) => m.jid)).toEqual(['reed@example.net', 'ilmar@another.im', 'kadri@example.org', 'olev@example.org']);
        await expect(rig.call('muc', 'get_list', { acc, jid: ROOM, what: 'outcast' })).resolves.toEqual([
            { jid: 'spam@bad.example', affiliation: 'outcast', reason: 'Spam links' },
            { jid: 'mira@example.org', affiliation: 'outcast' },
            { jid: 'troll@example.org', affiliation: 'outcast' },
        ]);
        await expect(rig.call('muc', 'get_list', { acc, jid: ROOM, what: 'owners' })).resolves.toEqual([{ jid: 'ann@another.im', affiliation: 'owner' }]);
        await expect(rig.refused('muc', 'get_list', { acc, jid: 'pond@conference.another.im', what: 'members' })).resolves.toBe('item-not-found');
        await expect(rig.refused('muc', 'affiliation', { acc, jid: 'pond@conference.another.im', target: 'x@y', affiliation: 'member' })).resolves.toBe('item-not-found');
    });

    it('keeps the ban list with its reasons, unbans, moves an absent member, and lists, subscribes and unsubscribes subscribers', async () => {
        await expect(rig.call('muc', 'get_list', { acc, jid: ROOM, what: 'outcasts' })).resolves.toEqual([{ jid: 'spam@bad.example', affiliation: 'outcast', reason: 'Spam links' }]);
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'spam@bad.example', affiliation: 'none' });
        await expect(rig.call('muc', 'get_list', { acc, jid: ROOM, what: 'outcasts' })).resolves.toEqual([]);
        await expect(rig.call('muc', 'get_list', { acc, jid: ROOM, what: 'admins' })).resolves.toEqual([
            { jid: 'pavel@another.im', affiliation: 'admin' },
            { jid: 'tiiu@example.org', nick: 'Tiiu', affiliation: 'admin' },
        ]);
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'tiiu@example.org', affiliation: 'member' });
        const members = await rig.call<Array<{ jid: string }>>('muc', 'get_list', { acc, jid: ROOM, what: 'members' });
        expect(members.map((m) => m.jid)).toEqual(['mira@example.org', 'ilmar@another.im', 'kadri@example.org', 'tiiu@example.org']);
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'ilmar@another.im', affiliation: 'outcast', reason: 'Gone rogue' });
        await expect(rig.call('muc', 'get_list', { acc, jid: ROOM, what: 'outcasts' })).resolves.toEqual([{ jid: 'ilmar@another.im', affiliation: 'outcast', reason: 'Gone rogue' }]);

        const subs = await rig.call<Array<{ jid: string; nick: string }>>('mucsub', 'subscribers', { acc, jid: ROOM });
        expect(subs.map((s) => [s.jid, s.nick])).toEqual([
            ['', 'oskar'],
            ['kadri@example.org', 'kadri'],
            ['mira@example.org', 'mira'],
        ]);
        await rig.call('mucsub', 'subscribe_user', { acc, jid: ROOM, user_jid: 'liis@example.org/phone', nick: 'Liis' });
        await rig.call('mucsub', 'unsubscribe_user', { acc, jid: ROOM, user_jid: 'mira@example.org' });
        const after = await rig.call<Array<{ jid: string }>>('mucsub', 'subscribers', { acc, jid: ROOM });
        expect(after.map((s) => s.jid)).toEqual(['', 'kadri@example.org', 'liis@example.org']);
        await expect(rig.refused('mucsub', 'unsubscribe_user', { acc, jid: ROOM, user_jid: 'nobody@x' })).resolves.toBe('item-not-found');
        await expect(rig.refused('mucsub', 'subscribe_user', { acc, jid: ROOM, user_jid: 'a@x' })).resolves.toBe('bad-request');
    });

    it('destroys a room, told a moment later', async () => {
        await expect(rig.call('muc', 'destroy_room', { acc, jid: ROOM })).resolves.toBe('');
        await rig.after(200);
        expect(rig.seen('muc', 'Destroyed')).toEqual([{ acc, jid: ROOM, altRoom: '', reason: '' }]);
    });
});

describe('the room\'s words and our nick', () => {
    it('sets the subject, and does nothing in a room it does not have', async () => {
        await rig.tell('muc', 'subject', { acc, jid: ROOM, body: 'Stage 6' });
        expect(rig.seen('muc', 'Subject')).toEqual([{ acc, jid: ROOM, nick: 'ann', subject: 'Stage 6' }]);
        await expect(rig.call('muc', 'get_subject', { acc, jid: ROOM })).resolves.toBe('Stage 6');
        await rig.tell('muc', 'subject', { acc, jid: 'pond@conference.another.im' });
        expect(rig.seen('muc', 'Subject')).toHaveLength(1);
    });

    it('changes our nick in a room we are in, told to the page alone, and nowhere else', async () => {
        await rig.tell('bookmarks', 'nick', { acc, jid: ROOM, nick: 'annie' });
        expect(rig.seen('muc', 'NickChanged')).toEqual([{ acc, jid: ROOM, oldNick: 'ann', newNick: 'annie', self: true }]);
        expect(rig.seen('muc', 'Presence')).toEqual([expect.objectContaining({ nick: 'annie', occupant: expect.objectContaining({ affiliation: 'owner' }) })]);
        await expect(rig.call('muc', 'my_nick', { acc, jid: ROOM })).resolves.toBe('ann');
        await rig.tell('bookmarks', 'nick', { acc, jid: 'pond@conference.another.im', nick: 'x' });
        expect(rig.seen('muc', 'NickChanged')).toHaveLength(1);
    });

    it('takes invitations, declines and voice requests and answers nothing', async () => {
        await expect(rig.call('muc', 'invite', { acc, jid: ROOM, to: 'olev@example.org' })).resolves.toBeNull();
        await expect(rig.call('muc', 'decline', { acc, jid: ROOM, to: 'pavel@another.im' })).resolves.toBeNull();
        await expect(rig.call('muc', 'request_voice', { acc, jid: ROOM })).resolves.toBeNull();
    });
});

describe('the timed script\'s invitations', () => {
    it('brings Pavel\'s direct invitation and Mira\'s mediated one a while after connecting', async () => {
        await rig.stop();
        rig = await mockRig({ autoScript: true });
        await rig.after(400 + 2399);
        expect(rig.seen('muc', 'Invite')).toEqual([]);
        await rig.after(1);
        expect(rig.seen('muc', 'Invite')).toEqual([
            expect.objectContaining({ jid: 'pond@conference.another.im', from: 'pavel@another.im/laptop', password: 'quack', request: false }),
            expect.objectContaining({ jid: 'meetup@rooms.example.org', from: 'mira@example.org', request: true }),
        ]);
    });
});

describe('the gateway\'s room', () => {
    it('comes into the list once, joined, with OMEMO never offered', async () => {
        await rig.call('mock', 'gateway_room');
        await rig.call('mock', 'gateway_room');
        expect(rig.seen('chatlist', 'Item')).toEqual([{ acc, item: expect.objectContaining({ jid: MOCK_GATEWAY_ROOM, name: 'Tartu cyclists', room_state: 'joined' }) }]);
        await expect(rig.call('muc', 'occupants', { acc, jid: MOCK_GATEWAY_ROOM })).resolves.toHaveLength(3);
        await expect(rig.call('omemo', 'room_status', { acc, jid: MOCK_GATEWAY_ROOM })).resolves.toMatchObject({ eligible: false, reasons: ['gateway'] });
        await expect(rig.refused('omemo', 'set_enabled', { acc, jid: MOCK_GATEWAY_ROOM, value: 1 })).resolves.toBe('OMEMO ROOM_NOT_ELIGIBLE gateway');
    });
});

describe("what we may do, as libtacky's OccupantCaps and AbsentCaps reckon it", () => {
    it('lets an admin make a moderator of, and a moderator silence, an admin who is a plain participant', () => {
        const mine = { nick: 'ann', role: 'moderator', affiliation: 'admin', show: '', status: '' };
        const them = { nick: 'ilmar', jid: 'ilmar@another.im', role: 'participant', affiliation: 'admin', show: '', status: '' };
        expect(withCaps(them, mine).caps).toMatchObject({ make_moderator: true, revoke_voice: true, kick: false, ban: false });
    });

    it('offers Unsubscribe for an absent subscriber to a moderator who is a member, only where the room does MUC/Sub', () => {
        const mine = { nick: 'ann', role: 'moderator', affiliation: 'member', show: '', status: '' };
        const them = { nick: 'kadri', jid: 'kadri@example.org', role: 'none', affiliation: 'member', show: '', status: '', subscribed: true };
        expect(absentCaps(them, mine, true).unsubscribe).toBe(true);
        expect(absentCaps(them, mine, false).unsubscribe).toBe(false);
        expect(absentCaps(them, { ...mine, role: 'participant' }, true).unsubscribe).toBe(false);
    });
});
