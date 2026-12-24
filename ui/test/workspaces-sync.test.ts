// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatLevel } from '../src/state/mute.js';
import { Store } from '../src/state/store.js';
import { autoId } from '../src/state/tag-filter.js';
import { DEFAULT_ID, parseWorkspaces, tags, WORKSPACES_KEY } from '../src/state/tags.js';
import { workspaceMutes, WORKSPACE_MUTES_KEY } from '../src/state/workspace-mutes.js';
import { workspaces } from '../src/state/workspaces.js';
import { syncStore } from '../src/state/sync.js';
import { waitUntil } from './timing.js';

/*
 * The workspaces kept by the app in each account's sync store (libtacky
 * 1.3 dropped its tags.tcl): the main record, the sweep of empty
 * workspaces, the migration of an older version's own, and a
 * workspace's notification setting carried to push as per-chat mutes.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function world(accounts?: string[], before?: (backend: Backend) => Promise<unknown>) {
    const transport = new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await before?.(backend);
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return { backend, store };
}

const T = Date.now() * 1000;
const rec = (id: string, name: string, ts: number, filter = {}) => ({ id, name, filter, ts: ts > 1 ? T + ts : ts });

describe('the main record', () => {
    it('Default is t + SHA-1("default"); an older one-word Default never changed reads Chats', () => {
        expect(autoId('default')).toBe(DEFAULT_ID);
        expect(parseWorkspaces(JSON.stringify({ workspaces: [rec(DEFAULT_ID, 'Default', 1, { auto: 'default' })] }))!.workspaces[0]!.name).toBe('Chats');
    });
});

describe('migrate, and no sweep', () => {
    it('an empty window stays: nothing goes by itself', async () => {
        const { store } = await world();
        const row = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message)) as ChatEntry;
        const solo = await tags(store).save({ name: 'Solo', filter: { chats: [row.jid], color: 'teal' } });
        store.api.wire.tell.chatlist.close({ acc: ACC, jid: row.jid });
        await new Promise((r) => setTimeout(r, 30));
        expect(await tags(store).sweep()).toEqual([]);
        expect(tags(store).list.some((w) => w.id === solo.id)).toBe(true);
    });

    it("an older version's own workspace brought over: untouched removed as gone, a touched one kept as ordinary", async () => {
        let untouched = '';
        let touched = '';
        const { store } = await world(undefined, async (b) => {
            untouched = (await b.request('mock', 'olderWorkspace', { auto: 'account bob@nowhere.example', name: 'bob', filter: { accounts: ['bob@nowhere.example'] } })) as string;
            touched = (await b.request('mock', 'olderWorkspace', { auto: 'account eve@nowhere.example', name: 'Eve', filter: { accounts: ['eve@nowhere.example'], color: 'red' } })) as string;
        });
        // Judged by the workspaces once the list is in (Workspaces' migrate, Tags.migrate).
        await waitUntil(() => !tags(store).list.some((w) => w.id === untouched) && tags(store).list.some((w) => w.id === touched && !w.filter.auto));
        expect(tags(store).list.find((w) => w.id === touched)!.filter).toEqual({ accounts: ['eve@nowhere.example'], color: 'red' });
        expect(tags(store).value.gone.map((g) => g.key).sort()).toEqual(['account bob@nowhere.example', 'account eve@nowhere.example']);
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
        const room = store.state.chats.find((c) => c.groupchat && c.room_state === 'joined' && chatLevel(c) === 'all')!;
        const level = () => chatLevel(store.state.chats.find((c) => c.jid === room.jid)!);
        await tags(store).save({ name: 'Calm', filter: { chats: [room.jid], color: 'grey', notify: 'mentions' } });
        const mutes = workspaceMutes(store);
        await vi.waitFor(() => {
            mutes.apply();
            expect(level()).toBe('mentions');
        });
        // Seen in place, then set back to every message by the user.
        mutes.apply();
        store.api.chatNotifyAll(ACC, room.jid);
        await waitUntil(() => level() === 'all');
        mutes.apply();
        await waitUntil(() => syncStore(store).json<Record<string, string>>(ACC, WORKSPACE_MUTES_KEY)?.[room.jid] === 'user');
        mutes.apply();
        expect(level()).toBe('all');
    });

    it('Mentions leaves chats with people alone: a mute it made there before is lifted by itself, the user\'s own stays (issue #302)', async () => {
        const { store } = await world();
        await tags(store).setEnabled(true);
        const [pavel, nadia, reed] = store.state.chats.filter((c) => !c.groupchat && (c.last_activity > 0 || c.last_message) && !c.muted) as [ChatEntry, ChatEntry, ChatEntry];
        const muted = (c: ChatEntry) => store.state.chats.find((x) => x.jid === c.jid)?.muted ?? 0;
        // As the version before left them: Pavel muted by the window, Nadia by the user.
        store.api.chatMute(ACC, pavel.jid, 'never');
        store.api.chatMute(ACC, nadia.jid, 'never');
        await waitUntil(() => muted(pavel) === 1 && muted(nadia) === 1);
        syncStore(store).put(ACC, WORKSPACE_MUTES_KEY, { [pavel.jid]: 'mentions' });
        const mute = vi.spyOn(store.api, 'chatMute');
        await tags(store).save({ name: 'Calm', filter: { chats: [pavel.jid, nadia.jid, reed.jid], color: 'grey', notify: 'mentions' } });
        const mutes = workspaceMutes(store);
        await vi.waitFor(() => {
            mutes.apply();
            expect(muted(pavel)).toBe(0);
        });
        mutes.apply();
        expect(muted(nadia)).toBe(1);
        expect(mute).not.toHaveBeenCalled();
        expect(syncStore(store).json(ACC, WORKSPACE_MUTES_KEY) ?? null).toBeNull();
    });

    it('a mute an older version on another device puts back is lifted once a session, not for ever (issue #302)', async () => {
        const { store } = await world();
        await tags(store).setEnabled(true);
        const pavel = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message) && !c.muted)!;
        const muted = () => store.state.chats.find((x) => x.jid === pavel.jid)?.muted ?? 0;
        const mutes = workspaceMutes(store);
        const unmute = vi.spyOn(store.api, 'chatUnmute');
        const older = async () => {
            store.api.chatMute(ACC, pavel.jid, 'never');
            await waitUntil(() => muted() === 1);
            syncStore(store).put(ACC, WORKSPACE_MUTES_KEY, { [pavel.jid]: 'mentions' });
        };
        await older();
        const w = await tags(store).save({ name: 'Calm', filter: { chats: [pavel.jid], color: 'grey', notify: 'mentions' } });
        await vi.waitFor(() => {
            mutes.apply();
            expect(muted()).toBe(0);
        });
        await older();
        for (let i = 0; i < 3; i++) {
            mutes.apply();
            await new Promise((r) => setTimeout(r, 30));
        }
        expect(unmute).toHaveBeenCalledTimes(1);
        // Kept as ours, for the next session to lift.
        expect(syncStore(store).json(ACC, WORKSPACE_MUTES_KEY)).toEqual({ [pavel.jid]: 'mentions' });
        // Off and unset again on this device: its own mute, lifted as ever.
        await workspaces(store).setNotify(workspaces(store).list.find((x) => x.id === w.id)!, 'none');
        mutes.apply();
        await workspaces(store).setNotify(workspaces(store).list.find((x) => x.id === w.id)!, '');
        await vi.waitFor(() => {
            mutes.apply();
            expect(muted()).toBe(0);
        });
        expect(unmute).toHaveBeenCalledTimes(2);
    });
});

describe("the records sync across the account's devices (the owner, 2026-12-14)", () => {
    /** What `from` wrote to the account's sync store, told to `to` as another device's write. */
    async function relay(from: { store: Store }, to: { backend: Backend }) {
        await waitUntil(() => !!syncStore(from.store).get(ACC, WORKSPACES_KEY)?.value);
        const v = syncStore(from.store).get(ACC, WORKSPACES_KEY)?.value;
        await to.backend.request('mock', 'syncRemote', { acc: ACC, key: WORKSPACES_KEY, value: v! });
    }
    const names = (store: Store) => tags(store).list.map((r) => r.name);

    it('two devices converge on a create, a rename, a wallpaper and a delete; the order and the switch stay each device\'s', async () => {
        const a = await world();
        const b = await world();
        await tags(a.store).setEnabled(true);
        await tags(b.store).setEnabled(true);
        const w = await tags(a.store).save({ name: 'Work', filter: { symbol: '⚙' } });
        await relay(a, b);
        await waitUntil(() => names(b.store).includes('Work'));
        await tags(b.store).save({ id: w.id, name: 'Job', filter: { symbol: '⚙', wallpaper: 'plain' } });
        await relay(b, a);
        await waitUntil(() => tags(a.store).record(w.id)?.name === 'Job');
        expect(tags(a.store).record(w.id)!.filter.wallpaper).toBe('plain');
        const pic = 'image shared:ann@another.im/picture.0123456789abcdef/' + 'ab'.repeat(32) + '#' + '0'.repeat(88);
        await tags(a.store).save({ id: w.id, name: 'Job', filter: { symbol: '⚙', wallpaper: pic } });
        await relay(a, b);
        await waitUntil(() => tags(b.store).record(w.id)?.filter.wallpaper === pic);
        // Turned off on b alone: a's switch is a's.
        await tags(b.store).setEnabled(false);
        await relay(b, a);
        await new Promise((r) => setTimeout(r, 50));
        expect(tags(a.store).enabled).toBe(true);
        await tags(a.store).remove(w.id);
        await relay(a, b);
        await waitUntil(() => !names(b.store).includes('Job'));
        await a.backend.stop();
        await b.backend.stop();
    });

    it('two devices with different orders write the same text: no write answers a write (r140rc3 review)', async () => {
        const a = await world();
        const b = await world();
        await tags(a.store).setEnabled(true);
        await tags(b.store).setEnabled(true);
        const wa = await tags(a.store).save({ name: 'Work', filter: { symbol: '⚙' } });
        const wb = await tags(b.store).save({ name: 'Home', filter: { symbol: '⌂' } });
        await relay(a, b);
        await waitUntil(() => !!tags(b.store).record(wa.id));
        await relay(b, a);
        await waitUntil(() => !!tags(a.store).record(wb.id));
        const text = (x: { store: Store }) => syncStore(x.store).get(ACC, WORKSPACES_KEY)?.value;
        await waitUntil(() => text(a) === text(b));
        // Each keeps its own order, its own workspace before the other's.
        expect(names(a.store).indexOf('Work')).toBeLessThan(names(a.store).indexOf('Home'));
        expect(names(b.store).indexOf('Home')).toBeLessThan(names(b.store).indexOf('Work'));
        const put = [vi.spyOn(syncStore(a.store), 'put'), vi.spyOn(syncStore(b.store), 'put')];
        await relay(a, b);
        await relay(b, a);
        await new Promise((r) => setTimeout(r, 50));
        expect(put[0]).not.toHaveBeenCalled();
        expect(put[1]).not.toHaveBeenCalled();
        await a.backend.stop();
        await b.backend.stop();
    });

    it("a device whose switch was never set stays off when another device's workspace arrives (r140rc3 review)", async () => {
        const desk = await world();
        await tags(desk.store).setEnabled(true);
        const w = await tags(desk.store).save({ name: 'Work', filter: { symbol: '⚙' } });
        const phone = await world();
        expect(tags(phone.store).enabled).toBe(false);
        await relay(desk, phone);
        await waitUntil(() => !!tags(phone.store).record(w.id));
        expect(tags(phone.store).enabled).toBe(false);
        expect(workspaces(phone.store).current).toBeNull();
        await desk.backend.stop();
        await phone.backend.stop();
    });

    it("a phone with workspaces on shows the synced ones; with them off it keeps them, shows none, and deletes none", async () => {
        const desk = await world();
        await tags(desk.store).setEnabled(true);
        const w = await tags(desk.store).save({ name: 'Work', filter: { symbol: '⚙' } });
        const on = await world();
        await tags(on.store).setEnabled(true);
        await relay(desk, on);
        await waitUntil(() => workspaces(on.store).tiles.some((x) => x.id === w.id));
        const off = await world();
        await tags(off.store).setEnabled(false);
        await relay(desk, off);
        await waitUntil(() => !!tags(off.store).record(w.id));
        expect(workspaces(off.store).enabled).toBe(false);
        expect(workspaces(off.store).current).toBeNull();
        // What it writes back still holds the record, and no removal of it.
        await new Promise((r) => setTimeout(r, 50));
        const back = parseWorkspaces(syncStore(off.store).get(ACC, WORKSPACES_KEY)!.value)!;
        expect(back.workspaces.some((x) => x.id === w.id)).toBe(true);
        expect(back.removed.some((r) => r.id === w.id)).toBe(false);
        for (const x of [desk, on, off]) await x.backend.stop();
    });
});
