import { describe, expect, it } from 'vitest';
import { MediaList } from '../src/state/media.js';
import { fakeBackend, flush } from './fake-transport.js';

/* The media sheet's list over an answer that is neither a list nor holds one. */

describe('a chat’s media list', () => {
    it('says which chat it is of, and takes an answer it cannot read as an empty, finished page', async () => {
        const { transport, backend } = await fakeBackend();
        const list = new MediaList(backend, 'ann@another.im', 'pavel@another.im');
        expect([list.acc, list.chat]).toEqual(['ann@another.im', 'pavel@another.im']);
        list.pick('file');
        transport.answer('message', 'media', { count: 3 });
        await flush();
        expect(list.state).toMatchObject({ items: [], loaded: true, complete: true, failed: false });
    });
});
