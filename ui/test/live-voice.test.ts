import { describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { isGhost, isLiveOccupant, isLiveVoice, isVoiceRow, roomRows, roomWorkspaceRows, type ListItem, type MuxLiveCall } from '../src/protocol/mux.js';
import { guestUri, guestWebLink, voiceOfRoom, withVoice } from '../src/state/guest-link.js';
import { classify } from '../src/state/deep-link.js';

/*
 * Live voice in the chat list (lane VD, the user's ask of 2026-11-27): while
 * we are in a call of a MUX voice channel, that room's row goes to the very
 * top, and on its page (the user, 2026-12-01: no nesting) the live channel
 * with who is in it; and a link into a voice channel ("Invite to voice",
 * `;voice=`).
 */

const ACC = 'ann@another.im';

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

const chans = [
    { jid: 'p@m', name: 'general', position: 10 },
    { jid: 'p.dev@m', name: 'dev', position: 20 },
    { jid: 'p.voice@m', name: 'Voice', kind: 'voice', position: 30 },
    { jid: 'p.stage@m', name: 'Stage', kind: 'voice', position: 40 },
];

const ids = (out: ListItem[]) =>
    out.map((x) =>
        isVoiceRow(x) ? `voice ${x.jid}` : isGhost(x) ? `ghost ${x.jid}` : isLiveVoice(x) ? `live ${x.jid}` : isLiveOccupant(x) ? `occ ${x.occupant_id}` : x.jid,
    );

const call: MuxLiveCall = { jid: 'p.voice@m', occupants: ['occ-me', 'occ-bob'] };

describe('the room of our voice call on top of the list', () => {
    const opts = (live: MuxLiveCall | null, o: { listed?: string[] } = {}) => ({
        acc: () => ACC,
        listed: () => o.listed ?? [],
        channels: () => chans,
        live: (_acc: string, room: string) => (room === 'p@m' ? live : null),
    });
    const rows = () => [
        row({ jid: 'pin@x', groupchat: false, pinned: 1 }),
        row({ jid: 'a@x', groupchat: false }),
        row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2 }),
        row({ jid: 'p@m', mux_room: 'p@m' }),
    ];

    it("puts the room's row above the pinned rows, marked live, its channels' unread on it, nothing under it", () => {
        const out = roomRows(rows(), opts(call));
        expect(ids(out)).toEqual(['p@m', 'pin@x', 'a@x']);
        expect(out[0]).toMatchObject({ unread: 2, mux_place: { head: { room: 'p@m', live: true } } });
    });

    it('keeps a channel shown on its own as its own row, a shown voice channel too', () => {
        const out = roomRows(rows(), opts(call, { listed: ['p.dev@m', 'p.voice@m'] }));
        expect(ids(out)).toEqual(['p@m', 'pin@x', 'a@x', 'p.dev@m', 'voice p.voice@m']);
    });

    it('goes back to its place once we leave', () => {
        const out = roomRows(rows(), opts(null));
        expect(ids(out)).toEqual(['pin@x', 'a@x', 'p@m']);
        expect((out[2] as { mux_place?: { head?: { live?: boolean } } }).mux_place?.head?.live).toBeUndefined();
    });
});

describe("the room of our voice call on its page", () => {
    const o = (live: MuxLiveCall | null) => ({ acc: () => ACC, channels: () => chans, live: () => live, heads: true });

    it('lists the live channel with who is in it where its channel stands; the lobby first while the list is not read', () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m' }), row({ jid: 'p@m', mux_room: 'p@m' })];
        expect(ids(roomWorkspaceRows(rows, ACC, 'p@m', o(call)))).toEqual(['p@m', 'p.dev@m', 'live p.voice@m', 'occ occ-me', 'occ occ-bob', 'ghost p.stage@m']);
        expect(ids(roomWorkspaceRows(rows, ACC, 'p@m', { ...o(call), channels: () => null })).slice(0, 4)).toEqual(['p@m', 'live p.voice@m', 'occ occ-me', 'occ occ-bob']);
    });
});

describe("the room of our voice call on top of its own workspace", () => {
    const o = (live: MuxLiveCall | null) => ({ acc: () => ACC, channels: () => chans, live: () => live });

    it('lists its channels first, above the pinned rows, the live one with who is in it', () => {
        const rows = [row({ jid: 'pin@x', groupchat: false, pinned: 1 }), row({ jid: 'p.dev@m', mux_room: 'p@m' }), row({ jid: 'p@m', mux_room: 'p@m' })];
        const out = roomWorkspaceRows(rows, ACC, 'p@m', o(call));
        expect(ids(out)).toEqual(['p@m', 'p.dev@m', 'live p.voice@m', 'occ occ-me', 'occ occ-bob', 'ghost p.stage@m', 'pin@x']);
        expect(out[2]).toMatchObject({ name: 'Voice', room: 'p@m' });
        expect(ids(roomWorkspaceRows(rows, ACC, 'p@m', o(null)))).toEqual(['pin@x', 'p@m', 'p.dev@m', 'ghost p.voice@m', 'ghost p.stage@m']);
    });
});

describe('a link into a voice channel', () => {
    it('adds the channel to the join link and to the browser link (the landing page, the link in its fragment)', () => {
        expect(withVoice('xmpp:p@m?join;password=t', 'P.Voice@m')).toBe('xmpp:p@m?join;password=t;voice=p.voice%40m');
        expect(withVoice('xmpp:p@m?join;password=t', '')).toBe('xmpp:p@m?join;password=t');
        expect(guestUri({ room: 'p@m', token: 't', voice: 'p.voice@m' })).toBe('xmpp:p@m?join;password=t;voice=p.voice%40m');
        expect(guestWebLink('https://web.example/', { room: 'p@m', token: 't', voice: 'p.voice@m' })).toBe('https://web.example/i/#xmpp:p@m?join;password=t;voice=p.voice%40m');
        expect(guestWebLink('https://web.example/', { room: 'p@m', token: 't' })).toBe('https://web.example/m/p@m/t');
    });

    it("reads it back only for a channel of the room's service", () => {
        expect(classify('xmpp:p@m?join;password=t;voice=p.voice%40m')).toMatchObject({ kind: 'join', jid: 'p@m', password: 't', voice: 'p.voice@m' });
        expect(classify('xmpp:p@m?join;password=t;voice=evil%40elsewhere')).not.toHaveProperty('voice');
        expect(voiceOfRoom('p@m', 'not a jid')).toBe('');
    });
});
