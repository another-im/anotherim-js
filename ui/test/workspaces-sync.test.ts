// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { autoId } from '../src/state/tag-filter.js';
import { DEFAULT_ID, mergeWorkspaces, parseWorkspaces, tags, type WsValue } from '../src/state/tags.js';
import { readImposed, workspaceMutes, WORKSPACE_MUTES_KEY } from '../src/state/workspace-mutes.js';
import { workspaces } from '../src/state/workspaces.js';
import { syncStore } from '../src/state/sync.js';
import { waitUntil } from './timing.js';

/*
 * The workspaces kept by the app in each account's sync store (libtacky
 * 1.3 dropped its tags.tcl): the merge of two devices' lists, the sweep of
 * empty workspaces, the migration of an older version's own, and a
 * workspace's notification setting carried to push as per-chat mutes.
 */

const ACC = 'ann@another.im';
const BOB = 'bob@work.example';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function world(accounts?: string[]) {
    const transport = new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return { backend, store };
}

const T = Date.now() * 1000;
const rec = (id: string, name: string, ts: number, filter = {}) => ({ id, name, filter, ts: ts > 1 ? T + ts : ts });
const val = (over: Partial<WsValue>): WsValue => ({ workspaces: [], removed: [], gone: [], ...over });
const stored = async (backend: Backend, acc = ACC) => {
    const e = (await backend.request('sync', 'get', { acc, ns: 'shared', key: 'workspaces' })) as { value: string };
    return JSON.parse(e.value) as WsValue;
};

describe('the merge of two lists (tags.tcl Merge)', () => {
    it('each workspace at its newer stamp; a removal no older wins; the same whichever side is which', () => {
        const a = val({ workspaces: [rec('t1', 'Work', 10), rec('t2', 'Home', 10), rec('t3', 'Old', 5)] });
        const b = val({ workspaces: [rec('t1', 'Job', 20), rec('t4', 'Club', 15)], removed: [{ id: 't3', ts: T + 6 }] });
        const ab = mergeWorkspaces(a, b);
        expect(ab.workspaces.map((w) => [w.id, w.name])).toEqual([
            ['t1', 'Job'],
            ['t2', 'Home'],
            ['t4', 'Club'],
        ]);
        expect(ab.removed).toEqual([{ id: 't3', ts: T + 6 }]);
        expect(JSON.stringify(mergeWorkspaces(b, a))).toBe(JSON.stringify(ab));
        // A change newer than the removal brings it back.
        const back = mergeWorkspaces(a, val({ removed: [{ id: 't2', ts: T + 9 }] }));
        expect(back.workspaces.map((w) => w.id)).toEqual(['t1', 't2', 't3']);
    });

    it("the newer list's order, the other's extras after the one they follow; the switch as last set; gone keys united and their workspaces dropped", () => {
        const a = val({ workspaces: [rec('t1', 'A', 1), rec('t2', 'B', 1), rec('t5', 'E', 1)], enabled: true, enabled_ts: T + 3 });
        const b = val({ workspaces: [rec('t2', 'B', 1), rec('t1', 'A', 9)], enabled: false, enabled_ts: T + 2, gone: [{ key: 'room ann@another.im r@m', ts: T + 4 }] });
        const m = mergeWorkspaces(a, mergeWorkspaces(b, val({ workspaces: [rec('t9', 'R', 8, { auto: 'room ann@another.im r@m' })] })));
        // t5, only the older list's, after t2, which it follows there.
        expect(m.workspaces.map((w) => w.id)).toEqual(['t2', 't5', 't1']);
        expect(m.enabled).toBe(true);
        expect(m.gone.map((g) => g.key)).toEqual(['room ann@another.im r@m']);
    });

    it('Default is t + SHA-1("default"); an older one-word Default never changed reads Chats', () => {
        expect(autoId('default')).toBe(DEFAULT_ID);
        expect(parseWorkspaces(JSON.stringify({ workspaces: [rec(DEFAULT_ID, 'Default', 1, { auto: 'default' })] }))!.workspaces[0]!.name).toBe('Chats');
    });
});

