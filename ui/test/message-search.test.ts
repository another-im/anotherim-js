// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { MessageSearch, searchSnippet } from '../src/state/message-search.js';
import { Store } from '../src/state/store.js';
import '../src/views/message-hits.js';
import type { AimMessageHits } from '../src/views/message-hits.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

const ACC = 'ann@another.im';

function hit(ts: number, chat: string, body: string, over: Record<string, JsonValue> = {}): JsonValue {
    return {
        timestamp: ts,
        chat_jid: chat,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: chat,
        content: { type: 'text', body, matches: [{ offset: 0, length: 3 }] },
        ...over,
    };
}

describe('MessageSearch', () => {
    it('asks for a local page with its own tag, cancelling first', async () => {
        const { transport, backend } = await fakeBackend();
        const s = new MessageSearch(backend);
        s.search(ACC, 'duck');
        expect(transport.sent).toEqual([
            ['message', 'cancel', { acc: ACC, tag: s.tag }],
            ['message', 'search', { acc: ACC, query: 'duck', limit: 30, tag: s.tag, source: 'local' }, expect.any(Number)],
        ]);
        expect(s.tag).toMatch(/^anotherim\/search\/\d+$/);
        expect(new MessageSearch(backend).tag).not.toBe(s.tag);
        expect(s.state.searching).toBe(true);
    });

    it('pages back from the store cursor, and appends', async () => {
        const { transport, backend } = await fakeBackend();
        const s = new MessageSearch(backend);
        s.search(ACC, 'duc');
        transport.answer('message', 'search', {
            messages: [hit(9, 'a@x', 'duck')],
            complete: false,
            last: 9,
            last_chat_jid: 'a@x',
        });
        await flush();
        expect(s.state).toMatchObject({ searching: false, searched: true, complete: false });
        s.loadMore();
        expect(transport.calls('message', 'search').at(-1)![0]).toEqual({
            acc: ACC,
            query: 'duc',
            limit: 30,
            tag: s.tag,
            source: 'local',
            before: 9,
            before_chat_jid: 'a@x',
        });
        // One page out at a time.
        s.loadMore();
        expect(transport.calls('message', 'search')).toHaveLength(2);
        transport.answer('message', 'search', { messages: [hit(3, 'b@x', 'duct')], complete: true, last: 3 });
        await flush();
        expect(s.state.hits.map((h) => h.timestamp)).toEqual([9, 3]);
        expect(s.state.complete).toBe(true);
        s.loadMore();
        expect(transport.calls('message', 'search')).toHaveLength(2);
    });

    it('counts a zero cursor as the end, and a rejected search as a failure that clears the hits', async () => {
        const { transport, backend } = await fakeBackend();
        const s = new MessageSearch(backend);
        s.search(ACC, 'x');
        transport.answer('message', 'search', { messages: [hit(1, 'a@x', 'x')], complete: false, last: 0 });
        await flush();
        expect(s.state.complete).toBe(true);
        s.search(ACC, 'y');
        // libtacky rejects a search the archive refuses; an error-shaped page is gone.
        transport.fail('message', 'search', 'This server keeps no message archive');
        await flush();
        expect(s.state).toMatchObject({ failed: true, hits: [], searching: false });
    });

    it('stops spinning when the request itself fails', async () => {
        const { transport, backend } = await fakeBackend();
        const s = new MessageSearch(backend);
        s.search(ACC, 'x');
        transport.fail('message', 'search', 'no such account');
        await flush();
        expect(s.state).toMatchObject({ failed: true, searching: false });
    });

    it('drops the answer to a search it has moved on from', async () => {
        const { transport, backend } = await fakeBackend();
        const s = new MessageSearch(backend);
        s.search(ACC, 'first');
        const [, first] = transport.calls('message', 'search')[0]!;
        s.search(ACC, 'second');
        transport.deliver(['result', first!, { messages: [hit(1, 'a@x', 'first')], complete: true, last: 1 }]);
        await flush();
        expect(s.state.hits).toEqual([]);
        expect(s.state.searching).toBe(true);
    });

    it('clears on an empty query rather than searching for nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const s = new MessageSearch(backend);
        s.search(ACC, 'x');
        transport.answer('message', 'search', { messages: [hit(1, 'a@x', 'x')], complete: true, last: 1 });
        await flush();
        transport.sent = [];
        s.search(ACC, '');
        expect(transport.sent).toEqual([['message', 'cancel', { acc: ACC, tag: s.tag }]]);
        expect(s.state).toMatchObject({ hits: [], searched: false });
    });
});

