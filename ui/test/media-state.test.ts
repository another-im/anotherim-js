import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Attachment, Message } from '../src/protocol/model.js';
import { attachmentMediaKind, extractLinks } from '../src/protocol/model.js';
import { matchesMediaKind, messageMediaKinds } from '../src/protocol/mock/media.js';
import { HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import { findMockHandler, type MockContext } from '../src/protocol/mock/handlers.js';
import '../src/protocol/mock/features.js';
import { MEDIA_TABS, MediaCountsCache, MediaList, PAGE, asTab, groupByMonth, itemsOf, tabKind } from '../src/state/media.js';
import { Store } from '../src/state/store.js';
import { monthKey } from '../src/views/format.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';
const US = 1000;
/** 2026-09-18 09:00 UTC, in microseconds. */
const SEP = Date.UTC(2026, 8, 18, 9, 0, 0) * US;
const AUG = Date.UTC(2026, 7, 3, 12, 0, 0) * US;

function msg(ts: number, over: Partial<Message> = {}): Message {
    return { timestamp: ts, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, ...over };
}

function shared(ts: number, atts: Array<Partial<Attachment> & Pick<Attachment, 'url'>>, caption = ''): Message {
    return msg(ts, { content: { type: 'media', caption, attachments: atts.map((a) => attachment(a)) } });
}

describe('the media kinds (MEDIA.md §3)', () => {
    it('files an attachment by media type, then note kind, else file', () => {
        expect(attachmentMediaKind(attachment({ url: 'u', type: 'image' }))).toBe('image');
        expect(attachmentMediaKind(attachment({ url: 'u', mime: 'image/jpeg; charset=x' }))).toBe('image');
        expect(attachmentMediaKind(attachment({ url: 'u', mime: 'video/mp4' }))).toBe('video');
        expect(attachmentMediaKind(attachment({ url: 'u', kind: 'video_note' }))).toBe('video');
        expect(attachmentMediaKind(attachment({ url: 'u', kind: 'voice' }))).toBe('audio');
        expect(attachmentMediaKind(attachment({ url: 'u', mime: 'audio/ogg' }))).toBe('audio');
        expect(attachmentMediaKind(attachment({ url: 'u', mime: 'application/pdf', name: 'a.pdf' }))).toBe('file');
    });

    it('finds the links of a body, once each, without the trailing punctuation', () => {
        expect(extractLinks('see https://a.b/c, and http://d.e/f?g=1). again https://a.b/c!')).toEqual([
            'https://a.b/c',
            'http://d.e/f?g=1',
        ]);
        expect(extractLinks('(https://en.wikipedia.org/wiki/Duck_(bird))')).toEqual(['https://en.wikipedia.org/wiki/Duck_(bird)']);
        expect(extractLinks('nothing here')).toEqual([]);
        expect(extractLinks('')).toEqual([]);
        const t0 = performance.now();
        expect(extractLinks(`https://a.b/${')'.repeat(60_000)}`)).toEqual(['https://a.b/']);
        expect(performance.now() - t0).toBeLessThan(1000);
    });

    it("leaves out the message's own attachment urls, in either form", () => {
        const plain = 'https://up.x/y.png';
        const enc = 'aesgcm://up.x/z.png#0011';
        expect(extractLinks(`${plain} and https://up.x/z.png and https://other/`, [{ url: plain }, { url: enc }])).toEqual([
            'https://other/',
        ]);
    });

    it('sets the kinds of a message, and none for a tombstone', () => {
        const m = shared(SEP, [{ url: 'https://h/a.png', mime: 'image/png' }, { url: 'https://h/b.pdf' }], 'https://x.y/ and text');
        expect([...messageMediaKinds(m)].sort()).toEqual(['file', 'image', 'link']);
        expect(messageMediaKinds({ ...m, retracted: true }).size).toBe(0);
        expect(messageMediaKinds(msg(SEP, { content: { type: 'text', body: 'hi' } })).size).toBe(0);
    });

    it('answers a query kind: any, image-or-video, or one word', () => {
        const kinds = messageMediaKinds(shared(SEP, [{ url: 'u', mime: 'video/mp4' }]));
        expect(matchesMediaKind(kinds, '')).toBe(true);
        expect(matchesMediaKind(kinds, 'media')).toBe(true);
        expect(matchesMediaKind(kinds, 'video')).toBe(true);
        expect(matchesMediaKind(kinds, 'image')).toBe(false);
        expect(matchesMediaKind(new Set(), '')).toBe(false);
    });
});

describe('itemsOf and groupByMonth', () => {
    const rows = [
        shared(SEP, [{ url: 'https://h/a.png', mime: 'image/png' }, { url: 'https://h/b.pdf', name: 'b.pdf' }], 'read https://x.y/1'),
        shared(SEP - 60 * US, [{ url: 'https://h/v.mp4', mime: 'video/mp4' }]),
        shared(AUG, [{ url: 'https://h/note.ogg', kind: 'voice', duration: 1200 }]),
    ];

    it('picks a tab out of the rows, one item per attachment or link, in order', () => {
        // Photos and Videos apart: each tab its own kind only.
        expect(itemsOf(rows, 'photo', CHAT).map((i) => [i.kind, i.attachment?.url])).toEqual([['image', 'https://h/a.png']]);
        expect(itemsOf(rows, 'video', CHAT).map((i) => [i.kind, i.attachment?.url])).toEqual([['video', 'https://h/v.mp4']]);
        expect(itemsOf(rows, 'file', CHAT).map((i) => i.attachment?.name)).toEqual(['b.pdf']);
        expect(itemsOf(rows, 'audio', CHAT).map((i) => i.kind)).toEqual(['audio']);
        expect(itemsOf(rows, 'link', CHAT).map((i) => i.link)).toEqual(['https://x.y/1']);
        // A row of the account-wide list says which chat it is from.
        expect(itemsOf([{ ...rows[0]!, chat_jid: 'x@y' }], 'photo', '').map((i) => i.chat)).toEqual(['x@y']);
        expect(itemsOf(rows, 'video', CHAT).map((i) => i.chat)).toEqual([CHAT]);
    });

    it('keys every item by stamp, chat and index', () => {
        const keys = [...itemsOf(rows, 'photo', CHAT), ...itemsOf(rows, 'video', CHAT)].map((i) => i.key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('sections by month, newest first, labelled in the active language', () => {
        const items = [...itemsOf(rows, 'photo', CHAT), ...itemsOf(rows, 'video', CHAT), ...itemsOf(rows, 'audio', CHAT)];
        const sections = groupByMonth(items);
        expect(sections.map((s) => [s.key, s.items.length])).toEqual([
            [monthKey(SEP), 2],
            [monthKey(AUG), 1],
        ]);
        expect(sections[0]!.label).toMatch(/2026/);
        expect(sections[0]!.label).not.toBe(sections[1]!.label);
    });
});

describe('the tabs', () => {
    it('are Photos and Videos apart, each asking for its stored kind; an old Media tab opens Photos', () => {
        expect(MEDIA_TABS).toEqual(['photo', 'video', 'file', 'audio', 'link']);
        expect(MEDIA_TABS.map(tabKind)).toEqual(['image', 'video', 'file', 'audio', 'link']);
        expect(asTab('media')).toBe('photo');
        expect(asTab('video')).toBe('video');
        expect(asTab('')).toBe('photo');
    });
});

describe('MediaList', () => {
    it('asks for the tab of the chat, a page at a time, and appends the next page from the last stamp', async () => {
        const { transport, backend } = await fakeBackend();
        const list = new MediaList(backend, ACC, CHAT);
        list.pick('photo');
        // Photos asks for the stored kind, image.
        expect(transport.calls('message', 'media').at(-1)![0]).toEqual({ acc: ACC, chat: CHAT, kind: 'image', limit: PAGE });
        expect(list.state.loading).toBe(true);
        const page = Array.from({ length: PAGE }, (_, i) => shared(SEP - i * US, [{ url: `https://h/${i}.png`, mime: 'image/png' }]));
        transport.answer('message', 'media', page as unknown as JsonValue);
        await flush();
        expect(list.state).toMatchObject({ loading: false, loaded: true, complete: false, failed: false });
        expect(list.state.items).toHaveLength(PAGE);
        list.loadMore();
        expect(transport.calls('message', 'media').at(-1)![0]).toMatchObject({ before: SEP - (PAGE - 1) * US });
        transport.answer('message', 'media', [shared(AUG, [{ url: 'https://h/old.png', mime: 'image/png' }])] as unknown as JsonValue);
        await flush();
        expect(list.state.items).toHaveLength(PAGE + 1);
        expect(list.state.complete).toBe(true);
        // Nothing more to ask for.
        const n = transport.calls('message', 'media').length;
        list.loadMore();
        expect(transport.calls('message', 'media')).toHaveLength(n);
    });

    it('reads an answer wrapped in an object too', async () => {
        const { transport, backend } = await fakeBackend();
        const list = new MediaList(backend, ACC, CHAT);
        list.pick('file');
        transport.answer('message', 'media', { messages: [shared(SEP, [{ url: 'https://h/b.pdf', name: 'b.pdf' }])] } as unknown as JsonValue);
        await flush();
        expect(list.state.items.map((i) => i.attachment?.name)).toEqual(['b.pdf']);
        expect(list.state.complete).toBe(true);
    });

    it('drops a late answer after a tab switch, and says when a page failed', async () => {
        const { transport, backend } = await fakeBackend();
        const list = new MediaList(backend, ACC, CHAT);
        list.pick('photo');
        const first = transport.calls('message', 'media').at(-1)![1]!;
        list.pick('link');
        transport.deliver(['result', first, [shared(SEP, [{ url: 'https://h/a.png', mime: 'image/png' }])] as unknown as JsonValue]);
        await flush();
        expect(list.state.tab).toBe('link');
        expect(list.state.items).toEqual([]);
        transport.fail('message', 'media', 'no such chat');
        await flush();
        expect(list.state).toMatchObject({ loaded: true, failed: true, loading: false });
        list.retry();
        expect(list.state.failed).toBe(false);
        expect(transport.calls('message', 'media').at(-1)![0]).toMatchObject({ kind: 'link' });
    });
});

describe('MediaCountsCache', () => {
    it('asks once per chat, keeps the answer, and asks again after refresh', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const cache = new MediaCountsCache(store);
        let changes = 0;
        cache.subscribe(() => changes++);
        expect(cache.get(ACC, CHAT)).toBeUndefined();
        expect(cache.get(ACC, CHAT)).toBeUndefined();
        expect(transport.calls('message', 'media_counts')).toHaveLength(1);
        expect(transport.calls('message', 'media_counts')[0]![0]).toEqual({ acc: ACC, chat: CHAT });
        transport.answer('message', 'media_counts', { media: 3, image: 2, video: 1, file: 4, link: 1 });
        await flush();
        expect(changes).toBe(1);
        expect(cache.get(ACC, CHAT)).toEqual({ media: 3, image: 2, video: 1, file: 4, link: 1 });
        cache.refresh(ACC, CHAT);
        expect(cache.get(ACC, CHAT)).toBeUndefined();
        expect(transport.calls('message', 'media_counts')).toHaveLength(2);
    });
});

describe('the mock backend answers the two queries over its history', () => {
    function ctx(history = HISTORY): MockContext {
        return {
            acc: ACC,
            jid: CHAT,
            chats: [],
            history,
            settings: new Map(),
            state: new Map(),
            emit: () => {},
            later: () => {},
            scripted: false,
        };
    }
    const media = findMockHandler('message.media')!;
    const counts = findMockHandler('message.media_counts')!;

    it('lists a chat\'s rows of a kind, newest first, with the chat named', () => {
        const rows = media({ acc: ACC, chat: CHAT, kind: 'audio', limit: 60 }, ctx()) as unknown as Array<Message & { chat_jid: string }>;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((r) => r.chat_jid === CHAT)).toBe(true);
        expect(rows.every((r) => messageMediaKinds(r).has('audio'))).toBe(true);
        for (let i = 1; i < rows.length; i++) expect(rows[i]!.timestamp).toBeLessThan(rows[i - 1]!.timestamp);
    });

    it('spans every chat with an empty chat, pages back from `before`, and honours the limit', () => {
        const all = media({ acc: ACC, chat: '', kind: '', limit: 1000 }, ctx()) as unknown as Array<Message & { chat_jid: string }>;
        expect(new Set(all.map((r) => r.chat_jid)).size).toBeGreaterThan(1);
        const one = media({ acc: ACC, chat: '', kind: '', limit: 1 }, ctx()) as unknown as Message[];
        expect(one).toHaveLength(1);
        expect(one[0]!.timestamp).toBe(all[0]!.timestamp);
        const rest = media({ acc: ACC, chat: '', kind: '', limit: 1000, before: all[0]!.timestamp }, ctx()) as unknown as Message[];
        expect(rest).toHaveLength(all.length - 1);
    });

    it('counts per kind, with media as image or video', () => {
        const history = {
            [CHAT]: [
                shared(SEP, [{ url: 'https://h/a.png', mime: 'image/png' }], 'and https://x.y/'),
                shared(SEP - 1, [{ url: 'https://h/v.mp4', mime: 'video/mp4' }]),
                shared(SEP - 2, [{ url: 'https://h/b.pdf' }]),
                msg(SEP - 3, { content: { type: 'text', body: 'https://x.y/2' } }),
            ],
        };
        expect(counts({ acc: ACC, chat: CHAT }, ctx(history))).toEqual({
            media: 2,
            image: 1,
            video: 1,
            audio: 0,
            file: 1,
            link: 2,
        });
        const links = media({ acc: ACC, chat: CHAT, kind: 'link', limit: 60 }, ctx(history)) as unknown as Message[];
        expect(links.map((m) => m.timestamp)).toEqual([SEP, SEP - 3]);
    });
});
