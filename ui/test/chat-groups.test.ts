// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry, RosterItem } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { accountGroups, groupable, groupsEntry } from '../src/views/chat-groups.js';
import '../src/views/contacts.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

const ALICE = chat({ jid: 'alice@x', source: 'roster', groups: ['Work'] });
const ROOM = chat({ jid: 'club@muc.x?join', groupchat: true, kind: 'muc', source: 'bookmarks', groups: ['Books'] });
const STRANGER = chat({ jid: 'bob@x', source: 'free' });
const PM = chat({ jid: 'club@muc.x/zoe', source: 'free', pm: true } as Partial<ChatEntry> & { jid: string });
const ROSTER: RosterItem[] = [
    { jid: 'alice@x', name: 'Alice', subscription: 'both', approved: true, groups: ['Work'] },
    { jid: 'carol@x', name: 'Carol', subscription: 'both', approved: true, groups: ['Family'] },
] as RosterItem[];

async function seeded() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', [ALICE, ROOM, STRANGER, PM] as never);
    transport.answer('roster', 'get', ROSTER as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, store };
}

/** The menu Groups opened: its title and items' labels with their ticks. */
function opened(store: Store) {
    const m = store.ui.state.menu!;
    return { title: m.title, items: m.items.map((i) => (i.toggle ? `${i.checked ? '[x]' : '[ ]'} ${i.label}` : i.label)) };
}

describe('Groups on the chat row menu (a group is a folder: people and rooms)', () => {
    it('is offered for a roster contact and a bookmarked room, not a stranger, a room PM or ourselves', async () => {
        const { store } = await seeded();
        const labels = (c: ChatEntry) => menuItems('chat-row', { acc: ACC, chat: c }, store).map((i) => i.label);
        expect(labels(ALICE)).toContain('Add to group');
        expect(labels(ROOM)).toContain('Add to group');
        expect(labels(STRANGER)).not.toContain('Add to group');
        expect(groupable(ACC, PM)).toBe(false);
        expect(groupable(ACC, chat({ jid: ACC, source: 'roster', self: true } as Partial<ChatEntry> & { jid: string }))).toBe(false);
    });

    it("lists every group of the account, its contacts' and its rooms', ticked where the chat is", async () => {
        const { store } = await seeded();
        expect(accountGroups(store, ACC)).toEqual(['Books', 'Family', 'Work']);
        (groupsEntry(ACC, ROOM, store) as { run: () => void }).run();
        expect(opened(store)).toEqual({ title: 'Add to group', items: ['[x] Books', '[ ] Family', '[ ] Work', 'New group…'] });
    });

    it('New group… asks for a name that cannot be empty (issue #252 K115)', async () => {
        const { store } = await seeded();
        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue(null);
        (groupsEntry(ACC, ALICE, store) as { run: () => void }).run();
        store.ui.state.menu!.items.find((i) => i.label === 'New group…')!.run();
        expect(prompt.mock.calls[0]![0]).toMatchObject({ title: 'New group', required: true });
    });

    it("a room's tick sets its bookmark's groups; a contact's its roster item's, the whole list each time", async () => {
        const { transport, store } = await seeded();
        (groupsEntry(ACC, ROOM, store) as { run: () => void }).run();
        store.ui.state.menu!.items.find((i) => i.label === 'Work')!.run();
        expect(transport.calls('bookmarks', 'set_groups')).toEqual([[{ acc: ACC, jid: 'club@muc.x', groups: ['Books', 'Work'] }, expect.any(Number)]]);
        // The menu stays up, drawn again as it now is.
        expect(opened(store).items).toContain('[x] Work');
        (groupsEntry(ACC, ALICE, store) as { run: () => void }).run();
        store.ui.state.menu!.items.find((i) => i.label === 'Work')!.run();
        expect(transport.calls('roster', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'alice@x', groups: [] }]);
    });
});
