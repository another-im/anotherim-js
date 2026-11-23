// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { TagFilter } from '../src/protocol/generated/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { accountsState } from '../src/state/accounts.js';
import { chatlistView, SEARCH_BAR_KEY, SHOW_GROUPS, SHOW_SEARCH, SHOW_WORKSPACES, underTab } from '../src/state/chatlist-view.js';
import { appMenuItems } from '../src/views/account-menu.js';
import { Store } from '../src/state/store.js';
import { chatType, tagMatches } from '../src/state/tag-filter.js';
import { tags } from '../src/state/tags.js';
import { asWorkspace, ROOM_TAGS, roomKey, workspaces } from '../src/state/workspaces.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { accountContextItems, accountPopoverItems } from '../src/views/workspace-accounts.js';
import type { AimWorkspaceEditorSheet } from '../src/views/workspace-editor-sheet.js';
import type { AimWorkspaceRail } from '../src/views/workspace-rail.js';
import '../src/views/features.js';
import '../src/views/workspace-rail.js';
import { waitUntil } from './timing.js';

/*
 * Workspaces replace tags (the user, 2026-11-23; WSP-DESIGN.md): one per
 * account and per MUX room made by themselves and never again once
 * removed, the user's own with rules on accounts, kinds of chat and
 * domains, the old room tags moved over, a per-workspace notification
 * setting, the rail with the workspace's accounts at its foot (a click
 * their own menu, a right-click their actions), Ctrl+1…9.
 */

const ACC = 'ann@another.im';
const BOB = 'bob@work.example';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

/** The mock with its tags of before (`mock workspaces`: Duck pond, Work) unless `names` says otherwise. */
async function world(settings: Record<string, string> = {}, names: string[] = ['Duck pond', 'Work']) {
    const transport = new MockTransport({ autoScript: false, settings });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await backend.request('mock', 'workspaces', { names });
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
                row({ jid: 'a@x/e2e-1', kind: 'mtproto' }),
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
});

describe('made by themselves', () => {
    it("one per account, named after it, that account's alone, first in the rail; not again once removed", async () => {
        const { store } = await world();
        await waitUntil(() => !!workspaces(store).accountWorkspace(ACC));
        const w = workspaces(store).accountWorkspace(ACC)!;
        expect(w.auto).toBe(`account ${ACC}`);
        expect(w.filter.accounts).toEqual([ACC]);
        expect(w.symbol).toBe('');
        // The account's leads; the two older tags follow, as user workspaces.
        await waitUntil(() => workspaces(store).list[0]?.id === w.id);
        expect(workspaces(store).list.map((x) => x.name)).toEqual(['ann', 'Duck pond', 'Work']);
        // The workspace in front is the account's, the list its chats.
        expect(workspaces(store).current?.id).toBe(w.id);
        expect(workspaces(store).railShown).toBe(true);
        // A second account brings its own.
        store.api.accountAdd({ acc: BOB, password: 'pw' });
        await waitUntil(() => !!workspaces(store).accountWorkspace(BOB));
        // Removed by the user: never made again.
        await workspaces(store).remove(workspaces(store).accountWorkspace(BOB)!.id);
        expect(await tags(store).ensure(`account ${BOB}`, 'bob', { accounts: [BOB] })).toBe('');
        expect(workspaces(store).accountWorkspace(BOB)).toBeNull();
    });

    it("moves lane SL's room tags over once: a kept one gets the room's key, a removed one is dismissed", async () => {
        const map = { [`${ACC} another@mux.another.im`]: 't0c0ffee0', [`${ACC} gone@mux.another.im`]: '-' };
        const { store } = await world({ [ROOM_TAGS]: JSON.stringify(map) });
        await waitUntil(() => workspaces(store).list.some((w) => w.id === 't0c0ffee0' && !!w.room));
        expect(workspaces(store).list.find((w) => w.id === 't0c0ffee0')!.room).toEqual({ acc: ACC, jid: 'another@mux.another.im' });
        await vi.waitFor(async () => expect(await store.settings.read(ROOM_TAGS)).toBe(''), { timeout: 5000 });
        expect(await tags(store).ensure(roomKey(ACC, 'gone@mux.another.im'), 'Gone', {})).toBe('');
        // The kept one is the room's own from now on: no second one for it.
        expect(await tags(store).ensure(roomKey(ACC, 'another@mux.another.im'), 'Another IM', {})).toBe('t0c0ffee0');
    });

    it('a tag record of before keeps its filters and gets the default glyph', () => {
        const w = asWorkspace({ id: 't1', name: 'Old', builtin: false, filter: { groups: ['Family'], unread: true } });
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
        await tags(store).save({ name: 'Pings', filter: { chats: [pavel], notify: 'mentions' } as TagFilter });
        expect(ws.silences(ACC, pavel, false)).toBe(true);
        expect(ws.silences(ACC, pavel, true)).toBe(false);
        await tags(store).save({ name: 'Loud', filter: { chats: [pavel], notify: 'all' } as TagFilter });
        expect(ws.silences(ACC, pavel, false)).toBe(false);
        // A chat in no workspace with a setting: as before.
        expect(ws.silences(ACC, 'mira@example.org', false)).toBe(false);
        // The rail menu's Notifications › writes it on the record.
        await ws.setNotify(ws.list.find((w) => w.id === quiet.id)!, 'mentions');
        expect(ws.list.find((w) => w.id === quiet.id)!.notify).toBe('mentions');
    });
});

