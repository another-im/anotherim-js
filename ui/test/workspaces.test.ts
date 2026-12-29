// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { TagFilter } from '../src/state/tag-filter.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { roomOf, type ChatEntry } from '../src/protocol/model.js';
import { chatlistView, SEARCH_BAR_KEY, SHOW_GROUPS, SHOW_SEARCH, underTab } from '../src/state/chatlist-view.js';
import { viewMenuItems } from '../src/views/account-menu.js';
import { Store } from '../src/state/store.js';
import { chatType, tagMatches } from '../src/state/tag-filter.js';
import { tags } from '../src/state/tags.js';
import { DEFAULT_WORKSPACE } from '../src/protocol/mock/sync.js';
import { setLanguage } from '../src/i18n/index.js';
import { asWorkspace, ROOM_TAGS, TABS, untouchedAccountTile, workspaces } from '../src/state/workspaces.js';
import { mockPageWindows, usePageWindows } from '../src/state/windows.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { onDragRegion } from '../src/views/window-drag.js';
import type { AimWorkspaceEditorSheet } from '../src/views/workspace-editor-sheet.js';
import type { AimWorkspaceRail } from '../src/views/workspace-rail.js';
import '../src/views/features.js';
import '../src/views/workspace-rail.js';
import { waitUntil } from './timing.js';
import { noticeChats } from '../src/state/notice-context.js';
import { noticeKey } from '../src/push/notice.js';
import { Notifications, type Notifier } from '../src/state/notifications.js';

/*
 * Workspaces replace tags (the user, 2026-11-23; WSP-DESIGN.md): one per
 * MUX room made by themselves and never again once removed, the user's
 * own with rules on accounts, kinds of chat and domains, the old room tags
 * moved over, a per-workspace notification setting, one Default workspace
 * that always remains (the user, 2026-11-26), Ctrl+1…9. No workspace per account since the drawer (the
 * same day): the accounts are the drawer's (drawer.test.ts).
 */

const ACC = 'ann@another.im';
const BOB = 'bob@work.example';

afterEach(() => {
    document.body.replaceChildren();
    usePageWindows(null);
    localStorage.clear();
    vi.restoreAllMocks();
});

/** The mock with its tags of before (`mock workspaces`: Duck pond, Work) unless `names` says otherwise. */
async function world(settings: Record<string, string> = {}, names: string[] = ['Duck pond', 'Work'], before?: (backend: Backend) => Promise<unknown>) {
    const transport = new MockTransport({ autoScript: false, settings });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await backend.request('mock', 'workspaces', { names });
    await before?.(backend);
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return { transport, backend, store };
}

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], kind: 'chat', ...over } as ChatEntry;
}

