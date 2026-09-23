// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import {
    Muc3Channel,
    NOTICE_MS,
    compareMembers,
    defaultRole,
    eventText,
    expiresFrom,
    memberCaps,
    muc3Channels,
    probeChannel,
    readEvent,
    readInfo,
    targetOf,
    type ChannelMember,
} from '../src/state/muc3-channel.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const CHANNEL = 'team@channels.another.im';

function member(nick: string, over: Partial<ChannelMember> = {}): ChannelMember {
    return { id: `p-${nick}`, jid: '', nick, affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '', ...over };
}

const INFO = {
    jid: CHANNEL,
    name: 'Team',
    subject: 'Sprint 14',
    members: 4,
    open: 0,
    history: 1,
    anonymity: 'semi',
    password_protected: 0,
    lifetime: 'persistent',
    seq: 4821,
    my_id: 'p-ann',
    my_nick: 'ann',
    my_affiliation: 'owner',
    my_role: 'moderator',
    encrypted: 0,
};

const MEMBERS = [
    member('bob', { role: 'visitor', role_expires: '2026-09-24T18:00:00Z' }),
    member('ann', { jid: ACC, affiliation: 'owner', role: 'moderator' }),
    member('Pavel', { jid: 'pavel@another.im', affiliation: 'admin', role: 'moderator' }),
    member('mira'),
];

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    return { transport, store };
}

async function answerReads(transport: Awaited<ReturnType<typeof setup>>['transport']) {
    transport.answer('muc3', 'info', INFO as unknown as JsonValue);
    transport.answer('muc3', 'members', MEMBERS as unknown as JsonValue);
    await flush();
}

describe('the channel vocabulary', () => {
    it('orders owners, admins, members, then by nick without case', () => {
        expect([...MEMBERS].sort(compareMembers).map((m) => m.nick)).toEqual(['ann', 'Pavel', 'bob', 'mira']);
    });

    it('falls back to the role an affiliation gives (XEP §7.2)', () => {
        expect(['owner', 'admin', 'member', 'none', ''].map(defaultRole)).toEqual([
            'moderator',
            'moderator',
            'participant',
            'visitor',
            'visitor',
        ]);
    });

    it('applies the §7.4 matrix: admins act below themselves, owners promote, moderators ask whois, nobody acts on themselves', () => {
        const owner = { id: 'p-ann', affiliation: 'owner', role: 'moderator' };
        const admin = { id: 'p-Pavel', affiliation: 'admin', role: 'moderator' };
        const plain = { id: 'p-mira', affiliation: 'member', role: 'participant' };
        const hidden = member('bob');
        const shown = member('mira', { jid: 'mira@example.org' });
        expect(memberCaps(owner, hidden)).toEqual({ role: true, affiliation: true, promote: true, whois: true });
        expect(memberCaps(owner, shown)).toEqual({ role: true, affiliation: true, promote: true, whois: false });
        expect(memberCaps(admin, hidden)).toEqual({ role: true, affiliation: true, promote: false, whois: true });
        // An admin against another admin, or an owner: nothing but a look.
        expect(memberCaps(admin, member('x', { affiliation: 'admin' }))).toEqual({ role: false, affiliation: false, promote: false, whois: true });
        expect(memberCaps(admin, member('x', { affiliation: 'owner' })).role).toBe(false);
        expect(memberCaps(plain, hidden)).toEqual({ role: false, affiliation: false, promote: false, whois: false });
        expect(memberCaps(owner, member('ann', { id: 'p-ann' }))).toEqual({ role: false, affiliation: false, promote: false, whois: false });
        expect(memberCaps(null, hidden).role).toBe(false);
    });

    it('writes expiry as whole-second UTC ISO-8601, and none for forever', () => {
        const now = Date.UTC(2026, 8, 14, 17, 0, 0, 250);
        expect(expiresFrom('1h', now)).toBe('2026-09-14T18:00:00Z');
        expect(expiresFrom('1d', now)).toBe('2026-09-15T17:00:00Z');
        expect(expiresFrom('1w', now)).toBe('2026-09-21T17:00:00Z');
        expect(expiresFrom('forever', now)).toBe('');
    });

    it('targets a member by real JID when shown, else by PID (XEP §7.6)', () => {
        expect(targetOf(member('bob'))).toBe('p-bob');
        expect(targetOf(member('mira', { jid: 'mira@x' }))).toBe('mira@x');
    });

    it('reads the info dict and an event with tacky’s 0/1 booleans', () => {
        const info = readInfo(INFO)!;
        expect(info).toMatchObject({ open: false, history: true, anonymity: 'semi', encrypted: false, seq: 4821, my_affiliation: 'owner' });
        expect(readInfo(null)).toBeNull();
        expect(readInfo({})).toBeNull();
        const e = readEvent({ acc: ACC, jid: CHANNEL, seq: 4822, kind: 'role', target: 'p-bob', value: 'visitor', expires: '2026-09-14T18:00:00Z', actor: ACC });
        expect(e).toMatchObject({ seq: 4822, kind: 'role', target: 'p-bob', target_jid: '', reason: '', body: '' });
    });

    it('words each event kind', () => {
        const base = { acc: ACC, jid: CHANNEL, seq: 1, target: 'p-bob', target_jid: '', value: '', expires: '', actor: 'p-ann', reason: '', body: '' };
        const nick = (t: string) => ({ 'p-bob': 'bob', 'p-ann': 'ann' })[t] ?? t;
        expect(eventText({ ...base, kind: 'role', value: 'visitor', reason: 'Flood' }, nick)).toBe('ann muted bob (Flood)');
        expect(eventText({ ...base, kind: 'role', value: 'participant' }, nick)).toBe('bob may speak again (ann)');
        expect(eventText({ ...base, kind: 'affiliation', value: 'outcast' }, nick)).toBe('ann banned bob');
        expect(eventText({ ...base, kind: 'affiliation', value: 'none' }, nick)).toBe('ann removed bob');
        expect(eventText({ ...base, kind: 'affiliation', value: 'admin' }, nick)).toBe('ann made bob an admin');
        expect(eventText({ ...base, kind: 'nick', value: 'robert' }, nick)).toBe('bob is now known as robert');
        expect(eventText({ ...base, kind: 'subject', value: 'Sprint 15' }, nick)).toBe('ann set the subject: Sprint 15');
        expect(eventText({ ...base, kind: 'join' }, nick)).toBe('bob joined');
        expect(eventText({ ...base, kind: 'leave' }, nick)).toBe('bob left');
        expect(eventText({ ...base, kind: 'digest', body: 'server words' }, nick)).toBe('server words');
        // The expiry is said in local time, whatever it is.
        expect(eventText({ ...base, kind: 'role', value: 'visitor', expires: '2026-09-14T18:00:00Z' }, nick)).toMatch(/^ann muted bob until /);
    });
});