describe('two devices, two accounts', () => {
    it("another device's concurrent list is merged, not taken whole, and the merge goes back to the store", async () => {
        const { backend, store } = await world();
        const mine = await tags(store).save({ name: 'Mine', filter: { symbol: '★' } });
        await waitUntil(() => tags(store).list.some((w) => w.id === mine.id));
        // The other device wrote before it read ours: its list lacks Mine.
        const theirs = { workspaces: [rec(DEFAULT_ID, 'Chats', 1, { auto: 'default' }), rec('tphone001', 'Phone', 5_000_000, { color: 'red' })], removed: [], gone: [] };
        await backend.request('mock', 'syncRemote', { key: 'workspaces', value: JSON.stringify(theirs) });
        await waitUntil(() => tags(store).list.some((w) => w.id === 'tphone001'));
        // Theirs is the newer list: its order, Mine after Chats, which it follows here.
        expect(tags(store).list.map((w) => w.name)).toEqual(['Chats', 'Mine', 'Phone']);
        await vi.waitFor(async () => expect((await stored(backend)).workspaces.map((w) => w.name)).toEqual(['Chats', 'Mine', 'Phone']));
    });

    it('a change here goes to every account; an account with no copy gets the merge; the one in front is not synced', async () => {
        const { backend, store } = await world([ACC, BOB]);
        await waitUntil(() => syncStore(store).loaded(ACC) && syncStore(store).loaded(BOB));
        const w = await tags(store).save({ name: 'Work', filter: { accounts: [BOB], color: 'blue' } });
        workspaces(store).select(w.id);
        await vi.waitFor(async () => {
            expect((await stored(backend, ACC)).workspaces.map((x) => x.name)).toEqual(['Chats', 'Work']);
            expect((await stored(backend, BOB)).workspaces.map((x) => x.name)).toEqual(['Chats', 'Work']);
        });
        expect(JSON.stringify(await stored(backend, ACC))).not.toContain('active');
        expect(store.settings.get('tags_active')).toBe(w.id);
    });
});

describe('sweep and migrate', () => {
    it('a workspace of chats all gone this session is swept, said once; Default and rule workspaces stay', async () => {
        const { store } = await world();
        const row = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message)) as ChatEntry;
        const solo = await tags(store).save({ name: 'Solo', filter: { chats: [row.jid], color: 'teal' } });
        const rule = await tags(store).save({ name: 'People', filter: { types: ['people'], color: 'green' } });
        tags(store).chatGone(ACC, row.jid);
        // Its chat still a row of the list: kept.
        expect(await tags(store).sweep()).toEqual([]);
        store.api.wire.tell.chatlist.close({ acc: ACC, jid: row.jid });
        await waitUntil(() => !tags(store).list.some((w) => w.id === solo.id));
        expect(tags(store).list.some((w) => w.id === rule.id)).toBe(true);
        expect(tags(store).list[0]!.id).toBe(DEFAULT_ID);
        expect(store.ui.state.toast).toBe('Removed empty workspace Solo');
    });

    it("an older version's own workspace: untouched removed as gone, a touched one kept as ordinary", async () => {
        const { backend, store } = await world();
        await tags(store).setEnabled(true);
        const untouched = (await backend.request('mock', 'olderWorkspace', { auto: 'account bob@nowhere.example', name: 'bob', filter: { accounts: ['bob@nowhere.example'] } })) as string;
        const touched = (await backend.request('mock', 'olderWorkspace', { auto: 'account eve@nowhere.example', name: 'Eve', filter: { accounts: ['eve@nowhere.example'], color: 'red' } })) as string;
        // Judged by the workspaces once the list is in (Workspaces' migrate, Tags.migrate).
        await waitUntil(() => !tags(store).list.some((w) => w.id === untouched) && tags(store).list.some((w) => w.id === touched && !w.filter.auto));
        expect(tags(store).list.find((w) => w.id === touched)!.filter).toEqual({ accounts: ['eve@nowhere.example'], color: 'red' });
        expect(tags(store).value.gone.map((g) => g.key).sort()).toEqual(['account bob@nowhere.example', 'account eve@nowhere.example']);
        // An older device's ensure does not make the gone one again.
        expect(await backend.request('mock', 'olderWorkspace', { auto: 'account bob@nowhere.example', name: 'bob' })).toBe('');
    });
});

