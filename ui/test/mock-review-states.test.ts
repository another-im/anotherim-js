import { afterEach, describe, expect, it } from 'vitest';
import { freshMock, mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT, HISTORY, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { MIRA_SECRET } from '../src/protocol/mock/otr.js';
import { keyOf } from '../src/protocol/message-key.js';

/*
 * States the mock did not change, or told twice two ways, where the UI
 * review of 0.10.0-rc4's screens (ui-map reviews/baseline/mock-triage.json)
 * found the mock, not the client, behind what the screen showed: each as
 * libtacky's schema and modules have it.
 */

const acc = ACCOUNT;
const ROOM = 'tacky@conference.another.im';
const PAVEL = 'pavel@another.im';

let rig: MockRig;
afterEach(async () => {
    await rig?.stop();
});

type Item = { jid: string; unread: number; pinned?: number; last_activity: number; last_message?: { id?: string; timestamp: number; server_status?: string; encryption?: string; content?: { type: string } } };
const lastItem = (jid: string) =>
    rig
        .seen('chatlist', 'Item')
        .map((e) => e.item as unknown as Item)
        .filter((i) => i.jid === jid)
        .at(-1);

/** The mock with the showcase world's fixtures (mock/showcase.ts), on a module graph of its own. */
async function showcaseRig(): Promise<MockRig> {
    const fresh = await freshMock();
    const { useShowcase } = await import('../src/protocol/mock/showcase.js');
    useShowcase();
    return mockRig({}, fresh);
}

describe('calls', () => {
    it('rings no call hung up before the peer rang', async () => {
        rig = await mockRig();
        const sid = await rig.call<string>('calls', 'start', { acc, to: 'telegram.example.org' });
        await rig.call('calls', 'hangup', { acc, sid });
        await rig.after(2000);
        expect(rig.events.filter((e) => e.module === 'calls').map((e) => e.name)).toEqual(['Outgoing', 'Ended']);
    });
});

describe('rooms', () => {
    it('answers a ban once it holds: the member list read on the answer has them no more', async () => {
        rig = await mockRig();
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'mira@example.org', affiliation: 'outcast', reason: 'spam' });
        const members = await rig.call<Array<{ jid: string }>>('muc', 'get_list', { acc, jid: ROOM, what: 'members' });
        expect(members.map((m) => m.jid)).not.toContain('mira@example.org');
        const banned = await rig.call<Array<{ jid: string }>>('muc', 'get_list', { acc, jid: ROOM, what: 'outcasts' });
        expect(banned.map((m) => m.jid)).toContain('mira@example.org');
    });

    it("says in the owner's form what the room's disco#info says: unmoderated", async () => {
        rig = await mockRig();
        const info = await rig.call<{ moderated: boolean; members_only: boolean }>('muc', 'room_info', { acc, jid: ROOM });
        const form = await rig.call<{ fields: Array<{ var: string; value: string[] }> }>('muc', 'get_config', { acc, jid: ROOM });
        const value = (v: string) => form.fields.find((f) => f.var === v)!.value[0];
        expect(value('muc#roomconfig_moderatedroom') === '1').toBe(info.moderated);
        expect(value('muc#roomconfig_membersonly') === '1').toBe(info.members_only);
    });

    it('leaves the room a removed bookmark was for, as bookmarks remove does unless -leave 0', async () => {
        rig = await mockRig();
        await rig.call('bookmarks', 'remove', { acc, jid: ROOM });
        expect(rig.seen('muc', 'Left')).toEqual([{ acc, jid: ROOM }]);
        await expect(rig.call('muc', 'is_joined', { acc, jid: ROOM })).resolves.toBe(false);
    });

    it('is in a room it had no people for once its bookmark joined it (an invitation\'s)', async () => {
        rig = await mockRig();
        const DESIGN = 'design@conference.another.im';
        await rig.tell('bookmarks', 'item', { acc, jid: DESIGN, autojoin: 1 });
        await rig.after(1000);
        expect(rig.seen('muc', 'Joined')).toContainEqual({ acc, jid: DESIGN });
        await expect(rig.call('muc', 'is_joined', { acc, jid: DESIGN })).resolves.toBe(true);
        const people = await rig.call<{ list: string; people: Array<{ nick: string; self: boolean }> }>('muc', 'people', { acc, jid: DESIGN });
        expect(people.list).toBe('complete');
        expect(people.people.map((p) => [p.nick, p.self])).toEqual([['ann', true]]);
    });

    it('offers a plain participant no moderation, and the room refuses it', async () => {
        rig = await mockRig();
        await rig.call('mock', 'voice_room', {});
        const TOWN = 'townhall@conference.another.im';
        type P = { nick: string; caps: Record<string, boolean> };
        const people = await rig.call<{ people: P[] }>('muc', 'people', { acc, jid: TOWN });
        for (const p of people.people) expect(Object.entries(p.caps).filter(([, v]) => v)).toEqual([]);
        expect(await rig.refused('muc', 'kick', { acc, jid: TOWN, nick: 'mira' })).toMatch(/^forbidden/);
        expect(await rig.refused('muc', 'affiliation', { acc, jid: TOWN, target: 'mira@example.org', affiliation: 'owner' })).toMatch(/^forbidden/);
        // In tacky, which ann owns, every verb stays hers.
        const tacky = await rig.call<{ people: P[] }>('muc', 'people', { acc, jid: ROOM });
        expect(tacky.people.find((p) => p.nick === 'mira')!.caps).toMatchObject({ kick: true, ban: true, make_owner: true });
    });
});