describe('Muc3Channel', () => {
    it('reads the channel by its bare JID, and finds us by PID', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, `${CHANNEL}?join`);
        ch.refresh();
        expect(transport.sent).toEqual([
            ['muc3', 'info', { acc: ACC, jid: CHANNEL }, expect.any(Number)],
            ['muc3', 'members', { acc: ACC, jid: CHANNEL }, expect.any(Number)],
        ]);
        await answerReads(transport);
        expect(ch.state.info).toMatchObject({ subject: 'Sprint 14', anonymity: 'semi', my_id: 'p-ann' });
        expect(ch.state.members.map((m) => m.nick)).toEqual(['ann', 'Pavel', 'bob', 'mira']);
        expect(ch.me?.affiliation).toBe('owner');
        expect(ch.standing).toMatchObject({ id: 'p-ann', affiliation: 'owner', role: 'moderator' });
        expect(ch.memberJid('bob')).toBe(`${CHANNEL}/bob`);
        expect(ch.memberJid('')).toBe('');
        expect(ch.nickOf('p-bob')).toBe('bob');
        expect(ch.nickOf('id:p-bob')).toBe('bob');
        expect(ch.nickOf('pavel@another.im')).toBe('Pavel');
        expect(ch.nickOf('nobody@x')).toBe('nobody@x');
    });

    it('stands on info alone until the member list has us', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, CHANNEL);
        ch.refresh();
        transport.answer('muc3', 'info', INFO as unknown as JsonValue);
        transport.answer('muc3', 'members', []);
        await flush();
        expect(ch.me).toBeUndefined();
        expect(ch.standing).toEqual({ id: 'p-ann', affiliation: 'owner', role: 'moderator' });
    });

    it('follows the module’s events, filtered by account and channel', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, CHANNEL);
        const events: string[] = [];
        ch.onEvent = (e) => events.push(`${e.kind}:${e.target}`);
        ch.refresh();
        await answerReads(transport);
        transport.event('muc3', 'Subject', { acc: ACC, jid: CHANNEL, subject: 'New' });
        expect(ch.state.info?.subject).toBe('New');
        transport.event('muc3', 'Info', { acc: ACC, ...INFO, subject: 'From disco', open: 1 });
        expect(ch.state.info).toMatchObject({ subject: 'From disco', open: true });
        // Another channel's, and another account's: not ours.
        transport.event('muc3', 'Subject', { acc: ACC, jid: 'other@channels.another.im', subject: 'X' });
        transport.event('muc3', 'Subject', { acc: 'bob@x', jid: CHANNEL, subject: 'Y' });
        expect(ch.state.info?.subject).toBe('From disco');
        // `?join` on the event is tolerated.
        transport.event('muc3', 'Subject', { acc: ACC, jid: `${CHANNEL}?join`, subject: 'Z' });
        expect(ch.state.info?.subject).toBe('Z');

        // Members and Event both re-read the list; a subject event also patches.
        transport.event('muc3', 'Members', { acc: ACC, jid: CHANNEL });
        expect(transport.calls('muc3', 'members')).toHaveLength(2);
        transport.event('muc3', 'Event', { acc: ACC, jid: CHANNEL, seq: 4822, kind: 'subject', target: 'p-ann', value: 'Sprint 15', actor: ACC });
        expect(ch.state.info?.subject).toBe('Sprint 15');
        expect(transport.calls('muc3', 'members')).toHaveLength(3);
        expect(events).toEqual(['subject:p-ann']);

        transport.event('muc3', 'Error', { acc: ACC, jid: CHANNEL, condition: 'forbidden', text: 'Not a moderator' });
        expect(ch.state.error).toBe('Not a moderator');
        transport.event('muc3', 'Error', { acc: ACC, jid: CHANNEL, condition: 'forbidden' });
        expect(ch.state.error).toBe('forbidden');
    });

    it('re-reads on Joined and on connect, empties on Left, and drops stale answers', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, CHANNEL);
        ch.refresh();
        await answerReads(transport);
        transport.event('muc3', 'Left', { acc: ACC, jid: CHANNEL });
        expect(ch.state).toEqual({ info: null, members: [], error: '' });
        transport.event('muc3', 'Joined', { acc: ACC, jid: CHANNEL, seq: 4821 });
        expect(transport.calls('muc3', 'info')).toHaveLength(2);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('muc3', 'info')).toHaveLength(3);
        // The answer to the second read, arriving after the third was asked, is dropped.
        const [, stale] = transport.calls('muc3', 'members')[1]!;
        transport.deliver(['result', stale!, MEMBERS as unknown as JsonValue]);
        await flush();
        expect(ch.state.members).toEqual([]);
        ch.dispose();
        transport.event('muc3', 'Joined', { acc: ACC, jid: CHANNEL, seq: 4821 });
        expect(transport.calls('muc3', 'info')).toHaveLength(3);
    });

    it('sends every verb as a request with the §2 arguments, byte for byte', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, `${CHANNEL}?join`);
        ch.setRole('p7f3a91c', 'moderator');
        ch.setRole('bob@other.tld', 'visitor', { expires: '2026-09-14T18:00:00Z', reason: 'Mute for an hour' });
        ch.setAffiliation('p7f3a91c', 'admin', { expires: '', reason: '' });
        ch.ban('bob@other.tld', { expires: '2026-09-21T12:00:00Z', reason: 'Flood' });
        ch.mute('p7f3a91c', '2026-09-14T18:00:00Z');
        ch.mute('p7f3a91c', '', 'quiet');
        ch.unmute('p7f3a91c', 'member');
        ch.unmute('p9d8e7f6', 'admin');
        ch.invite('carol@third.tld');
        ch.invite('carol@third.tld', 'Join us');
        ch.setSubject('Sprint 15');
        ch.setSubject('');
        ch.changeNick('alice_afk');
        ch.changeNick('');
        ch.setRole('', 'visitor');
        ch.leave();
        ch.refreshInfo();
        ch.refreshMembers();
        void ch.whois('p7f3a91c');
        void ch.configGet();
        void ch.configSet({ fields: [] });
        expect(transport.sent.map((f) => [f[0], f[1], f[2], f.length === 4 ? 'request' : 'notify'])).toEqual([
            ['muc3', 'role', { acc: ACC, jid: CHANNEL, target: 'p7f3a91c', value: 'moderator' }, 'request'],
            ['muc3', 'role', { acc: ACC, jid: CHANNEL, target: 'bob@other.tld', value: 'visitor', expires: '2026-09-14T18:00:00Z', reason: 'Mute for an hour' }, 'request'],
            ['muc3', 'affiliation', { acc: ACC, jid: CHANNEL, target: 'p7f3a91c', value: 'admin' }, 'request'],
            ['muc3', 'affiliation', { acc: ACC, jid: CHANNEL, target: 'bob@other.tld', value: 'outcast', expires: '2026-09-21T12:00:00Z', reason: 'Flood' }, 'request'],
            ['muc3', 'role', { acc: ACC, jid: CHANNEL, target: 'p7f3a91c', value: 'visitor', expires: '2026-09-14T18:00:00Z' }, 'request'],
            ['muc3', 'role', { acc: ACC, jid: CHANNEL, target: 'p7f3a91c', value: 'visitor', reason: 'quiet' }, 'request'],
            ['muc3', 'role', { acc: ACC, jid: CHANNEL, target: 'p7f3a91c', value: 'participant' }, 'request'],
            ['muc3', 'role', { acc: ACC, jid: CHANNEL, target: 'p9d8e7f6', value: 'moderator' }, 'request'],
            ['muc3', 'invite', { acc: ACC, jid: CHANNEL, to: 'carol@third.tld' }, 'request'],
            ['muc3', 'invite', { acc: ACC, jid: CHANNEL, to: 'carol@third.tld', reason: 'Join us' }, 'request'],
            ['muc3', 'subject', { acc: ACC, jid: CHANNEL, subject: 'Sprint 15' }, 'request'],
            ['muc3', 'subject', { acc: ACC, jid: CHANNEL, subject: '' }, 'request'],
            ['muc3', 'nick', { acc: ACC, jid: CHANNEL, nick: 'alice_afk' }, 'request'],
            ['muc3', 'leave', { acc: ACC, jid: CHANNEL }, 'request'],
            ['muc3', 'refreshInfo', { acc: ACC, jid: CHANNEL }, 'request'],
            ['muc3', 'refreshMembers', { acc: ACC, jid: CHANNEL }, 'request'],
            ['muc3', 'whois', { acc: ACC, jid: CHANNEL, id: 'p7f3a91c' }, 'request'],
            ['muc3', 'configGet', { acc: ACC, jid: CHANNEL }, 'request'],
            ['muc3', 'configSet', { acc: ACC, jid: CHANNEL, form: { fields: [] } }, 'request'],
        ]);
    });

    it('reports a refusal by action and keeps the reason, cleared by the next success', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, CHANNEL);
        const failed: string[] = [];
        ch.onActionFailed = (a, m) => failed.push(`${a}: ${m}`);
        ch.ban('p-x');
        transport.fail('muc3', 'affiliation', 'forbidden');
        await flush();
        expect(failed).toEqual(['Ban: forbidden']);
        expect(ch.state.error).toBe('forbidden');
        ch.mute('p-x', '2026-09-14T18:00:00Z');
        transport.fail('muc3', 'role', 'not-allowed');
        await flush();
        expect(failed).toEqual(['Ban: forbidden', 'Mute: not-allowed']);
        ch.setSubject('ok');
        transport.answer('muc3', 'subject', '');
        await flush();
        expect(ch.state.error).toBe('');
    });

    it('resolves a PID through whois, and says why not', async () => {
        const { transport, store } = await setup();
        const ch = new Muc3Channel(store, ACC, CHANNEL);
        const p = ch.whois('p7f3a91c');
        transport.answer('muc3', 'whois', { id: 'p7f3a91c', jid: 'bob@other.tld' });
        await expect(p).resolves.toEqual({ id: 'p7f3a91c', jid: 'bob@other.tld' });
        const q = ch.whois('p-x');
        transport.fail('muc3', 'whois', 'forbidden');
        await expect(q).rejects.toThrow('forbidden');
    });
});