describe('the rule, key for key with libtacky tags.tcl Matches', () => {
    it('kinds of chat as ChatType names them', () => {
        expect(
            [
                row({ jid: 'a@x', kind: 'secret' }),
                row({ jid: 'a+e2e-1@x', kind: 'mtproto' }),
                row({ jid: 'r.dev@m2', kind: 'muc', groupchat: true, mux_room: 'r@m2' }),
                row({ jid: 'c@x', kind: 'muc', groupchat: true, channel: true }),
                row({ jid: 'g@x', kind: 'muc', groupchat: true }),
                row({ jid: 'b@x', bot: true }),
                row({ jid: 'p@x' }),
            ].map(chatType),
        ).toEqual(['secret', 'secret', 'rooms', 'channels', 'groups', 'bots', 'people']);
    });

    it('an account left out or not taken first, then a chat left out by hand, then one added by hand, then kinds and domains (tags-ws-match-precedence)', () => {
        const f = {
            accounts: [ACC],
            exclude: ['left@corp.example'],
            chats: ['bot@gw.example'],
            types: ['people'],
            skip_types: ['bots'],
            domains: ['corp.example'],
            skip_domains: ['spam.corp.example'],
        } as TagFilter;
        const rows = [
            row({ jid: 'alice@corp.example' }),
            row({ jid: 'left@corp.example' }),
            row({ jid: 'bot@gw.example', bot: true }),
            row({ jid: 'bot2@corp.example', bot: true }),
            row({ jid: 'eve@other.example' }),
            row({ jid: 'room@corp.example?join', kind: 'muc', groupchat: true }),
            row({ jid: 'x@spam.corp.example' }),
        ];
        expect(rows.map((r) => (tagMatches(f, r, ACC) ? 1 : 0))).toEqual([1, 0, 1, 0, 0, 0, 0]);
        expect(tagMatches(f, row({ jid: 'alice@corp.example' }), BOB)).toBe(false);
        const skip = { skip_accounts: [ACC], chats: ['bot@gw.example'] } as TagFilter;
        expect(tagMatches(skip, row({ jid: 'bot@gw.example' }), ACC)).toBe(false);
        expect(tagMatches(skip, row({ jid: 'bot@gw.example' }), BOB)).toBe(true);
    });

    it('a domain takes its subdomains with *.; several kinds are any of them; kinds are a selector beside chats added by hand (tags-ws-match-domains-and-types)', () => {
        const sub = { domains: ['*.corp.example'] } as TagFilter;
        expect(['corp.example', 'a@corp.example', 'a@eu.corp.example', 'a@notcorp.example'].map((j) => (tagMatches(sub, row({ jid: j }), ACC) ? 1 : 0))).toEqual([1, 1, 1, 0]);
        const two = { types: ['groups', 'channels'] } as TagFilter;
        expect(
            [row({ jid: 'g@x', kind: 'muc', groupchat: true }), row({ jid: 'c@x', kind: 'muc', groupchat: true, channel: true }), row({ jid: 'p@x' })].map((r) => (tagMatches(two, r, ACC) ? 1 : 0)),
        ).toEqual([1, 1, 0]);
        const beside = { types: ['groups'], chats: ['alice@x.example'] } as TagFilter;
        expect([row({ jid: 'alice@x.example' }), row({ jid: 'g@x', kind: 'muc', groupchat: true }), row({ jid: 'bob@x' })].map((r) => (tagMatches(beside, r, ACC) ? 1 : 0))).toEqual([1, 1, 0]);
    });

    it('a chat picked on one account (chat_accounts) holds only there', () => {
        const f = { chats: ['alice@x.example'], chat_accounts: { 'alice@x.example': [BOB] } } as TagFilter;
        expect(tagMatches(f, row({ jid: 'alice@x.example' }), BOB)).toBe(true);
        expect(tagMatches(f, row({ jid: 'alice@x.example' }), ACC)).toBe(false);
    });

    it("a channel of a category rule's room, on its account, under one of its categories shows as a chat added by hand; a workspace of rules alone shows nothing else (tags-cat-match)", () => {
        const DESK = 'desk@mux.example.com';
        const rules = [{ acc: ACC, room: DESK, categories: ['New', 'In progress'] }];
        const f = { room_categories: rules } as TagFilter;
        const ch = (jid: string, cat?: string, room = DESK) => row({ jid, kind: 'muc', groupchat: true, mux_room: room, ...(cat !== undefined ? { mux_category: cat } : {}) });
        const rows = [
            ch('t1@mux.example.com?join', 'New'),
            ch('t2@mux.example.com?join', 'In progress'),
            ch('t3@mux.example.com?join', 'Archive'),
            ch('t4@mux.example.com?join', ''),
            ch('t5@mux.example.com?join'),
            ch(`${DESK}?join`, 'Text'),
            ch('o1@mux.example.com?join', 'New', 'other@mux.example.com'),
            row({ jid: 'alice@example.com' }),
        ];
        expect(rows.map((r) => (tagMatches(f, r, ACC) ? 1 : 0))).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
        expect(tagMatches(f, rows[0]!, BOB)).toBe(false);
        expect(tagMatches({ room_categories: rules, exclude: ['t1@mux.example.com'] } as TagFilter, rows[0]!, ACC)).toBe(false);
        expect(tagMatches({ room_categories: rules, unread: true } as TagFilter, rows[0]!, ACC)).toBe(false);
        expect(tagMatches({ room_categories: rules, unread: true } as TagFilter, { ...rows[0]!, unread: 2 }, ACC)).toBe(true);
        const beside = { room_categories: rules, types: ['people'] } as TagFilter;
        expect(rows.map((r) => (tagMatches(beside, r, ACC) ? 1 : 0))).toEqual([1, 1, 0, 0, 0, 0, 0, 1]);
    });
});

describe('unread, key for key with tags.tcl Matches', () => {
    it('a chat marked unread by hand counts as unread, as libtacky and the badge count it', () => {
        const f = { unread: true } as TagFilter;
        expect(tagMatches(f, row({ jid: 'a@x', marked_unread: true }), ACC)).toBe(true);
        expect(tagMatches({ unread: false } as TagFilter, row({ jid: 'a@x', marked_unread: true }), ACC)).toBe(false);
        expect(tagMatches(f, row({ jid: 'a@x' }), ACC)).toBe(false);
        expect(tagMatches(f, row({ jid: 'a@x', unread: 2 }), ACC)).toBe(true);
    });
});

describe('Mark all read', () => {
    it('clears a chat marked unread by hand too: read up to its newest message, or the mark taken away when it has none', async () => {
        const { backend, store } = await world();
        const pavel = 'pavel@another.im';
        const bare = 'nomsg@example.org';
        await waitUntil(() => !!store.state.chats.find((c) => c.jid === pavel)?.last_message);
        const was = store.state.chats.find((c) => c.jid === pavel)!;
        backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { ...was, unread: 0, unread_mentions: 0, marked_unread: true } } } as never);
        backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { jid: bare, name: 'No msg', groupchat: false, autojoin: false, approved: true, groups: [], last_activity: 5, unread: 0, unread_mentions: 0, marked_unread: true } } } as never);
        await waitUntil(() => store.state.chats.filter((c) => c.marked_unread).length >= 2);
        const w = await tags(store).save({ name: 'Two', filter: { chats: [pavel, bare], color: 'teal' } as TagFilter });
        const ws = workspaces(store);
        await waitUntil(() => ws.list.some((x) => x.id === w.id));
        const target = ws.list.find((x) => x.id === w.id)!;
        expect(ws.unread(target).count).toBe(2);
        const read = vi.spyOn(store.api, 'chatMarkRead').mockImplementation(() => {});
        const unmark = vi.spyOn(store.api.wire.tell.chatlist, 'mark_unread').mockImplementation(() => {});
        ws.markAllRead(target);
        expect(read.mock.calls.map((c) => c[1])).toEqual([pavel]);
        expect(unmark.mock.calls.map((c) => c[0])).toEqual([{ acc: ACC, jid: bare, on: false }]);
    });
});