describe('searchSnippet', () => {
    const draw = (runs: ReturnType<typeof searchSnippet>) => runs.map((r) => (r.bold ? `<${r.text}>` : r.text)).join('');

    it('marks the matched ranges, merging ones that touch', () => {
        expect(draw(searchSnippet('the duck pond', [{ offset: 4, length: 4 }]))).toBe('the <duck> pond');
        expect(draw(searchSnippet('abcdef', [{ offset: 1, length: 2 }, { offset: 3, length: 1 }]))).toBe('a<bcd>ef');
    });

    it('folds whitespace into one space, never marking the gap at a match\'s edge', () => {
        expect(draw(searchSnippet('  one\n\n two  ', [{ offset: 2, length: 3 }]))).toBe('<one> two');
        expect(draw(searchSnippet('one two', [{ offset: 0, length: 7 }]))).toBe('<one two>');
    });

    it('counts offsets in code points, as the backend does', () => {
        expect(draw(searchSnippet('\u{1f986} duck', [{ offset: 2, length: 4 }]))).toBe('\u{1f986} <duck>');
    });

    it('clamps ranges that run past the end', () => {
        expect(draw(searchSnippet('abc', [{ offset: 1, length: 99 }]))).toBe('a<bc>');
    });
});

describe('<aim-message-hits>', () => {
    afterEach(() => vi.useRealTimers());

    async function mounted() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-message-hits') as AimMessageHits;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el };
    }

    it('searches once typing settles, and draws hits with bold matches', async () => {
        const { transport, el } = await mounted();
        vi.useFakeTimers();
        el.query = 'd';
        await el.updateComplete;
        el.query = 'duc';
        await el.updateComplete;
        vi.advanceTimersByTime(200);
        expect(transport.calls('message', 'search').map(([a]) => a.query)).toEqual(['duc']);
        vi.useRealTimers();
        transport.answer('message', 'search', {
            messages: [
                hit(2, 'pavel@another.im', 'duck'),
                hit(1, 'room@muc?join', 'ducks', { from_jid: 'room@muc/mira' }),
                hit(0, 'mira@x', 'duct', { is_outgoing: true }),
            ],
            complete: false,
            last: 0,
            last_chat_jid: '',
        });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.section')!.textContent).toBe('Messages');
        // The chat list's row: the chat's picture and name, the time in the
        // corner, and the message as the preview line with the match marked
        // and the author before it as the list previews a room's or our own.
        const rows = [...root.querySelectorAll('button.row.hit')];
        expect(rows).toHaveLength(3);
        for (const row of rows) {
            expect(row.querySelector('aim-avatar')).toBeTruthy();
            expect(row.querySelector('.when')).toBeTruthy();
        }
        expect(rows.map((r) => r.querySelector('.name')!.textContent)).toEqual(['pavel', 'room', 'mira']);
        expect(rows.map((r) => r.querySelector('.preview')!.textContent)).toEqual(['duck', 'mira: ducks', 'Me: duct']);
        expect(rows[0]!.querySelector('aim-avatar')!.getAttribute('room')).toBeNull();
        expect(rows[1]!.querySelector('aim-avatar')!.hasAttribute('room')).toBe(true);
        expect(root.querySelector('.preview b')!.textContent).toBe('duc');
        expect(rows[0]!.querySelector('.when')!.textContent).not.toBe('');
        // The cursor was 0, so there is nothing to load.
        expect(root.querySelector('.load-more')).toBeNull();
        el.remove();
    });

    it('offers Load more while pages remain, and opens the hit\'s chat', async () => {
        const { transport, store, el } = await mounted();
        el.query = 'duck';
        await el.updateComplete;
        // Asked once the typing pauses.
        await vi.waitFor(() => expect(transport.calls('message', 'search')).toHaveLength(1), WAIT);
        transport.answer('message', 'search', {
            messages: [hit(5, 'pavel@another.im', 'duck')],
            complete: false,
            last: 5,
            last_chat_jid: 'pavel@another.im',
        });
        await flush();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.load-more')!.click();
        expect(transport.calls('message', 'search').at(-1)![0].before).toBe(5);

        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const mark = vi.spyOn(store.history, 'highlightMatches').mockImplementation(() => {});
        const jump = vi.spyOn(store.history, 'gotoTimestamp').mockImplementation(() => {});
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.hit')!.click();
        expect(open).toHaveBeenCalledWith('pavel@another.im', ACC);
        await flush();
        // Then onto the message itself, its match marked, once the chat is open.
        expect(jump).toHaveBeenCalledWith(5, 'local');
        expect(mark).toHaveBeenCalledWith('@5', expect.any(Array));
        el.remove();
    });

    it('says when nothing matched at all, and ends the search when the box empties', async () => {
        const { transport, el } = await mounted();
        el.query = 'zzz';
        await el.updateComplete;
        // Asked once the typing pauses.
        await vi.waitFor(() => expect(transport.calls('message', 'search')).toHaveLength(1), WAIT);
        transport.answer('message', 'search', { messages: [], complete: true, last: 0 });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.status')!.textContent).toBe('Nothing matches “zzz”.');
        el.chatMatches = 2;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.status')!.textContent).toBe('No messages match.');
        el.query = '';
        await el.updateComplete;
        expect(el.shadowRoot!.textContent!.trim()).toBe('');
        el.remove();
    });
});
