// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Tag } from '../src/protocol/generated/api.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { tagUnread } from '../src/views/tag-rail.js';
import { fakeBackend } from './fake-transport.js';

const ACC = 'ann@another.im';

const LIST: Tag[] = [
    { id: 'all', name: 'All chats', filter: {}, builtin: true },
    { id: 'unread', name: 'Unread', filter: { unread: true }, builtin: true },
    { id: 'groupchats', name: 'Group chats', filter: { kind: 'muc' }, builtin: true },
    { id: 't0badcafe', name: 'Work and everything around it', filter: { kind: 'chat' }, builtin: false },
];

function row(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: 'reed@example.net',
        acc: ACC,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

const CHATS: ChatEntry[] = [
    row({ jid: 'reed@example.net', unread: 2 }),
    row({ jid: 'mira@example.org', unread: 1, muted: 1, muted_until: 'never' }),
    row({ jid: 'quiet@example.org' }),
    row({ jid: 'pond@conference.x?join', kind: 'muc', groupchat: true, unread: 5, muted: 1, muted_until: 'never' }),
    // Closed: not in the list of conversations, so not counted.
    row({ jid: 'gone@example.org', unread: 9, closed: true }),
];

async function mounted(chats = CHATS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    tags(store);
    transport.event('tags', 'Changed', { tags: LIST as never, active: 'all' });
    const el = document.createElement('aim-tag-rail');
    el.store = store;
    el.chats = chats;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const tab = (id: string) => root.querySelector<HTMLButtonElement>(`.tab[data-tag="${id}"]`)!;
    return { transport, store, el, root, tab };
}

describe('<aim-tag-rail>', () => {
    it('draws a tab per tag, the built-ins in their translated words and a custom tag by its name', async () => {
        const { el, root, tab } = await mounted();
        const labels = [...root.querySelectorAll('.tab .label')].map((x) => x.textContent);
        expect(labels).toEqual(['All chats', 'Unread', 'Group chats', 'Work and everything around it']);
        expect(tab('t0badcafe').title).toBe('Work and everything around it');
        expect(tab('all').querySelector('svg')!.getAttribute('data-icon')).toBe('chatBubble');
        expect(tab('unread').querySelector('svg')!.getAttribute('data-icon')).toBe('markChatUnread');
        expect(tab('groupchats').querySelector('svg')!.getAttribute('data-icon')).toBe('group');
        expect(tab('t0badcafe').querySelector('svg')!.getAttribute('data-icon')).toBe('tag');
        el.remove();
    });

    it('marks the active tag, and follows tags <Changed>', async () => {
        const { transport, el, tab } = await mounted();
        expect(tab('all').getAttribute('aria-current')).toBe('true');
        expect(tab('unread').getAttribute('aria-current')).toBe('false');
        transport.event('tags', 'Changed', { tags: LIST as never, active: 'groupchats' });
        await el.updateComplete;
        expect(tab('all').getAttribute('aria-current')).toBe('false');
        expect(tab('groupchats').getAttribute('aria-current')).toBe('true');
        el.remove();
    });

    it('puts a tag in front on a click, with tags select', async () => {
        const { transport, el, tab } = await mounted();
        tab('t0badcafe').click();
        await el.updateComplete;
        expect(transport.calls('tags', 'select').at(-1)![0]).toEqual({ id: 't0badcafe' });
        expect(tab('t0badcafe').getAttribute('aria-current')).toBe('true');
        el.remove();
    });

    it('counts the listed chats with unread messages each tag shows, quiet when all of them are muted', async () => {
        const { el, tab } = await mounted();
        const badge = (id: string) => tab(id).querySelector('.badge');
        expect(badge('all')!.textContent).toBe('3');
        expect(badge('all')!.classList.contains('badge--muted')).toBe(false);
        expect(badge('unread')!.textContent).toBe('3');
        expect(badge('groupchats')!.textContent).toBe('1');
        expect(badge('groupchats')!.classList.contains('badge--muted')).toBe(true);
        expect(badge('t0badcafe')!.textContent).toBe('2');
        expect(badge('t0badcafe')!.classList.contains('badge--muted')).toBe(false);
        el.chats = [row({ unread: 0 })];
        await el.updateComplete;
        expect(badge('all')).toBeNull();
        el.remove();
    });

    it('opens the tags sheet from its tool', async () => {
        const { store, el, root } = await mounted();
        const edit = root.querySelector<HTMLButtonElement>('.edit-tags')!;
        expect(edit.title).toBe('Edit tags');
        edit.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'tags' });
        el.remove();
    });
});

describe('tagUnread', () => {
    it('counts rows, not messages', () => {
        expect(tagUnread(LIST[0]!, CHATS)).toEqual({ count: 3, muted: false });
        expect(tagUnread(LIST[2]!, CHATS)).toEqual({ count: 1, muted: true });
        expect(tagUnread(LIST[0]!, [])).toEqual({ count: 0, muted: false });
    });
});