describe("a Telegram secret chat's v0 JID (R8 review C-L2)", () => {
    const V0 = '100200300@telegram.another.im/e2e-1001';
    const V1 = '100200300+e2e-1001@telegram.another.im';

    it("in a workspace's hand-picked chats, left-out chats and pins reads as libtacky's mtproto/1 renamed it", () => {
        const v = parseWorkspaces(
            JSON.stringify({
                workspaces: [rec('t1', 'Secret', 5, { chats: [V0, 'mira@example.org'], exclude: [V0], chat_accounts: { [V0]: [ACC] }, pins: [{ acc: ACC, jid: V0 }] })],
            }),
        )!;
        expect(v.workspaces[0]!.filter).toMatchObject({ chats: [V1, 'mira@example.org'], exclude: [V1], chat_accounts: { [V1]: [ACC] }, pins: [{ acc: ACC, jid: V1 }] });
    });

    it('in the workspace mutes reads as renamed too', () => {
        expect(readImposed({ [V0]: 'user', 'mira@example.org': 'none' })).toEqual({ [V1]: 'user', 'mira@example.org': 'none' });
    });
});

describe("a workspace's notifications reach push as chat mutes", () => {
    it('Off mutes the chats it shows (a room silenced, mentions too); unset, only those mutes are lifted; a chat the user muted is left alone', async () => {
        const { backend, store } = await world();
        await tags(store).setEnabled(true);
        const rows = store.state.chats.filter((c) => !c.groupchat && (c.last_activity > 0 || c.last_message));
        const [pavel, nadia] = [rows[0]!, rows[1]!];
        // Nadia muted by the user beforehand.
        store.api.chatMute(ACC, nadia.jid, 'never');
        await waitUntil(() => store.state.chats.find((c) => c.jid === nadia.jid)?.muted === 1);
        const w = await tags(store).save({ name: 'Quiet', filter: { chats: [pavel.jid, nadia.jid], color: 'grey', notify: 'none' } });
        const mutes = workspaceMutes(store);
        await vi.waitFor(() => {
            mutes.apply();
            expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted).toBe(1);
        });
        await vi.waitFor(async () => {
            const e = (await backend.request('sync', 'get', { acc: ACC, ns: 'shared', key: WORKSPACE_MUTES_KEY })) as { value: string };
            expect(JSON.parse(e.value)).toEqual({ [pavel.jid]: 'none' });
        });
        await workspaces(store).setNotify(workspaces(store).list.find((x) => x.id === w.id)!, '');
        await vi.waitFor(() => {
            mutes.apply();
            expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted).toBe(0);
        });
        expect(store.state.chats.find((c) => c.jid === nadia.jid)?.muted).toBe(1);
    });

    it('follows the rules alone, not a filter on unread, muted or online: no mute, unmute, mute loop (R8 review C-M3)', async () => {
        const { store } = await world();
        await tags(store).setEnabled(true);
        const rows = store.state.chats.filter((c) => !c.groupchat && (c.last_activity > 0 || c.last_message) && !c.muted);
        const [pavel, nadia] = [rows[0]!, rows[1]!];
        // "Unmuted chats, notifications off": muting Pavel took him out of it, and the lifting put him back.
        await tags(store).save({ name: 'Loud', filter: { chats: [pavel.jid], muted: false, color: 'grey', notify: 'none' } });
        await tags(store).save({ name: 'Fresh', filter: { chats: [nadia.jid], unread: true, online: true, color: 'grey', notify: 'none' } });
        const mutes = workspaceMutes(store);
        const unmute = vi.spyOn(store.api, 'chatUnmute');
        await vi.waitFor(() => {
            mutes.apply();
            expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted).toBe(1);
            expect(store.state.chats.find((c) => c.jid === nadia.jid)?.muted).toBe(1);
        });
        for (let i = 0; i < 4; i++) {
            mutes.apply();
            await new Promise((r) => setTimeout(r, 30));
        }
        expect(unmute).not.toHaveBeenCalled();
        expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted).toBe(1);
        expect(syncStore(store).json<Record<string, string>>(ACC, WORKSPACE_MUTES_KEY)).toEqual({ [pavel.jid]: 'none', [nadia.jid]: 'none' });
    });

    it("waits for the store in step with the server: a stale copy's mute never undoes another device's unmute (R8 review C-M4)", async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        await backend.request('mock', 'syncHold', { acc: ACC });
        const store = new Store(backend);
        await store.begin();
        await waitUntil(() => tags(store).loaded);
        await tags(store).setEnabled(true);
        const pavel = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message) && !c.muted)!;
        await tags(store).save({ name: 'Quiet', filter: { chats: [pavel.jid], color: 'grey', notify: 'none' } });
        // This device's copy of last run: Pavel muted by the workspace. Meanwhile the user unmuted him on the phone.
        await backend.request('mock', 'syncRemote', { acc: ACC, key: WORKSPACE_MUTES_KEY, value: JSON.stringify({ [pavel.jid]: 'none' }) });
        const sync = syncStore(store);
        await waitUntil(() => sync.json<Record<string, string>>(ACC, WORKSPACE_MUTES_KEY)?.[pavel.jid] === 'none');
        const mutes = workspaceMutes(store);
        const mute = vi.spyOn(store.api, 'chatMute');
        for (let i = 0; i < 3; i++) {
            mutes.apply();
            await new Promise((r) => setTimeout(r, 30));
        }
        expect(sync.synced(ACC)).toBe(false);
        expect(mute).not.toHaveBeenCalled();
        // In step: the phone's "user" is there; Pavel stays unmuted, the map the phone's.
        await backend.request('mock', 'syncRemote', { acc: ACC, key: WORKSPACE_MUTES_KEY, value: JSON.stringify({ [pavel.jid]: 'user' }) });
        await backend.request('mock', 'syncSynced', { acc: ACC });
        await waitUntil(() => sync.synced(ACC));
        for (let i = 0; i < 3; i++) {
            mutes.apply();
            await new Promise((r) => setTimeout(r, 30));
        }
        expect(mute).not.toHaveBeenCalled();
        expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted ?? 0).toBe(0);
        expect(sync.json(ACC, WORKSPACE_MUTES_KEY)).toEqual({ [pavel.jid]: 'user' });
    });

    it('Mentions on a room keeps its mentions; an unmute by the user while silenced is theirs ("user")', async () => {
        const { store } = await world();
        await tags(store).setEnabled(true);
        const pavel = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message))!;
        await tags(store).save({ name: 'Calm', filter: { chats: [pavel.jid], color: 'grey', notify: 'mentions' } });
        const mutes = workspaceMutes(store);
        await vi.waitFor(() => {
            mutes.apply();
            expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted).toBe(1);
        });
        // Seen in place, then lifted by the user.
        mutes.apply();
        store.api.chatUnmute(ACC, pavel.jid);
        await waitUntil(() => store.state.chats.find((c) => c.jid === pavel.jid)?.muted === 0);
        mutes.apply();
        await waitUntil(() => syncStore(store).json<Record<string, string>>(ACC, WORKSPACE_MUTES_KEY)?.[pavel.jid] === 'user');
        mutes.apply();
        expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted).toBe(0);
    });
});