describe('MUX', () => {
    it('lists a room just made with its one member, us', async () => {
        rig = await mockRig();
        const made = await rig.call<{ room: string }>('mux', 'create', { acc, service: 'mux.another.im', name: 'Test', slug: 'test' });
        const listed = await rig.call<{ participants: Array<{ nick: string }>; count: number }>('mux', 'participants', { acc, room: made.room });
        expect(listed.count).toBe(1);
        expect(listed.participants.map((p) => p.nick)).toEqual(['ann']);
        const info = await rig.call<{ members: number }>('mux', 'room', { acc, jid: made.room });
        expect(info.members).toBe(listed.count);
    });

    it('keeps a voice call member muted for us, and says so in the State', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mux_room', {});
        const VOICE = 'another.voice@mux.another.im';
        await rig.call('groupcall', 'join', { acc, jid: VOICE });
        await rig.call('muxvoice', 'set_listen', { acc, jid: VOICE, occupant_id: 'occ-pavel', enabled: false });
        expect(rig.seen('groupcall', 'State').at(-1)).toMatchObject({ jid: VOICE, phase: 'live', listen_off: ['occ-pavel'] });
        await rig.call('muxvoice', 'set_listen', { acc, jid: VOICE, occupant_id: 'occ-pavel', enabled: true });
        expect(rig.seen('groupcall', 'State').at(-1)).toMatchObject({ listen_off: [] });
    });

    it('a voice channel\'s State says listen_off, empty, when we are not in its call (muxvoice.tcl StateExtra)', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mux_room', {});
        const VOICE = 'another.voice@mux.another.im';
        await rig.call('groupcall', 'join', { acc, jid: VOICE });
        await rig.call('muxvoice', 'set_listen', { acc, jid: VOICE, occupant_id: 'occ-pavel', enabled: false });
        await rig.call('groupcall', 'leave', { acc, jid: VOICE });
        const states = rig.seen('groupcall', 'State').filter((s) => s.jid === VOICE);
        expect(states.at(-1)!.phase).not.toBe('live');
        expect(states.at(-1)!.listen_off).toEqual([]);
    });
});

describe('group calls', () => {
    it("is in the call an invitation's Join joined: its State comes live, and Leave ends it", async () => {
        rig = await mockRig();
        const CALL = 'call-7f3a@muc.another.im';
        const row = HISTORY[ROOM]!.find((m) => m.content?.type === 'call_invite')!;
        await rig.call('groupcall', 'join', { acc, chat: ROOM, message_id: keyOf(row) });
        expect(rig.seen('groupcall', 'State').filter((s) => s.jid === CALL).at(-1)).toMatchObject({ phase: 'live', chat: ROOM });
        expect((await rig.call<Array<{ jid: string }>>('groupcall', 'list', { acc })).map((c) => c.jid)).toContain(CALL);
        await rig.call('groupcall', 'leave', { acc, jid: CALL });
        expect(rig.seen('groupcall', 'State').filter((s) => s.jid === CALL).at(-1)).toMatchObject({ phase: 'ended' });
    });
});