describe('made by the user alone (2026-11-27)', () => {
    it("an older version's account workspaces: an untouched one goes as deleted, a changed one stays as an ordinary workspace; none made for a new account; Default leads", async () => {
        const { store } = await world({}, ['Duck pond', 'Work'], async (backend) => {
            // Made by a version that made them (0.9.0-beta7..beta12).
            await backend.request('mock', 'olderWorkspace', { auto: `account ${ACC}`, name: 'ann', filter: { accounts: [ACC] } });
            await backend.request('mock', 'olderWorkspace', { auto: `account ${BOB}`, name: 'bob', filter: { accounts: [BOB], symbol: '★', color: 'red' } });
        });
        await waitUntil(() => !workspaces(store).list.some((w) => w.account));
        expect(workspaces(store).list.map((x) => x.name)).toEqual(['All chats', 'Duck pond', 'Work', 'bob']);
        expect(workspaces(store).list.find((x) => x.name === 'bob')!.filter).toMatchObject({ accounts: [BOB], symbol: '★', color: 'red' });
        // Default first, in front (where Everything was): every chat of every account.
        expect(workspaces(store).tiles.map((x) => x.name)).toEqual(['All chats', 'Duck pond', 'Work', 'bob']);
        expect(workspaces(store).current).toMatchObject({ id: DEFAULT_WORKSPACE, isDefault: true, symbol: '★' });
        expect(workspaces(store).tabs).toHaveLength(4);
        // A second account makes no workspace of its own.
        store.api.accountAdd({ acc: BOB, password: 'pw' });
        await waitUntil(() => store.state.accounts.includes(BOB));
        await new Promise((r) => setTimeout(r, 50));
        expect(workspaces(store).list.map((x) => x.name)).toEqual(['All chats', 'Duck pond', 'Work', 'bob']);
    });

    it('tells an account workspace as made from one the user changed', () => {
        const made = asWorkspace({ id: 't1', name: 'ann', filter: { auto: `account ${ACC}`, accounts: [ACC] } as TagFilter });
        expect(untouchedAccountTile(made)).toBe(true);
        for (const more of [{ pins: [{ acc: ACC, jid: 'p@x' }] }, { notify: 'none' }, { symbol: '★' }, { types: ['people'] }]) {
            expect(untouchedAccountTile(asWorkspace({ ...made, id: 't1', filter: { ...made.filter, ...more } as TagFilter }))).toBe(false);
        }
        // Renamed by the user: theirs (tester, 2026-11-24); named as the account's own name was, made.
        const renamed = asWorkspace({ id: 't1', name: 'Job', filter: made.filter });
        expect(untouchedAccountTile(renamed)).toBe(false);
        expect(untouchedAccountTile(renamed, 'Ann')).toBe(false);
        expect(untouchedAccountTile(asWorkspace({ id: 't1', name: 'Ann', filter: made.filter }), 'Ann')).toBe(true);
    });

    it('a new installation has Default alone: in front, no rail, Workspaces off, every chat; the last workspace is never deleted', async () => {
        const { store } = await world({}, []);
        const ws = workspaces(store);
        expect(ws.tiles.map((w) => [w.id, w.name, w.isDefault])).toEqual([[DEFAULT_WORKSPACE, 'All chats', true]]);
        // Workspaces off: no workspace in front, the account's chats alone.
        expect(ws.current).toBeNull();
        expect(ws.railShown).toBe(false);
        expect(ws.canRemove(ws.tiles[0]!)).toBe(false);
        await expect(ws.remove(DEFAULT_WORKSPACE)).rejects.toThrow(/last window/);
        await waitUntil(() => store.state.chats.length > 0);
        expect(store.state.chats.every((c) => ws.shows(ws.tiles[0]!, c, ACC))).toBe(true);
        // A second workspace: the rail comes, and Default may go; the one in front falls to the first left.
        const work = await tags(store).save({ name: 'Mine', filter: { color: 'teal' } as TagFilter });
        // Off until then; never set, a workspace of the user's reads it on.
        await waitUntil(() => ws.enabled);
        expect(ws.canRemove(ws.current!)).toBe(true);
        await ws.remove(DEFAULT_WORKSPACE);
        expect(ws.tiles.map((w) => w.id)).toEqual([work.id]);
        expect(ws.current?.id).toBe(work.id);
        await expect(ws.remove(work.id)).rejects.toThrow(/last window/);
    });

    it("Default's name, Chats, is drawn in the user's language until renamed, and its look is Everything's", async () => {
        const d = asWorkspace({ id: DEFAULT_WORKSPACE, name: 'Chats', filter: { auto: 'default' } as TagFilter });
        expect(d).toMatchObject({ isDefault: true, name: 'All chats', tagName: 'Chats', symbol: '★' });
        try {
            await setLanguage('ru');
            expect(asWorkspace({ id: DEFAULT_WORKSPACE, name: 'Chats', filter: { auto: 'default' } as TagFilter })).toMatchObject({ name: 'Все чаты', tagName: 'Chats' });
        } finally {
            await setLanguage('en');
        }
        const renamed = asWorkspace({ id: DEFAULT_WORKSPACE, name: 'Home', filter: { auto: 'default' } as TagFilter });
        expect(renamed).toMatchObject({ isDefault: true, name: 'Home' });
        // An older version dropped the key: a workspace like any other.
        expect(asWorkspace({ id: DEFAULT_WORKSPACE, name: 'Default', filter: {} }).isDefault).toBe(false);
    });

    it("clears lane SL's room tags setting once: its tags stay the user's plain workspaces", async () => {
        const map = { [`${ACC} another@mux.another.im`]: 't0c0ffee0', [`${ACC} gone@mux.another.im`]: '-' };
        const { store } = await world({ [ROOM_TAGS]: JSON.stringify(map) });
        await vi.waitFor(async () => expect(await store.settings.read(ROOM_TAGS)).toBe(''), { timeout: 5000 });
        expect(workspaces(store).list.find((w) => w.id === 't0c0ffee0')).toMatchObject({ room: null, auto: '' });
    });

    it('a tag record of before keeps its filters and gets the default glyph', () => {
        const w = asWorkspace({ id: 't1', name: 'Old', filter: { groups: ['Family'], unread: true } });
        expect(w).toMatchObject({ symbol: '◆', color: '', auto: '', account: '', room: null });
        expect(w.filter).toEqual({ groups: ['Family'], unread: true });
    });
});