describe('a workspace from another device', () => {
    it("its notification setting, changed there, comes with the synced list (workspaces <Changed>) and is applied here", async () => {
        const { store, backend } = await world();
        const pavel = 'pavel@another.im';
        await waitUntil(() => store.state.chats.some((c) => c.jid === pavel));
        const ws = workspaces(store);
        const remote = (notify: string) =>
            backend.notify('mock', 'remoteWorkspace', { tag: { id: 'tremote01', name: 'Phone', builtin: false, filter: { chats: [pavel], notify } } as never });
        remote('none');
        await waitUntil(() => ws.list.some((w) => w.id === 'tremote01' && w.notify === 'none'));
        expect(ws.silences(ACC, pavel, true)).toBe(true);
        remote('all');
        await waitUntil(() => ws.list.some((w) => w.id === 'tremote01' && w.notify === 'all'));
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

    it('a tile per workspace, the one in front selected; a click puts one in front; Ctrl+2 the second', async () => {
        const { store } = await world();
        await waitUntil(() => workspaces(store).list.length === 3 && !!workspaces(store).list[0]?.account);
        const el = await rail(store);
        await waitUntil(() => el.shadowRoot!.querySelectorAll('.ws[role=tab]').length === 3);
        const tabs = () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.ws[role=tab]')];
        expect(tabs().map((b) => b.querySelector('.label')!.textContent)).toEqual(['ann', 'Duck pond', 'Work']);
        expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true');
        tabs()[2]!.click();
        expect(workspaces(store).current?.name).toBe('Work');
        const e = new KeyboardEvent('keydown', { key: '2', code: 'Digit2', ctrlKey: true, cancelable: true });
        expect(dispatchShortcut(e, store)).toBe(true);
        expect(workspaces(store).current?.name).toBe('Duck pond');
    });

    it("at its foot one picture per enabled account the workspace takes; a disabled one is not drawn, a disconnected one is, greyed", async () => {
        const { store } = await world();
        store.api.accountAdd({ acc: BOB, password: 'pw' });
        store.api.accountEnable(BOB);
        await waitUntil(() => accountsState(store).enabled(BOB));
        const every = await tags(store).save({ name: 'Everything', filter: {} });
        workspaces(store).select(every.id);
        const el = await rail(store);
        const foot = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.foot .me')].map((b) => `${b.dataset.acc}${b.classList.contains('off') ? ' off' : ''}`);
        await waitUntil(() => foot().length === 2);
        expect(foot()).toEqual([ACC, BOB]);
        // Disconnect: for this run, kept enabled; the picture stays, greyed.
        accountsState(store).disconnect(BOB);
        await waitUntil(() => accountsState(store).disconnected(BOB));
        await el.updateComplete;
        expect(accountsState(store).enabled(BOB)).toBe(true);
        expect(foot()).toEqual([ACC, `${BOB} off`]);
        // Reconnect from its menu: connected again, not greyed.
        accountContextItems(store, BOB).find((i) => i.label === 'Reconnect')!.run();
        await waitUntil(() => !accountsState(store).disconnected(BOB));
        await el.updateComplete;
        expect(foot()).toEqual([ACC, BOB]);
        accountsState(store).disable(BOB);
        await waitUntil(() => foot().length === 1);
        expect(foot()).toEqual([ACC]);
        // An account's own workspace has that account alone at the foot.
        workspaces(store).select(workspaces(store).accountWorkspace(ACC)!.id);
        await el.updateComplete;
        expect(foot()).toEqual([ACC]);
    });

    it("a click on an account: Set status, Saved messages, Profile; a right-click: Edit profile, Disconnect, Disable… asked first", async () => {
        const { store } = await world();
        expect(accountPopoverItems(store, ACC).map((i) => i.label)).toEqual(['Set status…', 'Saved messages', 'Profile']);
        accountPopoverItems(store, ACC)[2]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACC, jid: ACC } });
        const items = accountContextItems(store, ACC);
        expect(items.map((i) => i.label)).toEqual(['Edit profile', 'Disconnect', 'Disable…']);
        expect(items[2]).toMatchObject({ separator: true, danger: true });
        items[0]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'profile-edit', props: { acc: ACC } });
        const disable = vi.spyOn(accountsState(store), 'disable');
        items[2]!.run();
        await waitUntil(() => store.ui.state.dialog?.type === 'confirm');
        expect(store.ui.state.dialog).toMatchObject({ title: 'Disable ann?', confirm: 'Disable', danger: true });
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await waitUntil(() => disable.mock.calls.length === 1);
        expect(disable).toHaveBeenCalledWith(ACC);
        await waitUntil(() => !accountsState(store).enabled(ACC));
        // Disabled: no Reconnect, nor Disconnect -- Enable is Settings'.
        expect(accountContextItems(store, ACC).map((i) => i.label)).toEqual(['Edit profile', 'Disable…']);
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
});