describe('Muc3Channels (account-wide)', () => {
    it('asks info once per channel, follows Info/Subject/Left, and re-asks on connect', async () => {
        const { transport, store } = await setup();
        const all = muc3Channels(store);
        expect(all.infoFor(ACC, `${CHANNEL}?join`)).toBeUndefined();
        expect(all.infoFor(ACC, CHANNEL)).toBeUndefined();
        expect(transport.calls('muc3', 'info')).toEqual([[{ acc: ACC, jid: CHANNEL }, expect.any(Number)]]);
        transport.answer('muc3', 'info', INFO as unknown as JsonValue);
        await flush();
        expect(all.infoFor(ACC, CHANNEL)?.anonymity).toBe('semi');
        transport.event('muc3', 'Subject', { acc: ACC, jid: CHANNEL, subject: 'S2' });
        expect(all.infoFor(ACC, CHANNEL)?.subject).toBe('S2');
        transport.event('muc3', 'Info', { acc: ACC, ...INFO, anonymity: 'none' });
        expect(all.infoFor(ACC, CHANNEL)?.anonymity).toBe('none');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('muc3', 'info')).toHaveLength(2);
        transport.event('muc3', 'Left', { acc: ACC, jid: CHANNEL });
        expect(all.infoFor(ACC, CHANNEL)).toBeUndefined();
        expect(transport.calls('muc3', 'info')).toHaveLength(3);
        // A chat that is not a channel: the module says so once, and is not asked again.
        transport.fail('muc3', 'info', 'item-not-found');
        await flush();
        expect(all.infoFor(ACC, CHANNEL)).toBeNull();
        expect(transport.calls('muc3', 'info')).toHaveLength(3);
    });

    it('keeps the newest event as a notice for a while, and hands on invites and errors', async () => {
        const { transport, store } = await setup();
        const all = muc3Channels(store);
        const invites: unknown[] = [];
        const errors: string[] = [];
        all.onInvite = (i) => invites.push(i);
        all.onError = (acc, jid, text) => errors.push(`${acc} ${jid} ${text}`);
        transport.event('muc3', 'Event', { acc: ACC, jid: CHANNEL, seq: 5, kind: 'nick', target: 'p-bob', value: 'robert' });
        expect(all.noticeFor(ACC, `${CHANNEL}?join`)?.text).toBe('p-bob is now known as robert');
        expect(all.noticeFor(ACC, 'other@channels.another.im')).toBeUndefined();
        all.dismiss(ACC, CHANNEL);
        expect(all.noticeFor(ACC, CHANNEL)).toBeUndefined();
        transport.event('muc3', 'Event', { acc: ACC, jid: CHANNEL, seq: 6, kind: 'join', target: 'p-x' });
        const n = all.noticeFor(ACC, CHANNEL)!;
        expect(n.text).toBe('p-x joined');
        expect(Date.now() - n.at).toBeLessThan(NOTICE_MS);

        transport.event('muc3', 'Invite', { acc: ACC, jid: 'other@channels.another.im', from: 'carol@third.tld', reason: 'Come', name: 'Other' });
        expect(invites).toEqual([{ acc: ACC, jid: 'other@channels.another.im', from: 'carol@third.tld', reason: 'Come', name: 'Other' }]);
        transport.event('muc3', 'Error', { acc: ACC, jid: CHANNEL, condition: 'forbidden', text: '' });
        expect(errors).toEqual([`${ACC} ${CHANNEL} forbidden`]);

        // Accepting is a join by bare JID; leaving likewise.
        void all.join(ACC, 'other@channels.another.im?join');
        void all.join(ACC, 'x@channels.another.im', 'me', 'pw');
        void all.leave(ACC, `${CHANNEL}?join`);
        expect(transport.calls('muc3', 'join').map((c) => c[0])).toEqual([
            { acc: ACC, jid: 'other@channels.another.im' },
            { acc: ACC, jid: 'x@channels.another.im', nick: 'me', password: 'pw' },
        ]);
        expect(transport.calls('muc3', 'leave').map((c) => c[0])).toEqual([{ acc: ACC, jid: CHANNEL }]);
    });
});

describe('probeChannel', () => {
    it('asks muc3 probe by bare JID and reads 1/0, false on refusal', async () => {
        const { transport, backend } = await fakeBackend();
        const a = probeChannel(backend, ACC, `${CHANNEL}?join`);
        expect(transport.calls('muc3', 'probe')[0]![0]).toEqual({ acc: ACC, jid: CHANNEL });
        transport.answer('muc3', 'probe', 1);
        await expect(a).resolves.toBe(true);
        const b = probeChannel(backend, ACC, 'room@conference.x');
        transport.answer('muc3', 'probe', 0);
        await expect(b).resolves.toBe(false);
        const c = probeChannel(backend, ACC, 'x@y');
        transport.fail('muc3', 'probe', 'unimplemented method muc3.probe');
        await expect(c).resolves.toBe(false);
    });
});
