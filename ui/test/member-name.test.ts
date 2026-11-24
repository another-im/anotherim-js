import { describe, expect, it } from 'vitest';
import { memberName, rosterName } from '../src/state/member-name.js';
import { presentReaders } from '../src/views/room-views.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';
import { peopleAnswer } from './people-answer.js';

/*
 * The user, 2026-11-24, of a MUC/Sub room's Offline section listing bare
 * addresses: "I surely know who bmt@another.im is". An absent member goes by
 * the roster's name first, then the room nick, then the name libtacky found
 * (XEP-0172 or vCard), then a 1:1 chat's name; '' leaves the address to the
 * row. The readers' list names a reader who is not here the same way.
 */

const ACC = 'ann@another.im';
const OTHER = 'ann@other.im';

async function store() {
    return seededStore({
        [ACC]: [
            chatRow({ jid: 'bmt@another.im', name: 'Boris M', name_source: 'roster', source: 'roster' }),
            chatRow({ jid: 'msg@another.im', name: 'Masha', name_source: 'pep' }),
            chatRow({ jid: 'plain@another.im', name: 'plain@another.im' }),
        ],
        [OTHER]: [chatRow({ jid: 'bmt@another.im', name: 'Other Boris', name_source: 'roster', source: 'roster' })],
    });
}

describe('an absent member name', () => {
    it('is the roster name first, then the room nick, then libtacky name, then a 1:1 chat name, else empty', async () => {
        const { store: s } = await store();
        expect(memberName(s, ACC, { nick: 'bmt', jid: 'bmt@another.im/phone' })).toBe('Boris M');
        expect(memberName(s, OTHER, { nick: 'bmt', jid: 'bmt@another.im' })).toBe('Other Boris');
        expect(memberName(s, ACC, { nick: 'helta', jid: 'helta@narayana.im', name: 'Helta' })).toBe('helta');
        expect(memberName(s, ACC, { nick: '', jid: 'helta@narayana.im', name: 'Helta' })).toBe('Helta');
        expect(memberName(s, ACC, { nick: '', jid: 'msg@another.im' })).toBe('Masha');
        expect(memberName(s, ACC, { nick: '', jid: 'plain@another.im' })).toBe('');
        expect(rosterName(s, ACC, 'msg@another.im')).toBe('');
    });

    it("names a room's reader who is not here by the roster's name, and leaves one here as the room names them", async () => {
        const { transport, store: s } = await store();
        const room = 'r@muc.another.im';
        const reader = (nick: string, real: string) => ({ reader: `jid:${real}`, nick, real_jid: real, timestamp: 1, read_at: 0 });
        const list = [reader('bmt', 'bmt@another.im'), reader('zed', 'zed@another.im')];
        expect(presentReaders(s, ACC, room, list).map((r) => r.name ?? r.nick)).toEqual(['Boris M', 'zed']);
        transport.answer('muc', 'my_nick', 'me');
        transport.answer('muc', 'people', peopleAnswer([{ nick: 'boris', jid: 'bmt@another.im/pc', role: 'participant' }]));
        await flush();
        expect(presentReaders(s, ACC, room, list).map((r) => r.name ?? r.nick)).toEqual(['boris', 'zed']);
    });
});
