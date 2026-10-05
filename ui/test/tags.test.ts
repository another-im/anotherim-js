import { describe, expect, it } from 'vitest';
import type { Tag } from '../src/protocol/generated/api.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { filterSummary, globToRegExp, tagLabel, tagMatches, tags } from '../src/state/tags.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

const BUILTIN: Tag[] = [
    { id: 'all', name: 'All chats', filter: {}, builtin: true },
    { id: 'unread', name: 'Unread', filter: { unread: true }, builtin: true },
    { id: 'groupchats', name: 'Group chats', filter: { kind: 'muc' }, builtin: true },
];
const WORK: Tag = { id: 't0badcafe', name: 'Work', filter: { kind: 'chat' }, builtin: false };

function row(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: 'reed@example.net',
        acc: ACC,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

/** A store taken through its storage gate, so the store-open hooks have run. */
async function opened(make: (store: Store) => void = () => undefined) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    make(store);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, t] of transport.calls('setting', 'get')) transport.deliver(['result', t!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', []);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    return { transport, store };
}

describe('Tags', () => {
    it('reads the list and the active tag once the store opens', async () => {
        const { transport, store } = await opened((s) => void tags(s));
        const ctl = tags(store);
        expect(ctl.list).toEqual([]);
        expect(ctl.active).toBe('all');
        expect(ctl.activeTag).toMatchObject({ id: 'all', builtin: true });
        expect(transport.calls('tags', 'list')[0]![0]).toEqual({});
        expect(transport.calls('tags', 'active')[0]![0]).toEqual({});
        let told = 0;
        ctl.subscribe(() => told++);
        transport.answer('tags', 'list', [...BUILTIN, { ...WORK, builtin: 0 as never }] as never);
        transport.answer('tags', 'active', 't0badcafe');
        await flush();
        expect(ctl.list.map((x) => x.id)).toEqual(['all', 'unread', 'groupchats', 't0badcafe']);
        expect(ctl.list[3]!.builtin).toBe(false);
        expect(ctl.active).toBe('t0badcafe');
        expect(ctl.activeTag).toEqual(WORK);
        expect(told).toBe(1);
    });

    it('reads with the store as it opens, once, whether or not anyone asked for it yet', async () => {
        const { transport, store } = await opened();
        // The open hook made the controller and asked; a later `tags(store)`
        // is the same controller and asks nothing more.
        expect(transport.calls('tags', 'list')).toHaveLength(1);
        expect(transport.calls('tags', 'active')).toHaveLength(1);
        tags(store);
        expect(transport.calls('tags', 'list')).toHaveLength(1);
    });

    it('takes the list and the active id from tags <Changed>', async () => {
        const { transport, store } = await opened();
        const ctl = tags(store);
        let told = 0;
        ctl.subscribe(() => told++);
        transport.event('tags', 'Changed', { tags: [...BUILTIN, WORK] as never, active: 'unread' });
        expect(ctl.list).toEqual([...BUILTIN, WORK]);
        expect(ctl.active).toBe('unread');
        expect(ctl.activeTag.id).toBe('unread');
        transport.event('tags', 'Changed', { tags: BUILTIN as never, active: 'all' });
        expect(ctl.list).toEqual(BUILTIN);
        expect(ctl.active).toBe('all');
        expect(told).toBe(2);
    });

    it('falls back to all for an active id the list does not hold', async () => {
        const { transport, store } = await opened();
        const ctl = tags(store);
        transport.event('tags', 'Changed', { tags: BUILTIN as never, active: 'tgone' });
        expect(ctl.activeTag).toEqual(BUILTIN[0]);
    });

    it('moves the active tag at once on select, and sends tags select', async () => {
        const { transport, store } = await opened();
        const ctl = tags(store);
        transport.sent = [];
        let told = 0;
        ctl.subscribe(() => told++);
        ctl.select('groupchats');
        expect(ctl.active).toBe('groupchats');
        expect(told).toBe(1);
        expect(transport.sent).toEqual([['tags', 'select', { id: 'groupchats' }, expect.any(Number)]]);
        // Picking the tag in front again asks nothing.
        ctl.select('groupchats');
        expect(transport.calls('tags', 'select')).toHaveLength(1);
    });

    it('puts back what the backend holds when a select is refused', async () => {
        const { transport, store } = await opened();
        const ctl = tags(store);
        transport.answer('tags', 'active', 'all');
        await flush();
        ctl.select('tgone');
        transport.fail('tags', 'select', 'no such tag: tgone');
        await flush();
        transport.answer('tags', 'active', 'unread');
        await flush();
        expect(ctl.active).toBe('unread');
    });

    it('saves a new tag with tags set and resolves with the tag kept', async () => {
        const { transport, store } = await opened();
        const ctl = tags(store);
        transport.event('tags', 'Changed', { tags: BUILTIN as never, active: 'all' });
        const saved = ctl.save({ name: 'Work', filter: { kind: 'chat' } });
        expect(transport.calls('tags', 'set').at(-1)![0]).toEqual({ name: 'Work', filter: { kind: 'chat' } });
        transport.answer('tags', 'set', WORK as never);
        expect(await saved).toEqual(WORK);
        expect(ctl.list.at(-1)).toEqual(WORK);
        // A change carries the id and replaces the tag in place.
        const renamed = ctl.save({ id: WORK.id, name: 'Office', filter: { kind: 'chat', unread: true } });
        expect(transport.calls('tags', 'set').at(-1)![0]).toEqual({ id: WORK.id, name: 'Office', filter: { kind: 'chat', unread: true } });
        transport.answer('tags', 'set', { ...WORK, name: 'Office', filter: { kind: 'chat', unread: 1 } } as never);
        expect(await renamed).toEqual({ ...WORK, name: 'Office', filter: { kind: 'chat', unread: true } });
        expect(ctl.list).toHaveLength(4);
    });

    it('rejects with the refusal a save meets', async () => {
        const { transport, store } = await opened();
        const saved = tags(store).save({ id: 'all', name: 'Everything', filter: {} });
        transport.fail('tags', 'set', 'a built-in tag cannot be changed: all');
        await expect(saved).rejects.toThrow('a built-in tag cannot be changed: all');
    });

    it('removes a tag with tags remove, falling back to all when it was in front', async () => {
        const { transport, store } = await opened();
        const ctl = tags(store);
        transport.event('tags', 'Changed', { tags: [...BUILTIN, WORK] as never, active: WORK.id });
        const gone = ctl.remove(WORK.id);
        expect(transport.calls('tags', 'remove').at(-1)![0]).toEqual({ id: WORK.id });
        transport.answer('tags', 'remove', '');
        await gone;
        expect(ctl.list).toEqual(BUILTIN);
        expect(ctl.active).toBe('all');
    });
});

describe('tagMatches', () => {
    it('matches everything with an empty filter', () => {
        expect(tagMatches({}, row({}))).toBe(true);
        expect(tagMatches({}, row({ jid: 'pond@conference.x?join', kind: 'muc', groupchat: true }))).toBe(true);
    });

    it('unread: the row has unread messages, or none', () => {
        expect(tagMatches({ unread: true }, row({ unread: 3 }))).toBe(true);
        expect(tagMatches({ unread: true }, row({ unread: 0 }))).toBe(false);
        expect(tagMatches({ unread: false }, row({ unread: 0 }))).toBe(true);
        expect(tagMatches({ unread: false }, row({ unread: 2 }))).toBe(false);
    });

    it('kind: chat or muc, and the row without one reads from groupchat', () => {
        const room = row({ jid: 'pond@conference.x?join', kind: 'muc', groupchat: true });
        expect(tagMatches({ kind: 'muc' }, room)).toBe(true);
        expect(tagMatches({ kind: 'chat' }, room)).toBe(false);
        expect(tagMatches({ kind: 'chat' }, row({}))).toBe(true);
        expect(tagMatches({ kind: 'muc' }, row({ kind: undefined, groupchat: true }))).toBe(true);
        expect(tagMatches({ kind: '' }, room)).toBe(true);
    });

    it('jid: a glob over the bare chat address, any case, a room without its ?join', () => {
        expect(tagMatches({ jid: '*@example.net' }, row({}))).toBe(true);
        expect(tagMatches({ jid: '*@EXAMPLE.net' }, row({ jid: 'Reed@Example.NET' }))).toBe(true);
        expect(tagMatches({ jid: '*@example.com' }, row({}))).toBe(false);
        expect(tagMatches({ jid: 'pond@conference.*' }, row({ jid: 'pond@conference.x?join' }))).toBe(true);
        expect(tagMatches({ jid: '*?join' }, row({ jid: 'pond@conference.x?join' }))).toBe(false);
        expect(tagMatches({ jid: 'r??d@*' }, row({}))).toBe(true);
        expect(tagMatches({ jid: 'r?d@*' }, row({}))).toBe(false);
        // The dot is a dot, not any character.
        expect(tagMatches({ jid: 'reed@example.net' }, row({ jid: 'reed@exampleXnet' }))).toBe(false);
        expect(tagMatches({ jid: '' }, row({}))).toBe(true);
    });

    it('groups: any one of the row roster groups', () => {
        const r = row({ groups: ['Friends', 'Work'] });
        expect(tagMatches({ groups: ['Work', 'Family'] }, r)).toBe(true);
        expect(tagMatches({ groups: ['Family'] }, r)).toBe(false);
        expect(tagMatches({ groups: ['work'] }, r)).toBe(false);
        expect(tagMatches({ groups: [] }, r)).toBe(true);
        expect(tagMatches({ groups: ['Work'] }, row({ groups: undefined as never }))).toBe(false);
    });

    it('accounts: the row account, bare and lowercased; an empty list is any', () => {
        expect(tagMatches({ accounts: [ACC] }, row({}))).toBe(true);
        expect(tagMatches({ accounts: [ACC] }, row({ acc: 'Ann@Another.IM' }))).toBe(true);
        expect(tagMatches({ accounts: ['bob@x'] }, row({}))).toBe(false);
        expect(tagMatches({ accounts: [] }, row({}))).toBe(true);
        // A row nobody stamped takes the account it is given.
        expect(tagMatches({ accounts: [ACC] }, row({ acc: undefined }), ACC)).toBe(true);
    });

    it('muted: the row state with its expiry applied', () => {
        const now = Date.now();
        const muted = row({ muted: 1, muted_until: 'never' });
        const lapsed = row({ muted: 1, muted_until: new Date(now - 60_000).toISOString() });
        const later = row({ muted: true, muted_until: new Date(now + 3_600_000).toISOString() });
        expect(tagMatches({ muted: true }, muted)).toBe(true);
        expect(tagMatches({ muted: true }, later)).toBe(true);
        expect(tagMatches({ muted: true }, lapsed)).toBe(false);
        expect(tagMatches({ muted: false }, lapsed)).toBe(true);
        expect(tagMatches({ muted: false }, row({}))).toBe(true);
        expect(tagMatches({ muted: true }, row({}))).toBe(false);
    });

    it('needs every key to hold, and ignores one it does not know', () => {
        const r = row({ unread: 1, groups: ['Work'] });
        expect(tagMatches({ kind: 'chat', unread: true, groups: ['Work'] }, r)).toBe(true);
        expect(tagMatches({ kind: 'chat', unread: false, groups: ['Work'] }, r)).toBe(false);
        expect(tagMatches({ colour: 'red' } as never, r)).toBe(true);
    });
});

describe('globToRegExp', () => {
    it('knows * and ? and nothing else', () => {
        expect(globToRegExp('a*b').test('aXYZb')).toBe(true);
        expect(globToRegExp('a?b').test('aXb')).toBe(true);
        expect(globToRegExp('a?b').test('ab')).toBe(false);
        expect(globToRegExp('[ab]').test('a')).toBe(false);
        expect(globToRegExp('[ab]').test('[ab]')).toBe(true);
        expect(globToRegExp('a+b(c)').test('a+b(c)')).toBe(true);
        expect(globToRegExp('A*').test('abc')).toBe(true);
    });
});

describe('tagLabel and filterSummary', () => {
    it('words a built-in by its id and a custom tag by its name', () => {
        expect(BUILTIN.map(tagLabel)).toEqual(['All chats', 'Unread', 'Group chats']);
        expect(tagLabel(WORK)).toBe('Work');
        // A custom tag that happens to share a built-in id word is still its own name.
        expect(tagLabel({ ...WORK, id: 'all', name: 'Mine' })).toBe('Mine');
    });

    it('says a filter in one line', () => {
        expect(filterSummary({}, [ACC])).toBe('Every chat');
        expect(filterSummary({ kind: 'muc', unread: true, jid: '*@example.com' }, [ACC])).toBe('Group chats · unread · *@example.com');
        expect(filterSummary({ kind: 'chat', muted: false, groups: ['Work', 'Home'] }, [ACC])).toBe('Private chats · not muted · in Work, Home');
        expect(filterSummary({ accounts: [ACC] }, [ACC])).toBe('Every chat');
        expect(filterSummary({ accounts: [ACC] }, [ACC, 'bob@x'])).toBe(ACC);
    });
});

describe('the mock backend', () => {
    it('keeps the built-ins and a sample, makes, changes and removes tags, refuses as tacky does, and announces each change', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const api = new TackyApi(backend);
        const heard: Array<{ tags: Tag[]; active: string }> = [];
        backend.on('tags', 'Changed', (args) => void heard.push(args as never));
        expect((await api.tagsList()).map((x) => x.id)).toEqual(['all', 'unread', 'groupchats', 't0badcafe']);
        await expect(api.tagsActive()).resolves.toBe('all');
        await expect(api.tagsSet({ id: 'all', name: 'Everything', filter: {} })).rejects.toThrow('a built-in tag cannot be changed: all');
        await expect(api.tagsSet({ name: '  ', filter: {} })).rejects.toThrow('tags set needs -name');
        const made = await api.tagsSet({ name: 'Rooms', filter: { kind: 'muc' } });
        expect(made).toMatchObject({ name: 'Rooms', filter: { kind: 'muc' }, builtin: false });
        expect(made.id).toMatch(/^t[0-9a-f]{8}$/);
        await api.tagsSelect(made.id);
        await expect(api.tagsActive()).resolves.toBe(made.id);
        const rooms = await api.tagsMatch(made.id);
        expect(rooms.length).toBeGreaterThan(0);
        expect(rooms.every((m) => m.jid.includes('conference') || m.jid.endsWith('?join'))).toBe(true);
        await api.tagsRemove(made.id);
        await expect(api.tagsActive()).resolves.toBe('all');
        await expect(api.tagsRemove('unread')).rejects.toThrow('a built-in tag cannot be changed: unread');
        await new Promise((r) => setTimeout(r, 0));
        expect(heard.map((h) => h.active)).toEqual(['all', made.id, 'all']);
        expect(heard[0]!.tags.at(-1)!.id).toBe(made.id);
        await backend.stop();
    });
});