describe('secret chats', () => {
    it("starts again after a forget with the chat's rows as they are now, not the world's first ones", async () => {
        rig = await mockRig();
        await rig.call('otr', 'forget', { acc, jid: MIRA_SECRET });
        await rig.call('otr', 'start', { acc, jid: MIRA_SECRET });
        expect(lastItem(MIRA_SECRET)).toBeDefined();
        expect(lastItem(MIRA_SECRET)!.last_message).toBeUndefined();
    });
});

describe('Matrix verification', () => {
    it("is answered by a device of the user asked, and stops once cancelled", async () => {
        rig = await mockRig();
        const { txn } = await rig.call<{ txn: string }>('matrix', 'verify_user', { acc, mxid: '@dave:matrix.org' });
        await rig.after(500);
        expect(rig.seen('matrix', 'Sas').at(-1)).toMatchObject({ txn, stage: 'ready', device: 'DAVEPHONE0' });
        await rig.call('matrix', 'sas_cancel', { acc, txn });
        await rig.after(2000);
        expect(rig.seen('matrix', 'Sas').filter((s) => s.txn === txn).map((s) => s.stage)).toEqual(['ready', 'cancelled']);
    });
});

describe('the chat list', () => {
    it('names its rows\' last messages by the ids the history has, so Mark read from the list reads (showcase)', async () => {
        rig = await showcaseRig();
        const rows = await rig.call<Item[]>('chatlist', 'get', { acc });
        const hike = rows.find((r) => r.jid === 'hike@conference.another.im')!;
        expect(hike.unread).toBeGreaterThan(0);
        expect(hike.last_message?.id).toBeTruthy();
        await rig.call('message', 'mark_own_read', { acc, chat: hike.jid, id: hike.last_message!.id });
        expect(lastItem(hike.jid)).toMatchObject({ unread: 0 });
    });

    it('keeps the pins the rows came with when another chat is pinned (showcase)', async () => {
        rig = await showcaseRig();
        const pins = await rig.call<string[]>('chatlist', 'pin', { acc, jid: 'hike@conference.another.im' });
        expect(pins).toEqual(['lena@example.org', acc, 'hike@conference.another.im']);
        expect(rig.seen('chatlist', 'Item').map((e) => e.item as unknown as Item).filter((i) => i.pinned === 0)).toEqual([]);
    });

    it("re-tells a chat's row when its newest row is confirmed, as chatlist.tcl does", async () => {
        rig = await mockRig();
        const ts = await rig.call<number>('message', 'send', { acc, chat: PAVEL, body: 'On my way' });
        expect(lastItem(PAVEL)!.last_message).toMatchObject({ timestamp: ts, server_status: 'pending' });
        await rig.after(400);
        expect(lastItem(PAVEL)!.last_message).toMatchObject({ timestamp: ts, server_status: '' });
    });

    it('dates the row by the newest message left after a delete', async () => {
        rig = await mockRig();
        const rows = await rig.call<Array<{ id: string; timestamp: number }>>('message', 'history', { acc, chat: PAVEL, limit: 50 });
        const sorted = [...rows].sort((a, b) => a.timestamp - b.timestamp);
        const [before, last] = sorted.slice(-2);
        await rig.call('message', 'delete', { acc, chat: PAVEL, ids: [last!.id] });
        expect(lastItem(PAVEL)).toMatchObject({ last_activity: before!.timestamp, last_message: { timestamp: before!.timestamp } });
    });
});

