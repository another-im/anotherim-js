/**
 * Our account's sessions (state/sessions.ts): XEP-0494's `clients list`
 * joined to our presence resources, or the resources alone where the
 * server can't manage sessions.
 */
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { buildSessions, guessPlatform, isoMs, omemoForSessions, ownResources, type Session } from '../src/state/sessions.js';
import type { OmemoDevice } from '../src/state/omemo.js';

const ME = { resource: 'web', uaId: 'ua-1' };
const now = Date.UTC(2026, 9, 27, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

const RES = ownResources({
    web: { show: '', status: '', priority: 0, idle_since: 0, client_form: 'web', client: { name: 'another.im (Js)' } },
    'another.im.Rk2vX0aQ-p': { show: 'away', status: '', priority: 0, idle_since: 0, client_form: 'phone', client: { name: 'another.im' } },
});

function client(over: Record<string, JsonValue>): Record<string, JsonValue> {
    return { id: 'x', type: 'session', connected: false, first_seen: '', last_seen: '', software: '', uri: '', device: '', auth: ['password'], permission: '', ...over };
}

describe('sessions', () => {
    it('reads `presence resources` into resources with their form, client and show', () => {
        expect(RES).toEqual([
            { resource: 'web', form: 'web', client: 'another.im (Js)', os: '', show: '', idleSince: 0 },
            { resource: 'another.im.Rk2vX0aQ-p', form: 'phone', client: 'another.im', os: '', show: 'away', idleSince: 0 },
        ]);
        expect(ownResources(null)).toEqual([]);
    });

    it('lists the XEP-0494 clients online and signed in apart, this device first by its user-agent id', () => {
        const s = buildSessions(
            [
                client({ id: 'client/ua-2', connected: true, software: 'Gajim', device: 'laptop', last_seen: iso(now - 60_000) }),
                client({ id: 'client/ua-1', connected: true, software: 'another.im', last_seen: iso(now - 3600_000) }),
                client({ id: 'grant/g', type: 'access', auth: ['grant'], software: 'REST client', last_seen: iso(now - 9 * 86_400_000) }),
                client({ id: 'client/ua-3', software: 'Dino', last_seen: iso(now - 86_400_000) }),
            ],
            [],
            ME,
        );
        expect(s.managed).toBe(true);
        expect(s.online.map((x) => [x.id, x.here])).toEqual([
            ['client/ua-1', true],
            ['client/ua-2', false],
        ]);
        // Not connected: the most recently seen first.
        expect(s.signedIn.map((x) => x.id)).toEqual(['client/ua-3', 'grant/g']);
        expect(s.signedIn[1]!.auth).toEqual(['grant']);
    });

    it('joins a client to its online resource where the server names it, for its form and show, and marks ours by the bound resource', () => {
        const s = buildSessions(
            [
                client({ id: 'a', connected: 'true', software: 'another.im', resource: 'web', ip: '198.51.100.23' }),
                client({ id: 'b', connected: true, software: 'another.im', device: 'Pixel 8', resource: 'another.im.Rk2vX0aQ-p' }),
                // Connected by the XEP but its resource is not online: waiting to resume.
                client({ id: 'c', connected: true, software: 'Conversations', resource: 'Conversations.x7Gq', last_seen: iso(now - 600_000) }),
                client({ id: 'd', connected: true, software: 'Monal', state: 'hibernated' }),
            ],
            RES,
            { resource: 'web', uaId: '' },
        );
        expect(s.online.map((x) => [x.id, x.here, x.form, x.show, x.ip])).toEqual([
            ['a', true, 'web', '', '198.51.100.23'],
            ['b', false, 'phone', 'away', ''],
        ]);
        expect(s.signedIn.map((x) => [x.id, x.hibernated, x.connected])).toEqual([
            ['c', true, false],
            ['d', true, false],
        ]);
    });

    it("reads anotherim-server's sessions, push registrations and last address: this device by the bound resource, a client whose sessions all wait to resume apart", () => {
        const sess = (resource: string, state: string, since = '') => ({ resource, ip: '203.0.113.7', state, since, conn: 'c2s' });
        const s = buildSessions(
            [
                client({ id: 'c1', connected: true, software: 'another.im', sessions: [sess('another.im.Rk2vX0aQ-p', 'online', iso(now - 7200_000))], push: ['push.another.im'] }),
                client({ id: 'c2', connected: true, software: 'another.im', sessions: [sess('web', 'online', iso(now - 600_000))], push: [] }),
                client({ id: 'c3', connected: true, software: 'Conversations', sessions: [sess('Conversations.x7Gq', 'hibernated')] }),
                // Online by the server's word though its presence is not here (yet): online.
                client({ id: 'c4', connected: true, software: 'Dino', sessions: [sess('dino.Ab', 'online')] }),
                client({ id: 'c5', connected: false, software: 'Gajim', sessions: [], last_ip: '192.0.2.140' }),
                client({ id: 'p1', type: 'access', connected: false, auth: [], push: ['push.another.im'] }),
                client({ id: 'p2', type: 'access', connected: false, auth: [] }),
            ],
            RES,
            { resource: 'web', uaId: 'nothing-listed' },
        );
        expect(s.online.map((x) => [x.id, x.here, x.form, x.resource, x.push])).toEqual([
            ['c2', true, 'web', 'web', false],
            ['c1', false, 'phone', 'another.im.Rk2vX0aQ-p', true],
            ['c4', false, '', 'dino.Ab', false],
        ]);
        expect(s.online[1]!.since).toBe(now - 7200_000);
        expect(s.online[1]!.ip).toBe('203.0.113.7');
        expect(s.signedIn.map((x) => [x.id, x.hibernated, x.name, x.ip])).toEqual([
            ['c3', true, 'Conversations', '203.0.113.7'],
            ['c5', false, 'Gajim', '192.0.2.140'],
            ['p1', false, 'Push notifications', ''],
            ['p2', false, 'Unknown app', ''],
        ]);
    });

    it('falls back to our online resources where the server answered no list', () => {
        const s = buildSessions(null, RES, ME);
        expect(s.managed).toBe(false);
        expect(s.online.map((x) => [x.resource, x.here, x.id, x.name])).toEqual([
            ['web', true, '', 'another.im (Js)'],
            ['another.im.Rk2vX0aQ-p', false, '', 'another.im'],
        ]);
        expect(s.signedIn).toEqual([]);
    });

    it('takes the stamps the server sent and guesses a platform from the user agent', () => {
        expect(isoMs('2023-04-06T14:26:08Z')).toBe(Date.UTC(2023, 3, 6, 14, 26, 8));
        expect(isoMs('')).toBe(0);
        expect(isoMs('soon')).toBe(0);
        expect(guessPlatform('Conversations Pixel 8 (Android)')).toEqual({ form: 'phone', platform: 'Android' });
        expect(guessPlatform('Monal iPhone')).toEqual({ form: 'phone', platform: 'iOS' });
        expect(guessPlatform('Monal iPad')).toEqual({ form: 'tablet', platform: 'iPadOS' });
        expect(guessPlatform('Gajim Work laptop (Windows)')).toEqual({ form: 'pc', platform: 'Windows' });
        expect(guessPlatform('Conversations Galaxy Tab S9')).toEqual({ form: 'tablet', platform: '' });
        expect(guessPlatform('Dino Linux')).toEqual({ form: 'pc', platform: 'Linux' });
        expect(guessPlatform('converse.js Firefox')).toEqual({ form: 'web', platform: '' });
        expect(guessPlatform('REST client')).toEqual({ form: '', platform: '' });
    });
});

describe('omemoForSessions', () => {
    const session = (over: Partial<Session>): Session => ({
        id: '', name: '', device: '', form: '', platform: '', ip: '', resource: '', connected: true, hibernated: false, since: 0,
        push: false, firstSeen: 0, lastSeen: 0, auth: [], show: '', idleSince: 0, here: false, ...over,
    });
    const dev = (device: number, label: string, over: Partial<OmemoDevice> = {}): OmemoDevice => ({
        device, trust: 'undecided', fingerprint: `05${device}`, active: true, label, profiles: [], lastActive: 0, verified: false, newFingerprint: '', ...over,
    });

    it('pairs a session with the device labelled with its device name or resource, then its software, case and spaces aside', () => {
        const phone = session({ id: 'p', name: 'another.im', device: 'Pixel 8' });
        const laptop = session({ id: 'l', name: 'Dino', platform: 'Linux', resource: 'dino.x1' });
        const tab = session({ id: 't', name: 'Monal' });
        const got = omemoForSessions([phone, laptop, tab], [dev(1, ' pixel  8 '), dev(2, 'Dino (Linux)'), dev(3, 'monal')]);
        expect([got.get(phone)?.device, got.get(laptop)?.device, got.get(tab)?.device]).toEqual([1, 2, 3]);
        expect(omemoForSessions([laptop], [dev(4, 'dino.x1')]).get(laptop)?.device).toBe(4);
    });

    it('pairs a session first with the device last seen sending from its resource, exactly, whatever the labels', () => {
        // Every another.im install labels itself alike: the label alone pairs none of these.
        const phone = session({ id: 'p', name: 'another.im', device: 'Pixel 8', resource: 'another.im.Rk2v' });
        const tab = session({ id: 't', name: 'another.im', resource: 'another.im.Q9z1' });
        const js = 'another.im (Js)';
        const got = omemoForSessions([phone, tab], [
            dev(1, js, { resource: 'another.im.Q9z1', resourceSeen: 100 }),
            dev(2, js, { resource: 'another.im.Rk2v', resourceSeen: 90 }),
        ]);
        expect([got.get(phone)?.device, got.get(tab)?.device]).toEqual([2, 1]);
        // Exact: another case is another resource; nor does a resource stand in for a label.
        expect(omemoForSessions([tab], [dev(1, js, { resource: 'Another.im.q9z1' })]).size).toBe(0);
        // The resource first, then the labels for what is left.
        const dino = session({ id: 'd', name: 'Dino', resource: 'dino.x1' });
        const both = omemoForSessions([phone, dino], [dev(3, 'Pixel 8', { resource: 'dino.x1' }), dev(4, 'Pixel 8')]);
        expect([both.get(dino)?.device, both.get(phone)?.device]).toEqual([3, 4]);
        // A device known by its resource alone, unlabelled.
        expect(omemoForSessions([tab], [dev(5, '', { resource: 'another.im.Q9z1' })]).get(tab)?.device).toBe(5);
    });

    it('of two devices last seen at one resource takes the later, and none on a tie; a session with no resource falls back to the labels', () => {
        const tab = session({ id: 't', name: 'another.im', device: 'Pixel 8', resource: 'r1' });
        const again = [dev(1, 'Pixel 8', { resource: 'r1', resourceSeen: 10 }), dev(2, 'x', { resource: 'r1', resourceSeen: 20 })];
        expect(omemoForSessions([tab], again).get(tab)?.device).toBe(2);
        const tie = [dev(1, 'Pixel 8', { resource: 'r1', resourceSeen: 20 }), dev(2, 'x', { resource: 'r1', resourceSeen: 20 })];
        // Contested by resource: not paired by its label either.
        expect(omemoForSessions([tab], tie).size).toBe(0);
        const off = session({ id: 'o', name: 'Gajim', device: 'Work laptop' });
        expect(omemoForSessions([off], [dev(1, 'Work laptop', { resource: 'gajim.1' })]).get(off)?.device).toBe(1);
        // This device is never paired, its resource notwithstanding.
        const here = session({ id: 'h', name: 'another.im', resource: 'r9', here: true });
        expect(omemoForSessions([here], [dev(1, '', { resource: 'r9' })]).size).toBe(0);
    });

    it('gives none where two sessions or two devices share the name, nor this device, an inactive or keyless or unlabelled device', () => {
        const a = session({ id: 'a', name: 'another.im (Js)' });
        const b = session({ id: 'b', name: 'another.im (Js)' });
        expect(omemoForSessions([a, b], [dev(1, 'another.im (Js)')]).size).toBe(0);
        expect(omemoForSessions([a], [dev(1, 'another.im (Js)'), dev(2, 'another.im (Js)')]).size).toBe(0);
        // Contested by device name: not paired by the software's name either.
        const p1 = session({ id: 'p1', name: 'X', device: 'Pixel' });
        const p2 = session({ id: 'p2', name: 'Y', device: 'Pixel' });
        expect(omemoForSessions([p1, p2], [dev(1, 'Pixel'), dev(2, 'X')]).get(p1)).toBeUndefined();
        const here = session({ id: 'h', name: 'Gajim', here: true });
        expect(omemoForSessions([here], [dev(1, 'Gajim')]).size).toBe(0);
        const g = session({ id: 'g', name: 'Gajim' });
        expect(omemoForSessions([g], [dev(1, 'Gajim', { active: false })]).size).toBe(0);
        expect(omemoForSessions([g], [dev(1, 'Gajim', { fingerprint: '' })]).size).toBe(0);
        expect(omemoForSessions([session({ id: 'n' })], [dev(1, '')]).size).toBe(0);
    });
});