describe('notifications', () => {
    it('a chat not muted of its own is as loud as the loudest of its workspaces that has a setting', async () => {
        const { store } = await world();
        const pavel = 'pavel@another.im';
        await waitUntil(() => store.state.chats.some((c) => c.jid === pavel));
        const ws = workspaces(store);
        expect(ws.silences(ACC, pavel, false)).toBe(false);
        const quiet = await tags(store).save({ name: 'Quiet', filter: { chats: [pavel], notify: 'none' } as TagFilter });
        expect(ws.silences(ACC, pavel, false)).toBe(true);
        expect(ws.silences(ACC, pavel, true)).toBe(true);
        // Mentions is a room's: a person is left alone (issue #302).
        const room = 'tacky@conference.another.im';
        const roomJid = store.state.chats.find((c) => roomOf(c.jid) === room)!.jid;
        await tags(store).save({ name: 'Pings', filter: { chats: [pavel, roomJid], notify: 'mentions' } as TagFilter });
        expect(ws.silences(ACC, pavel, false)).toBe(false);
        expect(ws.silences(ACC, roomJid, false)).toBe(true);
        expect(ws.silences(ACC, roomJid, true)).toBe(false);
        await tags(store).save({ name: 'Loud', filter: { chats: [pavel], notify: 'all' } as TagFilter });
        expect(ws.silences(ACC, pavel, false)).toBe(false);
        // A chat in no workspace with a setting: as before.
        expect(ws.silences(ACC, 'mira@example.org', false)).toBe(false);
        // The rail menu's Notifications › writes it on the record.
        await ws.setNotify(ws.list.find((w) => w.id === quiet.id)!, 'mentions');
        expect(ws.list.find((w) => w.id === quiet.id)!.notify).toBe('mentions');
    });

    it('quiets the locked time, the Mac shell and a Telegram nudge as it quiets the live notice', async () => {
        const { store, backend } = await world();
        const pavel = 'pavel@another.im';
        await waitUntil(() => store.state.chats.some((c) => c.jid === pavel));
        const shown: string[] = [];
        const notifier: Notifier = {
            ready: () => true,
            show: async (key) => {
                shown.push(key);
                return true;
            },
            withdraw: () => undefined,
        };
        new Notifications(store, notifier, () => false);
        const quiet = () => noticeChats(store)[noticeKey(ACC, pavel)]!.quiet;
        const nudge = async () => {
            shown.length = 0;
            backend.notify('mock', 'emit', { module: 'mtproto', name: 'Nudge', args: { acc: ACC, chat: pavel } });
            await new Promise((r) => setTimeout(r, 30));
            return shown.length;
        };
        expect(quiet()).toBe(0);
        expect(await nudge()).toBe(1);
        const w = await tags(store).save({ name: 'Quiet', filter: { chats: [pavel], notify: 'none' } as TagFilter });
        await waitUntil(() => workspaces(store).silences(ACC, pavel, true));
        // Off: nothing, a mention neither (the sealed notices and the shell's read 2).
        expect(quiet()).toBe(2);
        expect(await nudge()).toBe(0);
        // Mentions: a chat with a person is left alone (issue #302).
        await workspaces(store).setNotify(workspaces(store).list.find((x) => x.id === w.id)!, 'mentions');
        await waitUntil(() => !workspaces(store).silences(ACC, pavel, true));
        expect(quiet()).toBe(0);
        expect(await nudge()).toBe(1);
    });
});

describe('a window changed in another window', () => {
    it("its notification setting comes with the installation's setting (setting <Changed>) and is applied here", async () => {
        const { store, backend } = await world();
        const pavel = 'pavel@another.im';
        await waitUntil(() => store.state.chats.some((c) => c.jid === pavel));
        const ws = workspaces(store);
        const saved = JSON.parse(await store.settings.read('windows')) as { value: { workspaces: unknown[] } };
        // Another page window writes the records; the backend tells every window.
        const other = (notify: string) =>
            backend.request('setting', 'set', {
                key: 'windows',
                value: JSON.stringify({ ...saved, value: { ...saved.value, workspaces: [...saved.value.workspaces, { id: 'tother001', name: 'Phone', filter: { chats: [pavel], notify }, ts: 5 }] } }),
            });
        await other('none');
        await waitUntil(() => ws.list.some((w) => w.id === 'tother001' && w.notify === 'none'));
        expect(ws.silences(ACC, pavel, true)).toBe(true);
        await other('all');
        await waitUntil(() => ws.list.some((w) => w.id === 'tother001' && w.notify === 'all'));
        expect(ws.silences(ACC, pavel, false)).toBe(false);
    });
});

