// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { MentionSource } from '../src/state/mentions.js';
import { Store } from '../src/state/store.js';
import { roomReactorNames } from '../src/views/message-feed.js';

/* A room row's reactors who came by a bare address: named as the room, else the roster, knows them (issue #250's leftover). */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

describe("a room row's reactor names", () => {
    it('takes the room’s name, else the roster’s, never names a nick or us, and leaves an unknown address out', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const people = { acc: ACC, room: ROOM, people: () => [{ nick: 'kadri', jid: 'kadri@example.org', absent: true, name: 'Kadri K.' }], subscribe: () => () => undefined } as MentionSource;
        const reactions = { '\u{1f44d}': { reactors: ['kadri@example.org', 'pavel@another.im', 'nobody@example.com', 'reed', ACC, `${ROOM}/mira`], mine: true } };
        expect(roomReactorNames({ store, acc: ACC, people }, { reactions })).toEqual({ 'kadri@example.org': 'Kadri K.', 'pavel@another.im': 'Pavel' });
        expect(roomReactorNames({ store, acc: ACC, people }, { reactions: { x: { reactors: ['reed'], mine: false } } })).toEqual({});
        // Asked again for the same row: the same map, so the row is not drawn again.
        expect(roomReactorNames({ store, acc: ACC, people }, { reactions })).toBe(roomReactorNames({ store, acc: ACC, people }, { reactions }));
        await backend.stop();
    });
});
