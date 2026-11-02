import { describe, expect, it } from 'vitest';
import { CHATS, HISTORY, ROSTER } from '../src/protocol/mock/fixtures.js';
import { findMockHandler, mockStartups, mockWorld, type MockContext } from '../src/protocol/mock/handlers.js';
import '../src/protocol/mock/features.js';
import { MOCK_ROOMS } from '../src/protocol/mock/rooms.js';
import { useShowcase } from '../src/protocol/mock/showcase.js';

/*
 * The README's world (tools/screenshots.py): the fixtures swapped in place
 * for invented people, the knocking startups quiet, everyone online and
 * every key verified. Its own file, as it changes the fixtures for good.
 */
describe('the showcase world', () => {
    useShowcase();

    it('replaces the fixtures, none of the test people left', () => {
        expect(mockWorld.showcase).toBe(true);
        expect(CHATS.map((c) => c.name)).toEqual([
            'Ann Kask', 'Lena Ots', 'Saturday hike', 'Tomás Varga', 'Mari Kask', 'Book club', 'Kaito Mori', 'Climbing crew',
            'Noor Haddad', 'Priya Nair', 'Family', 'Jonas Berg', 'Sofia Reyes', 'Erik Lund', 'Maja Holm',
        ]);
        // Our own chat on top, pinned, as the backend marks it; a room muted with its crossed bell.
        expect(CHATS[0]).toMatchObject({ jid: 'ann@another.im', self: 1, pinned: 2 });
        expect(CHATS.find((c) => c.name === 'Climbing crew')).toMatchObject({ muted: 1, notify: 'none' });
        expect(ROSTER.some((r) => r.jid.startsWith('pavel@') || r.jid.startsWith('mira@'))).toBe(false);
        expect(Object.keys(HISTORY)).not.toContain('pavel@another.im');
        expect(MOCK_ROOMS['hike@conference.another.im']!.occupants.map((o) => o.nick)).toEqual(['ann', 'Lena', 'Noor']);
        for (const c of CHATS) expect(c.last_message).toBe(HISTORY[c.jid]!.at(-1));
    });

    it('marks each @ann over the name, in code points', () => {
        const rows = HISTORY['hike@conference.another.im']!.filter((m) => m.mentions_me);
        expect(rows).toHaveLength(2);
        for (const m of rows) {
            const [mention] = m.mentions!;
            const body = [...(m.content!.body ?? '')];
            expect(body.slice(mention!.begin, mention!.end).join('')).toBe('@ann');
        }
    });

    it('answers presence for its people and keeps the rest', () => {
        const get = findMockHandler('presence.get')!;
        const ctx = { acc: 'ann@another.im', state: new Map() } as unknown as MockContext;
        expect(get({ jid: 'lena@example.org' }, ctx)).toMatchObject({ show: 'available' });
        expect(get({ jid: 'tomas@another.im' }, ctx)).toMatchObject({ show: 'away' });
        expect(get({ jid: 'nobody@example.org' }, ctx)).toMatchObject({ show: 'offline' });
    });

    it('verifies every key before a list is read', () => {
        const state = new Map<string, unknown>();
        const ctx = { acc: 'ann@another.im', state, later: () => undefined, emit: () => undefined, scripted: false } as unknown as MockContext;
        mockStartups().at(-1)!(ctx);
        const lists = state.get('omemo-trust') as Map<string, Array<{ trust: string; fingerprint: string }>>;
        expect(lists.get('ann@another.im\nlena@example.org')![0]).toMatchObject({ trust: 'trusted' });
        expect(lists.get('ann@another.im\nlena@example.org')![0]!.fingerprint).toHaveLength(66);
        expect(lists.get('ann@another.im\nhike@conference.another.im')!.map((k) => (k as unknown as { jid: string }).jid)).toEqual(['lena@example.org', 'noor@example.net']);
        expect(lists.get('ann@another.im\nclimbing@conference.another.im')).toEqual([]);
        const trust = findMockHandler('omemo.trust_list')!;
        expect(trust({}, { ...ctx, jid: 'noor@example.net' } as MockContext)).toEqual([expect.objectContaining({ trust: 'trusted', verified: true })]);
    });
});