describe('the rail', () => {
    async function rail(store: Store) {
        const el = document.createElement('aim-workspace-rail') as AimWorkspaceRail;
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('a tile per workspace, Default first, the one in front selected; a click puts one in front; Ctrl+2 the second', async () => {
        const { store } = await world();
        // Ctrl+1…9 are the rail's: a desk with Tabbed interface on.
        usePageWindows(mockPageWindows());
        store.settings.set(TABS, '1');
        await waitUntil(() => workspaces(store).list.length === 3);
        const el = await rail(store);
        await waitUntil(() => el.shadowRoot!.querySelectorAll('.ws[role=tab]').length === 4);
        const tabs = () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.ws[role=tab]')];
        // The workspaces, then the account's own tab.
        expect(tabs().map((b) => b.querySelector('.label')!.textContent)).toEqual(['All chats', 'Duck pond', 'Work', 'ann']);
        expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true');
        tabs()[2]!.click();
        expect(workspaces(store).current?.name).toBe('Work');
        const e = new KeyboardEvent('keydown', { key: '2', code: 'Digit2', ctrlKey: true, cancelable: true });
        expect(dispatchShortcut(e, store)).toBe(true);
        expect(workspaces(store).current?.name).toBe('Duck pond');
        // Ctrl+1: Default again.
        expect(dispatchShortcut(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', ctrlKey: true, cancelable: true }), store)).toBe(true);
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
    });

    it("a tile's number is its unread chats that are not muted, as the app's total leaves a muted chat out; unmuting puts it back (forge #285)", async () => {
        const { backend, store } = await world();
        const jids = ['one@example.org', 'two@example.org', 'quiet@example.org'];
        const put = (jid: string, over: Partial<ChatEntry> = {}) =>
            backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { ...row({ jid, unread: 4 }), name: jid, ...over } } } as never);
        put(jids[0]!);
        put(jids[1]!);
        // A mention in the muted chat is as quiet as the chat.
        put(jids[2]!, { muted: 1, unread_mentions: 1 });
        await waitUntil(() => jids.every((j) => store.state.chats.some((c) => c.jid === j)));
        const w = await tags(store).save({ name: 'Three', filter: { chats: jids, color: 'teal' } as TagFilter });
        const quiet = await tags(store).save({ name: 'Quiet', filter: { chats: [jids[2]!], color: 'teal' } as TagFilter });
        await waitUntil(() => workspaces(store).list.some((x) => x.id === quiet.id));
        const el = await rail(store);
        const badgeOf = (id: string) => el.shadowRoot!.querySelector(`.ws[data-ws="${id}"] .badge`);
        await waitUntil(() => !!badgeOf(w.id));
        expect(badgeOf(w.id)!.textContent!.trim()).toBe('2');
        expect(badgeOf(w.id)!.classList.contains('badge--muted')).toBe(false);
        // Muted chats alone: their number, grey.
        expect(badgeOf(quiet.id)!.classList.contains('badge--muted')).toBe(true);
        // Mark all read still has them to clear.
        expect(workspaces(store).unread(workspaces(store).list.find((x) => x.id === quiet.id)!).muted).toBe(1);
        put(jids[2]!, { muted: 0, unread_mentions: 0 });
        await waitUntil(() => badgeOf(w.id)?.textContent?.trim() === '3');
        expect(badgeOf(quiet.id)!.textContent!.trim()).toBe('1');
    });

    it('unread in muted chats alone keeps the grey number, "@" for a mention: every room starts muted with mentions through', async () => {
        const { backend, store } = await world();
        const jid = 'duck@conference.example.org?join';
        backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { ...row({ jid, unread: 4, unread_mentions: 1 }), groupchat: true, muted: 1, notify: 'mentions' } } } as never);
        await waitUntil(() => store.state.chats.some((c) => c.jid === jid));
        const w = await tags(store).save({ name: 'Room', filter: { chats: [jid], color: 'teal' } as TagFilter });
        const el = await rail(store);
        await waitUntil(() => !!el.shadowRoot!.querySelector(`.ws[data-ws="${w.id}"]`));
        const marks = () => [...el.shadowRoot!.querySelectorAll(`.ws[data-ws="${w.id}"] .badge`)];
        expect(marks().map((b) => b.textContent!.trim())).toEqual(['@', '1']);
        expect(marks().every((b) => b.classList.contains('badge--muted'))).toBe(true);
    });

    it("has no accounts at its foot (the drawer's); Default's menu is any workspace's, Delete but for the last one", async () => {
        const { store } = await world();
        const el = await rail(store);
        await waitUntil(() => el.shadowRoot!.querySelectorAll('.ws[role=tab]').length === 3);
        expect(el.shadowRoot!.querySelector('.foot, .me')).toBeNull();
        const menuOf = async (id: string) => {
            await el.updateComplete;
            el.shadowRoot!.querySelector<HTMLElement>(`.ws[data-ws="${id}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: 5, clientY: 5 }));
            return store.ui.state.menu!.items.map((i) => i.label);
        };
        const all = ['Edit window…', 'Notifications', 'Mark all read', 'Delete window…'];
        expect(await menuOf(DEFAULT_WORKSPACE)).toEqual(all);
        for (const w of workspaces(store).list.filter((x) => !x.isDefault)) await workspaces(store).remove(w.id);
        await waitUntil(() => el.shadowRoot!.querySelectorAll('.ws[role=tab]').length === 1);
        expect(await menuOf(DEFAULT_WORKSPACE)).toEqual(all.slice(0, 3));
    });

    // #98's case on the phone's bar: Android 16's own long press of the same
    // finger comes after our 500 ms menu, hit-tested on it; it must not reach
    // the tile (a second menu) nor the menu (its scrim closing it).
    it("a finger's long press on a tile opens its menu once and keeps it through the engine's own long press and the lift", async () => {
        const { store } = await world();
        const el = await rail(store);
        await waitUntil(() => el.shadowRoot!.querySelectorAll('.ws[role=tab]').length === 3);
        const tile = el.shadowRoot!.querySelector<HTMLElement>('.ws[data-ws]:not([data-ws="all"])')!;
        const menus = vi.spyOn(store.ui, 'menu');
        const finger = (type: string) => tile.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, cancelable: true, pointerType: 'touch', pointerId: 5, button: 0, clientX: 10, clientY: 10 }));
        const engine = () => tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 10 }));
        vi.useFakeTimers();
        try {
            finger('pointerdown');
            vi.advanceTimersByTime(600);
            expect(menus).toHaveBeenCalledTimes(1);
            expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Edit window…', 'Notifications', 'Mark all read', 'Delete window…']);
            // The engine's long press of the same touch reaches nothing.
            engine();
            expect(menus).toHaveBeenCalledTimes(1);
            finger('pointerup');
            const end = new Event('touchend', { bubbles: true, composed: true, cancelable: true });
            tile.dispatchEvent(end);
            expect(end.defaultPrevented).toBe(true);
            expect(store.ui.state.menu).toBeTruthy();
            // Up: a right click is a right click again.
            engine();
            expect(menus).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
            store.ui.closeMenu();
        }
    });
});

describe('the editor', () => {
    it('writes the rules a chip cycles through, keeps what it does not edit, and drops the older filters on request', async () => {
        const { store } = await world();
        const old = await tags(store).save({ name: 'Old', filter: { groups: ['Family'], unread: true } as TagFilter });
        store.ui.open('workspace-editor', { id: old.id });
        const el = document.createElement('aim-workspace-editor-sheet') as AimWorkspaceEditorSheet;
        el.store = store;
        el.wsId = old.id;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const chip = (sel: string) => root.querySelector<HTMLButtonElement>(sel)!;
        chip('.chips.types .chip[data-key=people]').click();
        await el.updateComplete;
        chip('.chips.types .chip[data-key=bots]').click();
        await el.updateComplete;
        chip('.chips.types .chip[data-key=bots]').click();
        await el.updateComplete;
        const domain = root.querySelector<HTMLInputElement>('input.domain')!;
        domain.value = '@Corp.example';
        domain.dispatchEvent(new Event('input'));
        await el.updateComplete;
        chip('.add-domain').click();
        await el.updateComplete;
        expect(el.filter()).toMatchObject({ types: ['people'], skip_types: ['bots'], domains: ['corp.example'], groups: ['Family'], unread: true });
        expect(root.querySelector('.chips.older')?.textContent).toContain('groups: Family');
        chip('.drop-older').click();
        await el.updateComplete;
        const f = el.filter() as Record<string, unknown>;
        expect(f.groups).toBeUndefined();
        expect(f.unread).toBeUndefined();
        expect(root.querySelector('.precedence')?.textContent).toBe('Left out wins, then added, then the rules above.');
    });

    it('adds a room and picks its categories: the rule is written, a room with none picked is not', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_desk', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid.startsWith('desk@mux.another.im')));
        const el = document.createElement('aim-workspace-editor-sheet') as AimWorkspaceEditorSheet;
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLElement>('.ws-categories .add-room')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.pick-room[data-room="desk@mux.another.im"]')!.click();
        await el.updateComplete;
        expect((el.filter() as Record<string, unknown>).room_categories).toBeUndefined();
        await waitUntil(() => root.querySelectorAll('.chips.categories .chip').length === 3);
        expect([...root.querySelectorAll<HTMLElement>('.chips.categories .chip')].map((c) => c.dataset.key)).toEqual(['New', 'In progress', 'Archive']);
        root.querySelector<HTMLButtonElement>('.chips.categories .chip[data-key="New"]')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.chips.categories .chip[data-key="In progress"]')!.click();
        await el.updateComplete;
        expect(el.filter().room_categories).toEqual([{ acc: ACC, room: 'desk@mux.another.im', categories: ['New', 'In progress'] }]);
        expect(root.querySelector('.ws-rules .note')!.textContent!.trim()).toBe('Click: show, again: leave out, again: no rule.');
        root.querySelector<HTMLButtonElement>('.drop-rule')!.click();
        await el.updateComplete;
        expect(el.filter().room_categories).toBeUndefined();
    });

    it('names an account by its full JID where another goes by the same name, and each chip tells its JID', async () => {
        const accs = ['ann@one.example', 'ann@two.example', 'ann@three.example', 'bob@one.example'];
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: accs }), { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await waitUntil(() => tags(store).loaded);
        const ws = await tags(store).save({ name: 'Mine', filter: {} as TagFilter });
        const el = document.createElement('aim-workspace-editor-sheet') as AimWorkspaceEditorSheet;
        el.store = store;
        el.wsId = ws.id;
        document.body.appendChild(el);
        await el.updateComplete;
        const chips = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.chips.accounts .chip')];
        expect(chips.map((c) => [c.dataset.key, c.querySelector('.text')?.textContent, c.title])).toEqual(
            accs.map((a) => [a, a.startsWith('ann@') ? a : 'bob', a]),
        );
    });
});

describe('Delete workspace refused', () => {
    it("the editor shows the error and stays open; the rail's menu says it", async () => {
        const { store } = await world();
        await waitUntil(() => workspaces(store).list.length === 3);
        const w = workspaces(store).list.find((x) => x.name === 'Work')!;
        vi.spyOn(workspaces(store), 'remove').mockRejectedValue(new Error('offline'));
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const toast = vi.spyOn(store.ui, 'toast');
        const el = document.createElement('aim-workspace-editor-sheet') as AimWorkspaceEditorSheet;
        el.store = store;
        el.wsId = w.id;
        const closed = vi.fn();
        el.addEventListener('close', closed);
        document.body.appendChild(el);
        await el.updateComplete;
        const del = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Delete window'))!;
        del.click();
        await waitUntil(() => !!el.shadowRoot!.textContent?.includes('offline'));
        expect(closed).not.toHaveBeenCalled();
        const railEl = document.createElement('aim-workspace-rail') as AimWorkspaceRail;
        railEl.store = store;
        document.body.appendChild(railEl);
        await railEl.updateComplete;
        await waitUntil(() => !!railEl.shadowRoot!.querySelector(`.ws[data-ws="${w.id}"]`));
        railEl.shadowRoot!.querySelector<HTMLElement>(`.ws[data-ws="${w.id}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: 5, clientY: 5 }));
        store.ui.state.menu!.items.find((i) => i.label === 'Delete window…')!.run!();
        await waitUntil(() => toast.mock.calls.length > 0);
        expect(String(toast.mock.calls[0]![0])).toContain('offline');
        store.ui.closeMenu();
    });
});

describe("the chat list's view switches and the groups' bar", () => {
    it('the groups: All, Groups (rooms), then each group; a group holds its contacts\' chats and its rooms (a room by its bookmark\'s groups); counts are unread chats, the muted apart, and the messages their rows show', async () => {
        const { store } = await world();
        const view = chatlistView(store);
        const rows = [
            row({ jid: 'a@x', groups: ['Family'], unread: 2 }),
            row({ jid: 'b@x', groups: ['Family', 'Work'], unread: 0 }),
            row({ jid: 'c@x', groups: ['Work'], unread: 1, muted: true } as Partial<ChatEntry> & { jid: string }),
            row({ jid: 'r@muc.x', kind: 'muc', groupchat: true, unread: 3, groups: ['Family'] }),
        ];
        const ids = view.tabs(rows).map((x) => x.id);
        expect(ids.slice(0, 2)).toEqual(['all', 'groups']);
        expect(ids).toContain('g:Family');
        expect(ids).toContain('g:Work');
        expect(rows.filter((r) => underTab('g:Family', r)).map((r) => r.jid)).toEqual(['a@x', 'b@x', 'r@muc.x']);
        expect(rows.filter((r) => underTab('groups', r)).map((r) => r.jid)).toEqual(['r@muc.x']);
        expect(view.unread('all', rows)).toEqual({ count: 2, muted: 1, messages: 6, more: false });
        expect(view.unread('g:Work', rows)).toEqual({ count: 0, muted: 1, messages: 1, more: false });
        view.select('g:Work');
        expect(view.narrow(rows).map((r) => r.jid)).toEqual(['b@x', 'c@x']);
        // A tab gone falls back to All; the bar hidden narrows nothing.
        view.select('g:Gone');
        expect(view.active(rows)).toBe('all');
        view.select('groups');
        view.setGroupsShown(false);
        expect(view.narrow(rows)).toHaveLength(4);
    });

    // Issue #254 K57, the owner 2026-12-17, then later that day: a tab's
    // badge is the unread MESSAGES its rows show, summed, All included -- a
    // room on mentions only and a muted chat too; a chat marked unread with
    // none adds nothing; none, no badge. The pill the muted grey always.
    it("a tab's badge sums the unread messages its rows show, the muted and the mentions-only rooms' too", async () => {
        const { store } = await world();
        const view = chatlistView(store);
        const m = (over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>) => row({ ...over, muted: true } as Partial<ChatEntry> & Pick<ChatEntry, 'jid'>);
        const rows = [
            // Loud: 40 messages unread are one chat; so is a chat marked unread with none.
            row({ jid: 'a@x', groups: ['Loud'], unread: 40 }),
            row({ jid: 'b@x', groups: ['Loud'], marked_unread: true } as Partial<ChatEntry> & Pick<ChatEntry, 'jid'>),
            // Read: nothing waits.
            row({ jid: 'c@x', groups: ['Loud', 'Read'], unread: 0 }),
            // Mixed: one loud and two muted.
            row({ jid: 'd@x', groups: ['Mixed'], unread: 1 }),
            m({ jid: 'e@x', groups: ['Mixed', 'Quiet'], unread: 7 }),
            m({ jid: 'f@x', groups: ['Mixed', 'Quiet'], marked_unread: true } as Partial<ChatEntry> & Pick<ChatEntry, 'jid'>),
            // A muted room with a mention of us is a muted chat still.
            m({ jid: 'r@muc.x', kind: 'muc', groupchat: true, groups: ['Quiet'], unread: 3, unread_mentions: 1 }),
            // A mute that ran out is loud again.
            row({ jid: 'g@x', groups: ['Over'], unread: 2, muted: true, muted_until: '2000-01-01T00:00:00Z' } as Partial<ChatEntry> & Pick<ChatEntry, 'jid'>),
        ];
        expect(view.unread('g:Loud', rows)).toEqual({ count: 2, muted: 0, messages: 40, more: false });
        expect(view.unread('g:Read', rows)).toEqual({ count: 0, muted: 0, messages: 0, more: false });
        expect(view.unread('g:Mixed', rows)).toEqual({ count: 1, muted: 2, messages: 8, more: false });
        expect(view.unread('g:Quiet', rows)).toEqual({ count: 0, muted: 3, messages: 10, more: false });
        expect(view.unread('g:Over', rows)).toEqual({ count: 1, muted: 0, messages: 2, more: false });
        expect(view.unread('groups', rows)).toEqual({ count: 0, muted: 1, messages: 3, more: false });
        expect(view.unread('all', rows)).toEqual({ count: 4, muted: 3, messages: 53, more: false });
        // What the bar draws of them: the messages, in the muted grey pill, else nothing.
        await import('../src/views/group-bar.js');
        const bar = document.createElement('aim-group-bar');
        bar.store = store;
        bar.rows = rows;
        document.body.appendChild(bar);
        await bar.updateComplete;
        const shown = Object.fromEntries([...bar.shadowRoot!.querySelectorAll('.tab')].map((x) => [x.getAttribute('data-tab'), x.querySelector('.badge')?.textContent?.trim() ?? '']));
        expect(shown).toMatchObject({ all: '53', groups: '3', 'g:Loud': '40', 'g:Mixed': '8', 'g:Over': '2', 'g:Quiet': '10', 'g:Read': '' });
        expect([...bar.shadowRoot!.querySelectorAll('.tab .badge')].every((b) => b.classList.contains('badge--muted') && b.classList.contains('pill'))).toBe(true);
        // A big sum shortened as every badge is, its exact number in the accessible name.
        bar.rows = [row({ jid: 'big@x', groups: ['Loud'], unread: 1234 })];
        await bar.updateComplete;
        const big = bar.shadowRoot!.querySelector('.tab[data-tab=all] .badge')!;
        expect(big.textContent!.trim()).toBe('1.2K');
        expect(big.getAttribute('aria-label')).toBe('1234 unread messages');
        bar.remove();
    });

    it('Workspaces off hides the rail and the list is the account in front\'s', async () => {
        const { store } = await world();
        await waitUntil(() => workspaces(store).enabled);
        await workspaces(store).setEnabled(false);
        expect(workspaces(store).tabs).toEqual([]);
        expect(workspaces(store).current).toBeNull();
        await workspaces(store).setEnabled(true);
        expect(workspaces(store).tabs.length).toBeGreaterThan(1);
    });

    it("the search row this browser kept out before becomes Show search bar on, once", async () => {
        localStorage.setItem(SEARCH_BAR_KEY, '1');
        const { store } = await world();
        await waitUntil(() => chatlistView(store).searchShown);
        expect(localStorage.getItem(SEARCH_BAR_KEY)).toBeNull();
    });

    it('the list title\'s menu has the two switches, then Sort by name, each flipping its own setting (Show workspaces is Settings\' Workspaces now)', async () => {
        const { store } = await world();
        const item = (l: string) => viewMenuItems(store).find((i) => i.label === l)!;
        expect(viewMenuItems(store).map((i) => [i.label, i.checked])).toEqual([
            ['Show groups', true],
            ['Show search bar', false],
            ['Sort by name', false],
            ['New docked window', undefined],
        ]);
        item('Show groups').run();
        expect(store.settings.get(SHOW_GROUPS, '1')).toBe('0');
        item('Show search bar').run();
        expect(store.settings.get(SHOW_SEARCH, '0')).toBe('1');
    });
});

describe("the rail's empty space drags the window (the owner, 2026-12-03)", () => {
    it('marked as the headers are (app-shell.ts): a press on its empty space is the title bar, one on a tile or + is the button', async () => {
        const { store } = await world();
        await waitUntil(() => workspaces(store).list.length === 3);
        const rail = document.createElement('aim-workspace-rail') as AimWorkspaceRail;
        rail.store = store;
        rail.setAttribute('data-window-drag', '');
        document.body.appendChild(rail);
        await rail.updateComplete;
        await waitUntil(() => rail.shadowRoot!.querySelectorAll('.ws[role=tab]').length === 3);
        const press = (el: Element) => {
            let seen: Event | null = null;
            const grab = (e: Event) => (seen = e);
            document.addEventListener('mousedown', grab, true);
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, button: 0 }));
            document.removeEventListener('mousedown', grab, true);
            return seen!;
        };
        expect(onDragRegion(press(rail))).toBe(true);
        expect(onDragRegion(press(rail.shadowRoot!.querySelector('[role=tablist]')!))).toBe(true);
        expect(onDragRegion(press(rail.shadowRoot!.querySelector('.ws[role=tab] .tile')!))).toBe(false);
        expect(onDragRegion(press(rail.shadowRoot!.querySelector('.ws.add')!))).toBe(false);
        rail.remove();
    });

    it('the shell marks its rail, never the phone bar', async () => {
        const src = (await import('../src/views/app-shell.ts?raw')).default as string;
        expect(src).toMatch(/<aim-workspace-rail class="ws-rail" data-window-drag /);
        expect(src).not.toMatch(/<aim-workspace-rail class="ws-bar[^>]*data-window-drag/);
    });
});