describe('what we send', () => {
    it('goes OMEMO-encrypted into a chat that encrypts, in the clear through a gateway', async () => {
        rig = await mockRig();
        await rig.call('message', 'send', { acc, chat: PAVEL, body: 'Hi' });
        expect(lastItem(PAVEL)!.last_message).toMatchObject({ encryption: 'omemo' });
        await rig.call('message', 'send', { acc, chat: TELEGRAM_PEER, body: 'Hi' });
        expect(lastItem(TELEGRAM_PEER)!.last_message!.encryption).toBeUndefined();
    });

    it("shares a contact or a place inside the envelope, and the chat's row carries it", async () => {
        rig = await mockRig();
        const ts = await rig.call<number>('message', 'send_contact', { acc, chat: PAVEL, contact_jid: 'mira@example.org', name: 'Mira' });
        expect(lastItem(PAVEL)).toMatchObject({ last_activity: ts, last_message: { timestamp: ts, encryption: 'omemo', content: { type: 'contact' } } });
        const at = await rig.call<number>('message', 'send_location', { acc, chat: ROOM, lat: 59.4, lon: 24.7 });
        expect(lastItem(ROOM)).toMatchObject({ last_message: { timestamp: at, encryption: 'omemo', content: { type: 'location' } } });
    });

    it("puts mock content's newest row on the chat's row", async () => {
        rig = await mockRig();
        await rig.call('mock', 'content', { jid: TELEGRAM_PEER });
        const row = lastItem(TELEGRAM_PEER)!;
        expect(row.last_message!.content!.type).not.toBe('service');
        expect(row.last_activity).toBeGreaterThan(Date.now() * 1000 - 30 * 60_000_000);
    });
});

describe('contacts', () => {
    it('puts an added contact in the roster, told as a roster push', async () => {
        rig = await mockRig();
        await rig.tell('roster', 'add', { acc, jid: 'someone@example.org', name: 'Someone' });
        expect(rig.seen('roster', 'Changed')).toContainEqual({ acc, action: 'add', jid: 'someone@example.org' });
        const roster = await rig.call<Array<{ jid: string; name?: string }>>('roster', 'get', { acc });
        expect(roster.find((r) => r.jid === 'someone@example.org')).toMatchObject({ name: 'Someone', ask: 'subscribe' });
        await rig.tell('roster', 'remove', { acc, jid: 'someone@example.org' });
        expect((await rig.call<Array<{ jid: string }>>('roster', 'get', { acc })).map((r) => r.jid)).not.toContain('someone@example.org');
    });
});

describe('OMEMO in rooms', () => {
    it("tells a member's trust decision to their rooms: the room's list and its counts (showcase)", async () => {
        rig = await showcaseRig();
        const HIKE = 'hike@conference.another.im';
        const LENA = 'lena@example.org';
        type Keys = { jid: string; keys: number; trusted: number };
        const before = await rig.call<{ members: Keys[] }>('omemo', 'room_status', { acc, jid: HIKE });
        expect(before.members.find((m) => m.jid === LENA)).toMatchObject({ trusted: 1 });
        const keys = await rig.call<Array<{ device: number; trust: string; active: boolean }>>('omemo', 'trust_list', { acc, jid: LENA });
        const key = keys.find((k) => k.active && k.trust === 'trusted');
        await rig.tell('omemo', 'trust', { acc, jid: LENA, device: key!.device, state: 'untrusted' });
        const told = rig.seen('omemo', 'RoomStatus').at(-1) as { jid: string; status: { members: Keys[] } };
        expect(told.jid).toBe(HIKE);
        expect(told.status.members.find((m) => m.jid === LENA)).toMatchObject({ trusted: 0 });
        const roomList = rig.seen('omemo', 'TrustList').find((e) => e.jid === HIKE) as { trustList: Array<{ jid?: string; device: number; trust: string }> };
        expect(roomList.trustList.find((r) => (!r.jid || r.jid === LENA) && r.device === key!.device)).toMatchObject({ trust: 'untrusted' });
    });

    it("moves the room's own list with a member's verified key, which the key-review bar counts", async () => {
        rig = await mockRig();
        await rig.tell('omemo', 'trust', { acc, jid: PAVEL, device: 993311, state: 'trusted' });
        const roomList = rig.seen('omemo', 'TrustList').find((e) => e.jid === ROOM) as { trustList: Array<{ device: number; trust: string }> } | undefined;
        expect(roomList?.trustList.find((r) => r.device === 993311)).toMatchObject({ trust: 'trusted' });
        expect(rig.seen('omemo', 'RoomStatus').map((e) => e.jid)).toContain(ROOM);
    });
});

describe('the showcase', () => {
    it("has Erik away where his row says he is", async () => {
        rig = await showcaseRig();
        const rows = await rig.call<Array<{ jid: string; presence?: string }>>('chatlist', 'get', { acc });
        expect(rows.find((r) => r.jid === 'erik@example.se')!.presence).toBe('away');
        await expect(rig.call('presence', 'get', { acc, jid: 'erik@example.se' })).resolves.toMatchObject({ show: 'away' });
    });
});
