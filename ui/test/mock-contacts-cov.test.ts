import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';

/*
 * The mock's roster and bookmark writers (protocol/mock/contacts.ts), told
 * the way the contact sheets, the room menu and the chat list tell them:
 * each change lands as the chatlist <Item> or <Remove> tacky would emit.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';
const NADIA = 'nadia@example.org';
const ROOM = 'tacky@conference.another.im';

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

type Item = { jid: string; [k: string]: unknown };
const items = () => rig.seen('chatlist', 'Item').map((e) => e.item as unknown as Item);
const lastItem = (jid: string) => items().filter((i) => i.jid === jid).at(-1);

describe('pins and closed chats', () => {
    it('pins chats in order, re-emitting each row whose place changed, unpins, and refuses a chat it does not have', async () => {
        await expect(rig.call('chatlist', 'pin', { acc, jid: PAVEL })).resolves.toEqual([PAVEL]);
        await expect(rig.call('chatlist', 'pin', { acc, jid: NADIA })).resolves.toEqual([PAVEL, NADIA]);
        await expect(rig.call('chatlist', 'pin', { acc, jid: NADIA })).resolves.toEqual([PAVEL, NADIA]);
        expect(items().map((i) => [i.jid, i.pinned])).toEqual([
            [PAVEL, 1],
            [NADIA, 2],
        ]);
        await expect(rig.call('chatlist', 'unpin', { acc, jid: PAVEL })).resolves.toEqual([NADIA]);
        expect(items().slice(2).map((i) => [i.jid, i.pinned])).toEqual([
            [PAVEL, 0],
            [NADIA, 1],
        ]);
        await expect(rig.refused('chatlist', 'pin', { acc, jid: 'x@y' })).resolves.toBe('no such chat: x@y');
    });

    it('moves a pinned chat up, down and to the clamped ends, re-emitting the rows whose place changed, and refuses one not pinned', async () => {
        await rig.call('chatlist', 'pin', { acc, jid: PAVEL });
        await rig.call('chatlist', 'pin', { acc, jid: NADIA });
        await rig.call('chatlist', 'pin', { acc, jid: ROOM });
        const before = items().length;
        await expect(rig.call('chatlist', 'move', { acc, jid: ROOM, place: 1 })).resolves.toEqual([ROOM, PAVEL, NADIA]);
        expect(items().slice(before).map((i) => [i.jid, i.pinned]).sort()).toEqual([
            [NADIA, 3],
            [PAVEL, 2],
            [ROOM, 1],
        ]);
        await expect(rig.call('chatlist', 'move', { acc, jid: ROOM, place: 9 })).resolves.toEqual([PAVEL, NADIA, ROOM]);
        await expect(rig.call('chatlist', 'move', { acc, jid: NADIA, place: 0 })).resolves.toEqual([NADIA, PAVEL, ROOM]);
        const still = items().length;
        await expect(rig.call('chatlist', 'move', { acc, jid: NADIA, place: 1 })).resolves.toEqual([NADIA, PAVEL, ROOM]);
        expect(items()).toHaveLength(still);
        await rig.call('chatlist', 'unpin', { acc, jid: PAVEL });
        await expect(rig.refused('chatlist', 'move', { acc, jid: PAVEL, place: 1 })).resolves.toBe(`not pinned: ${PAVEL}`);
        await expect(rig.refused('chatlist', 'move', { acc, jid: 'x@y', place: 1 })).resolves.toBe('no such chat: x@y');
    });

    it('closes a chat once and reopens it, and refuses to close one it does not have', async () => {
        await rig.call('chatlist', 'close', { acc, jid: PAVEL });
        await rig.call('chatlist', 'close', { acc, jid: PAVEL });
        expect(items()).toEqual([expect.objectContaining({ jid: PAVEL, closed: true })]);
        await rig.call('chatlist', 'reopen', { acc, jid: PAVEL });
        await rig.call('chatlist', 'reopen', { acc, jid: PAVEL });
        await rig.call('chatlist', 'reopen', { acc, jid: 'x@y' });
        expect(items()).toHaveLength(2);
        expect(lastItem(PAVEL)).toMatchObject({ closed: false });
        await expect(rig.refused('chatlist', 'close', { acc, jid: 'x@y' })).resolves.toBe('no such chat: x@y');
    });
});

describe('the roster', () => {
    it('adds a stranger asked, with the name given, answered two seconds later', async () => {
        await rig.tell('roster', 'add', { acc, jid: 'olev@example.org', name: 'Olev' });
        expect(lastItem('olev@example.org')).toMatchObject({ source: 'roster', name: 'Olev', name_source: 'roster', subscription: 'none', ask: 'subscribe' });
        await rig.after(2000);
        expect(lastItem('olev@example.org')).toMatchObject({ subscription: 'to', ask: '' });
    });

    it('adds back someone who already sees us as both ways, keeping the name', async () => {
        await rig.tell('roster', 'unsubscribe', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'from', ask: '' });
        await rig.tell('roster', 'add', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ name: 'Pavel', subscription: 'from', ask: 'subscribe' });
        await rig.after(2000);
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'both' });
    });

    it('renames and regroups an item, the server\'s push following, and renames the chat row', async () => {
        await rig.tell('roster', 'item', { acc, jid: PAVEL, name: 'Pasha', groups: ['Work', 'Duck pond', 'Work'] });
        expect(lastItem(PAVEL)).toMatchObject({ name: 'Pasha', name_source: 'roster' });
        await rig.after(10);
        expect(rig.seen('roster', 'Changed')).toEqual([{ acc, action: 'update', jid: PAVEL }]);
        const roster = await rig.call<Array<{ jid: string; name: string; groups: string[] }>>('roster', 'get', { acc });
        expect(roster.find((r) => r.jid === PAVEL)).toMatchObject({ name: 'Pasha', groups: ['Duck pond', 'Work'] });

        // A groups change alone keeps the name; the chat row comes again with the groups (chatlist.tcl OnRosterChanged).
        const before = items().length;
        await rig.tell('roster', 'item', { acc, jid: PAVEL, groups: [] });
        expect(items()).toHaveLength(before + 1);
        expect(lastItem(PAVEL)).toMatchObject({ name: 'Pasha', groups: [] });
        // An empty name clears it on the row; the name's source stays as it was.
        await rig.tell('roster', 'item', { acc, jid: PAVEL, name: '' });
        expect(lastItem(PAVEL)).toMatchObject({ name: '' });
        // Someone not on the roster but with a chat.
        await rig.tell('roster', 'item', { acc, jid: 'tacky@conference.another.im/Kalev', name: 'K' });
        expect(lastItem('tacky@conference.another.im/Kalev')).toMatchObject({ name: 'K' });
        await rig.tell('roster', 'item', { acc, jid: 'ghost@x', name: 'G' });
        await rig.after(10);
        expect(rig.seen('roster', 'Changed')).toHaveLength(3);
    });

    it('keeps a removed contact\'s chat as a free one while it has history, and drops one without', async () => {
        await rig.tell('roster', 'remove', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ source: 'free', subscription: 'none' });
        await rig.tell('roster', 'remove', { acc, jid: NADIA });
        expect(rig.seen('chatlist', 'Remove')).toEqual([{ acc, jid: NADIA }]);
        await rig.tell('roster', 'remove', { acc, jid: 'ghost@x' });
        expect(rig.seen('chatlist', 'Remove')).toHaveLength(1);
        const list = await rig.call<Item[]>('chatlist', 'get', { acc });
        expect(list.map((c) => c.jid)).not.toContain(NADIA);
    });

    it('approves, denies and preapproves, each the server\'s answer at once, and leaves rooms and strangers be', async () => {
        await rig.tell('roster', 'deny', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'to', approved: false });
        await rig.tell('roster', 'approve', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'both' });
        await rig.call('roster', 'unsubscribe', { acc, jid: PAVEL });
        await rig.tell('roster', 'deny', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'none' });
        await rig.tell('roster', 'approve', { acc, jid: PAVEL, reciprocate: false });
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'from' });
        // Accepting asks back too (libtacky 1.2.23): both, from none.
        await rig.tell('roster', 'deny', { acc, jid: PAVEL });
        await rig.tell('roster', 'approve', { acc, jid: PAVEL });
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'both' });
        await rig.call('roster', 'unsubscribe', { acc, jid: NADIA });
        await rig.call('roster', 'unsubscribe', { acc, jid: NADIA });
        expect(lastItem(NADIA)).toMatchObject({ subscription: 'from' });
        await rig.tell('roster', 'deny', { acc, jid: NADIA });
        await rig.call('roster', 'unsubscribe', { acc, jid: NADIA });
        expect(lastItem(NADIA)).toMatchObject({ subscription: 'none' });
        await expect(rig.call('roster', 'preapprove', { acc, jid: NADIA })).resolves.toBe('');
        expect(lastItem(NADIA)).toMatchObject({ approved: true });

        const before = items().length;
        await rig.tell('roster', 'approve', { acc, jid: ROOM });
        await rig.tell('roster', 'approve', { acc, jid: 'tacky@conference.another.im/Kalev' });
        await rig.tell('roster', 'approve', { acc, jid: 'ghost@x' });
        expect(items()).toHaveLength(before);
    });

    it('has a stranger knock after login, whose public card names her, and a blank card for anyone else', async () => {
        await rig.after(400 + 800);
        expect(rig.seen('roster', 'Subscribe')).toContainEqual(
            expect.objectContaining({ jid: 'lena@example.org', nick: 'lena', status: 'Hi, we met at the Tcl meetup' }),
        );
        await expect(rig.call('vcard', 'fetch', { acc, jid: 'lena@example.org' })).resolves.toMatchObject({
            fn: 'Lena Kask',
            org: 'Tcl meetup',
            tel: [],
            url: '',
        });
        await expect(rig.call('vcard', 'fetch', { acc, jid: 'nobody@x' })).resolves.toMatchObject({ fn: '', email: [], desc: '' });
    });
});

describe('invitations', () => {
    it('makes a preauth link of the account with a 27-character token', async () => {
        const uri = await rig.call<string>('roster', 'invite', { acc });
        expect(uri).toMatch(new RegExp(`^xmpp:${acc}\\?roster;preauth=[A-Za-z0-9_-]{27}$`));
    });

    it('takes an invitation as the inviter asked, keeps a known chat, and refuses what is not one', async () => {
        await expect(rig.call('roster', 'accept_invite', { acc, uri: 'xmpp:Olev@Example.org?roster;preauth=abc' })).resolves.toBe('olev@example.org');
        expect(lastItem('olev@example.org')).toMatchObject({ source: 'roster', subscription: 'none', ask: 'subscribe' });
        await expect(rig.call('roster', 'accept_invite', { acc, uri: `xmpp:${PAVEL}?roster;preauth=abc` })).resolves.toBe(PAVEL);
        expect(lastItem(PAVEL)).toMatchObject({ subscription: 'both' });
        await expect(rig.refused('roster', 'accept_invite', { acc, uri: 'https://x' })).resolves.toBe('not an xmpp: URI');
        await expect(rig.refused('roster', 'accept_invite', { acc, uri: 'xmpp:example.org' })).resolves.toBe('the invitation names no account');
    });
});

describe('bookmarks', () => {
    it('bookmarks a new room, joining it when autojoin, and renames an old one', async () => {
        await rig.tell('bookmarks', 'item', { acc, jid: 'pond@conference.another.im', autojoin: 1 });
        expect(lastItem('pond@conference.another.im?join')).toMatchObject({ groupchat: true, source: 'bookmarks', name: 'pond', autojoin: true, room_state: 'joining' });
        expect(rig.seen('bookmarks', 'Changed')).toEqual([{ acc, action: 'update', jid: 'pond@conference.another.im' }]);
        await rig.after(900);
        expect(lastItem('pond@conference.another.im?join')).toMatchObject({ room_state: 'joined' });
        expect(rig.seen('muc', 'Joined')).toEqual([{ acc, jid: 'pond@conference.another.im' }]);
        expect(rig.seen('bookmarks', 'RoomState')).toEqual([{ acc, jid: 'pond@conference.another.im', state: 'joined', reason: '' }]);

        await rig.tell('bookmarks', 'item', { acc, jid: 'pond@conference.another.im?join', name: 'Pond', autojoin: false });
        expect(lastItem('pond@conference.another.im?join')).toMatchObject({ name: 'Pond', autojoin: false });
        await rig.tell('bookmarks', 'item', { acc, jid: ROOM, autojoin: 0 });
        expect(lastItem(ROOM)).toMatchObject({ autojoin: false });
    });

    it('keeps a room\'s notification level and pin, answered by bookmarks get, and refuses a room with no bookmark', async () => {
        await expect(rig.call('bookmarks', 'set_notification', { acc, jid: ROOM, value: 'never' })).resolves.toBe('');
        await expect(rig.call('bookmarks', 'pin', { acc, jid: ROOM, pinned: 'true' })).resolves.toBe('');
        // Pinned already: no change to tell.
        await expect(rig.call('bookmarks', 'pin', { acc, jid: ROOM, pinned: 1 })).resolves.toBe('');
        expect(rig.seen('bookmarks', 'Changed')).toHaveLength(2);
        const marks = await rig.call<Array<{ jid: string; notification: string; pinned: boolean }>>('bookmarks', 'get', { acc });
        expect(marks.find((m) => m.jid === ROOM)).toMatchObject({ notification: 'never', pinned: true });
        await rig.call('bookmarks', 'set_notification', { acc, jid: ROOM });
        await rig.call('bookmarks', 'pin', { acc, jid: ROOM, pinned: false });
        const again = await rig.call<Array<{ jid: string; notification: string; pinned: boolean }>>('bookmarks', 'get', { acc });
        expect(again.find((m) => m.jid === ROOM)).toMatchObject({ notification: 'unspecified', pinned: false });
        await expect(rig.refused('bookmarks', 'set_notification', { acc, jid: 'x@conference.another.im', value: 'always' })).resolves.toBe(
            'bookmarks: no bookmark for x@conference.another.im',
        );
        await expect(rig.refused('bookmarks', 'pin', { acc, jid: 'x@conference.another.im', pinned: true })).resolves.toBe(
            'bookmarks: no bookmark for x@conference.another.im',
        );
    });

    it('leaves a room, keeping its bookmark, and does nothing for a room it does not have', async () => {
        await rig.tell('bookmarks', 'leave', { acc, jid: ROOM });
        expect(lastItem(ROOM)).toMatchObject({ autojoin: false, room_state: 'idle' });
        expect(rig.seen('muc', 'Left')).toEqual([{ acc, jid: ROOM }]);
        expect(rig.seen('bookmarks', 'Changed')).toEqual([{ acc, action: 'update', jid: ROOM }]);
        await rig.tell('bookmarks', 'leave', { acc, jid: 'x@conference.another.im' });
        expect(rig.seen('muc', 'Left')).toHaveLength(1);
    });

    it('joins a room again by force, joining then joined', async () => {
        await expect(rig.call('bookmarks', 'force_join', { acc, jid: ROOM })).resolves.toBeNull();
        expect(lastItem(ROOM)).toMatchObject({ room_state: 'joining' });
        await rig.after(900);
        expect(lastItem(ROOM)).toMatchObject({ room_state: 'joined' });
        await expect(rig.call('bookmarks', 'force_join', { acc, jid: 'x@conference.another.im' })).resolves.toBeNull();
    });

    it('removes a bookmark and its row, and tells of a removal it had nothing for too', async () => {
        await expect(rig.call('bookmarks', 'remove', { acc, jid: `${ROOM}?join` })).resolves.toBeNull();
        expect(rig.seen('chatlist', 'Remove')).toEqual([{ acc, jid: ROOM }]);
        await rig.call('bookmarks', 'remove', { acc, jid: 'x@conference.another.im' });
        expect(rig.seen('bookmarks', 'Changed')).toEqual([
            { acc, action: 'remove', jid: ROOM },
            { acc, action: 'remove', jid: 'x@conference.another.im' },
        ]);
        expect(rig.seen('chatlist', 'Remove')).toHaveLength(1);
    });
});

describe('the account-wide search', () => {
    type Page = { messages: Array<{ id?: string; timestamp: number; chat_jid: string; content: { matches: Array<{ offset: number; length: number }> } }>; complete: boolean; last: number; last_chat_jid: string };

    it('finds text newest first with its places in code points, a page at a time back from the cursor', async () => {
        const all = await rig.call<Page>('message', 'search', { acc, query: 'the', limit: 500 });
        expect(all.messages.length).toBeGreaterThan(2);
        const ts = all.messages.map((m) => m.timestamp);
        expect([...ts].sort((a, b) => b - a)).toEqual(ts);
        expect(all.complete).toBe(true);
        for (const m of all.messages) expect(m.content.matches[0]!.length).toBe(3);

        const first = await rig.call<Page>('message', 'search', { acc, query: 'the', limit: 1 });
        expect(first).toMatchObject({ complete: false, last: ts[0], last_chat_jid: all.messages[0]!.chat_jid });
        const next = await rig.call<Page>('message', 'search', { acc, query: 'the', limit: 1, before: first.last, before_chat_jid: first.last_chat_jid });
        expect(next.messages[0]!.timestamp).toBe(ts[1]);

        const inPavel = await rig.call<Page>('message', 'search', { acc, query: 'the', chat: PAVEL });
        expect(inPavel.messages.every((m) => m.chat_jid === PAVEL)).toBe(true);
        await expect(rig.call<Page>('message', 'search', { acc, query: '' })).resolves.toMatchObject({ messages: [], complete: true, last: 0, last_chat_jid: '' });
        await expect(rig.call('message', 'cancel', { acc })).resolves.toBeNull();
    });

    it('finds a caption, and nothing in a retracted message', async () => {
        await rig.call('message', 'send_file', { acc, chat: PAVEL, url: 'https://x/a.png', name: 'a.png', mime: 'image/png', size: 1, caption: 'Zebra crossing' });
        const hit = await rig.call<Page>('message', 'search', { acc, query: 'zebra' });
        expect(hit.messages).toHaveLength(1);
        await rig.call('message', 'retract', { acc, chat: PAVEL, id: hit.messages[0]!.id! });
        await expect(rig.call<Page>('message', 'search', { acc, query: 'zebra' })).resolves.toMatchObject({ messages: [] });
    });
});
