import { describe, expect, it } from 'vitest';
import { authors, changedNames } from '../src/state/authors.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * author <Changed> in its two shapes: one sender (-from/-name), and since
 * libtacky 1.1.0 several at once (-authors {from_jid name ...}), as an
 * archive page or a fresh session's rebuild tells them.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

async function mapped() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const names = authors(store);
    let told = 0;
    names.subscribe(() => told++);
    names.names(ACC, ROOM);
    transport.answer('author', 'get', { [`${ROOM}/ann`]: 'Ann' });
    await flush();
    return { transport, names, told: () => told };
}

describe('author <Changed>', () => {
    it('applies one sender, -from and -name', async () => {
        const { transport, names } = await mapped();
        transport.event('author', 'Changed', { acc: ACC, chat: ROOM, from: `${ROOM}/tim`, name: 'Tim' });
        expect(names.names(ACC, ROOM)).toEqual({ [`${ROOM}/ann`]: 'Ann', [`${ROOM}/tim`]: 'Tim' });
    });

    it('applies several at once, -authors, in one change', async () => {
        const { transport, names, told } = await mapped();
        const before = told();
        transport.event('author', 'Changed', {
            acc: ACC,
            chat: ROOM,
            authors: { [`${ROOM}/tim`]: 'Tim', [`${ROOM}/mira`]: 'Mira', [`${ROOM}/ann`]: 'Ann B.' },
        });
        expect(names.names(ACC, ROOM)).toEqual({ [`${ROOM}/ann`]: 'Ann B.', [`${ROOM}/tim`]: 'Tim', [`${ROOM}/mira`]: 'Mira' });
        expect(told() - before).toBe(1);
    });

    it('leaves a chat whose map was never asked for alone, and ignores an empty change', async () => {
        const { transport, names, told } = await mapped();
        const before = told();
        transport.event('author', 'Changed', { acc: ACC, chat: 'other@muc', authors: { 'other@muc/x': 'X' } });
        transport.event('author', 'Changed', { acc: ACC, chat: ROOM, authors: {} });
        expect(told()).toBe(before);
        expect(names.names(ACC, ROOM)).toEqual({ [`${ROOM}/ann`]: 'Ann' });
    });
});

describe('changedNames', () => {
    it('reads the map, a flat Tcl list, and the single shape', () => {
        expect(changedNames({ authors: { a: 'A', b: 'B' } })).toEqual({ a: 'A', b: 'B' });
        expect(changedNames({ authors: ['a', 'A', 'b', 'B'] })).toEqual({ a: 'A', b: 'B' });
        expect(changedNames({ from: 'a', name: 'A' })).toEqual({ a: 'A' });
        expect(changedNames({ from: 'a' })).toEqual({ a: '' });
        expect(changedNames({})).toEqual({});
    });
});