describe("the chat list's view switches and the groups' bar", () => {
    it('the groups: All, Groups (rooms), then each roster group; a roster group holds its contacts\' chats only; counts are unread chats, the muted apart', async () => {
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
        expect(rows.filter((r) => underTab('g:Family', r)).map((r) => r.jid)).toEqual(['a@x', 'b@x']);
        expect(rows.filter((r) => underTab('groups', r)).map((r) => r.jid)).toEqual(['r@muc.x']);
        expect(view.unread('all', rows)).toEqual({ count: 2, muted: 1 });
        expect(view.unread('g:Work', rows)).toEqual({ count: 0, muted: 1 });
        view.select('g:Work');
        expect(view.narrow(rows).map((r) => r.jid)).toEqual(['b@x', 'c@x']);
        // A tab gone falls back to All; the bar hidden narrows nothing.
        view.select('g:Gone');
        expect(view.active(rows)).toBe('all');
        view.select('groups');
        view.setGroupsShown(false);
        expect(view.narrow(rows)).toHaveLength(4);
    });

    it('Show workspaces off hides the rail and the list is the account in front\'s again', async () => {
        const { store } = await world();
        await waitUntil(() => workspaces(store).railShown);
        chatlistView(store).setWorkspacesShown(false);
        expect(workspaces(store).railShown).toBe(false);
        chatlistView(store).setWorkspacesShown(true);
        expect(workspaces(store).railShown).toBe(true);
    });

    it("the search row this browser kept out before becomes Show search bar on, once", async () => {
        localStorage.setItem(SEARCH_BAR_KEY, '1');
        const { store } = await world();
        await waitUntil(() => chatlistView(store).searchShown);
        expect(localStorage.getItem(SEARCH_BAR_KEY)).toBeNull();
    });

    it('the menu has the three switches before Sort by name, each flipping its own setting', async () => {
        const { store } = await world();
        const item = (l: string) => appMenuItems(store, ACC, () => {}).find((i) => i.label === l)!;
        expect(appMenuItems(store, ACC, () => {}).slice(-4).map((i) => [i.label, i.checked])).toEqual([
            ['Show workspaces', true],
            ['Show groups', true],
            ['Show search bar', false],
            ['Sort by name', false],
        ]);
        item('Show groups').run();
        expect(store.settings.get(SHOW_GROUPS, '1')).toBe('0');
        item('Show search bar').run();
        expect(store.settings.get(SHOW_SEARCH, '0')).toBe('1');
        item('Show workspaces').run();
        expect(store.settings.get(SHOW_WORKSPACES, '1')).toBe('0');
    });
});
