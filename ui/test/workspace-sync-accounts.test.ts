// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { markGuestAccount } from '../src/state/guest-link.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { parseWorkspaces, tags, WINDOWS, WORKSPACES_KEY } from '../src/state/tags.js';
import { mockPageWindows, usePageWindows } from '../src/state/windows.js';
import { MIRROR } from '../src/state/workspace-pins.js';
import { workspaces } from '../src/state/workspaces.js';
import { workspaceSync, WORKSPACE_SYNC } from '../src/state/workspace-sync.js';
import '../src/views/workspace-sync-prompt.js';
import { GUARD_MS } from '../src/views/modal-layer.js';
import { waitUntil } from './timing.js';

/*
 * Which accounts the workspaces sync with (issue #328, state/workspace-sync.ts):
 * the switch, and the question about an account added to others. A device is a
 * mock backend with a sync store of its own per account; `carry` takes an
 * account's entries to another device, as its node does.
 */

const A = 'ann@another.im';
const B = 'bob@work.example';
const C = 'eve@third.example';
const REAL = { ...MIRROR };
const running: Backend[] = [];

beforeEach(() => void Object.assign(MIRROR, { still: 60, settle: 10, retry: 30 }));
afterEach(async () => {
    document.body.replaceChildren();
    usePageWindows(null);
    markGuestAccount(B, false);
    await rest(100);
    for (const b of running.splice(0)) await b.stop();
    Object.assign(MIRROR, REAL);
    localStorage.clear();
    vi.restoreAllMocks();
});

const rest = (ms = 80) => new Promise((r) => setTimeout(r, ms));
interface Entry {
    key: string;
    value: string;
    deleted: boolean;
}

async function start(accounts: string[], settings: Record<string, string> = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts }), { timeoutMs: 4000 });
    running.push(backend);
    await backend.start();
    for (const acc of [A, B, C]) await backend.request('mock', 'syncHold', { acc });
    for (const [key, value] of Object.entries(settings)) await backend.request('setting', 'set', { key, value });
    return open(backend);
}

/** A page on `backend`: the first, or the next start over the same store. */
async function open(backend: Backend) {
    const store = new Store(backend);
    await store.begin();
    const share = workspaceSync(store);
    await waitUntil(() => tags(store).loaded && share.known && store.state.accountsKnown);
    const synced = async (acc: string) => {
        await backend.request('mock', 'syncSynced', { acc });
        await waitUntil(() => syncStore(store).synced(acc));
        await rest();
    };
    return {
        backend,
        store,
        share,
        synced,
        add: async (acc: string) => {
            store.api.wire.account.add({ acc, password: 'x' });
            await waitUntil(() => store.state.accounts.includes(acc));
            await synced(acc);
        },
        names: () => tags(store).list.map((w) => w.name),
        dump: async (acc: string) => (await backend.request('mock', 'syncDump', { acc })) as unknown as Entry[],
        list: async (acc: string) => {
            const e = ((await backend.request('mock', 'syncDump', { acc })) as unknown as Entry[]).find((x) => x.key === WORKSPACES_KEY);
            return e ? parseWorkspaces(e.value)!.workspaces.map((w) => w.name) : null;
        },
        kept: async () => JSON.parse((await backend.request<string>('setting', 'get', { key: WORKSPACE_SYNC })) || 'null') as unknown,
    };
}
type Device = Awaited<ReturnType<typeof start>>;

async function carry(from: Device, to: Device, acc: string) {
    await to.backend.request('mock', 'syncMerge', { acc, entries: (await from.dump(acc)) as never });
    await rest();
}

const work = (d: Device, name = 'Night shift') => tags(d.store).save({ name, filter: { chats: ['secret@ann.example'], symbol: '⚙' } });

/** A's device with a workspace, B just added. */
async function added(): Promise<Device> {
    const d = await start([A]);
    await d.synced(A);
    await work(d);
    await d.add(B);
    return d;
}

describe('two devices of B', () => {
    it("what A has here does not get to B's other device before the answer", async () => {
        const one = await added();
        const two = await start([B]);
        await two.synced(B);
        await carry(one, two, B);
        expect(two.names()).toEqual(['Chats']);
        expect(JSON.stringify(await one.dump(B))).not.toMatch(/ann|Night/);
        expect(await one.list(A)).toContain('Night shift');
    });

    it("answered Don't sync: neither way, whatever changes here or there", async () => {
        const one = await added();
        one.share.set(B, false);
        const two = await start([B]);
        await two.synced(B);
        await work(two, 'Bakery');
        await carry(two, one, B);
        await work(one, 'Another one');
        await carry(one, two, B);
        expect(two.names()).toEqual(['Chats', 'Bakery']);
        expect(one.names()).toEqual(['Chats', 'Night shift', 'Another one']);
        expect(await one.list(A)).not.toContain('Bakery');
    });

    it('answered Sync: one list on both', async () => {
        const one = await added();
        const two = await start([B]);
        await two.synced(B);
        await work(two, 'Bakery');
        await carry(two, one, B);
        expect(one.names()).not.toContain('Bakery');
        one.share.set(B, true);
        await rest();
        await carry(one, two, B);
        expect(one.names().sort()).toEqual(['Bakery', 'Chats', 'Night shift']);
        expect(two.names().sort()).toEqual(['Bakery', 'Chats', 'Night shift']);
    });
});

describe('the switch', () => {
    it('off, the list is neither written nor read and nothing is taken away; on again, it is merged', async () => {
        const d = await start([A, B]);
        await d.synced(A);
        await d.synced(B);
        await work(d);
        await vi.waitFor(async () => expect(await d.list(B)).toContain('Night shift'));
        d.share.set(B, false);
        await rest();
        expect(await d.list(B)).toContain('Night shift');
        expect(d.names()).toContain('Night shift');
        await work(d, 'Later one');
        const theirs = JSON.stringify({ workspaces: [{ id: 'tb', name: 'Bakery', filter: { symbol: 'B' }, ts: Date.now() * 1000 }], removed: [], gone: [] });
        await d.backend.request('mock', 'syncRemote', { acc: B, key: WORKSPACES_KEY, value: theirs });
        await rest();
        expect(await d.list(B)).toEqual(['Bakery']);
        expect(await d.list(A)).toEqual(expect.arrayContaining(['Night shift', 'Later one']));
        expect(d.names()).not.toContain('Bakery');
        d.share.set(B, true);
        await rest();
        expect(d.names().sort()).toEqual(['Bakery', 'Chats', 'Later one', 'Night shift']);
        expect((await d.list(B))!.sort()).toEqual(['Bakery', 'Chats', 'Later one', 'Night shift']);
        expect((await d.list(A))!.sort()).toEqual(['Bakery', 'Chats', 'Later one', 'Night shift']);
    });

    it("a pin of the account left out stays an entry in its own store, and its pins of removed workspaces are not swept there", async () => {
        const old = { workspaces: [], removed: [{ id: 'told', ts: (Date.now() - 40 * 86400_000) * 1000 }], gone: [] };
        const d = await start([A, B], { [WINDOWS]: JSON.stringify({ value: old, undocked: {} }), [WORKSPACE_SYNC]: JSON.stringify({ [A]: true, [B]: false }) });
        for (const acc of [A, B]) await d.backend.request('mock', 'syncRemote', { acc, key: 'wspin/told/x@y.example', value: '{"weight":1024}' });
        await d.synced(A);
        await d.synced(B);
        const pins = async (acc: string) => (await d.dump(acc)).filter((e) => !e.deleted && e.key.startsWith('wspin/')).map((e) => e.key);
        await vi.waitFor(async () => expect(await pins(A)).toEqual([]));
        expect(await pins(B)).toEqual(['wspin/told/x@y.example']);
        const ws = workspaces(d.store);
        await ws.pin(ws.list[0]!, B, 'mate@work.example', true);
        await rest();
        expect(await pins(B)).toContain(`wspin/${ws.list[0]!.id}/mate@work.example`);
        expect(await d.list(B)).toBeNull();
    });

    it('is offered with a second account, or for one left out', async () => {
        const d = await start([A]);
        await d.synced(A);
        expect(d.share.offered(A)).toBe(false);
        await d.add(B);
        expect(d.share.offered(A) && d.share.offered(B)).toBe(true);
        d.share.set(A, false);
        d.store.api.accountRemove(B);
        await waitUntil(() => !d.store.state.accounts.includes(B));
        expect(d.share.offered(A)).toBe(true);
    });
});

describe('who is asked about', () => {
    it('the accounts there at the update keep syncing, none asked about', async () => {
        const d = await start([A, B], { [WINDOWS]: JSON.stringify({ value: { workspaces: [{ id: 't1', name: 'Work', filter: { symbol: 'W' }, ts: 5 }] }, undocked: {} }) });
        await d.synced(A);
        await d.synced(B);
        expect(d.share.asking).toBe('');
        expect(await d.list(A)).toContain('Work');
        expect(await d.list(B)).toContain('Work');
        expect(await d.kept()).toEqual({ [A]: true, [B]: true });
    });

    it("an installation's first account, and one added while there is nothing of the user's: not asked, and synced", async () => {
        const d = await start([]);
        expect(await d.kept()).toEqual({});
        await d.add(A);
        await d.add(B);
        expect(d.share.asking).toBe('');
        expect(d.share.on(A) && d.share.on(B)).toBe(true);
        expect(await d.list(B)).toEqual(['Chats']);
    });

    it("added before the first one's list was read: it waits, and is asked about when that brings workspaces", async () => {
        const d = await start([]);
        d.store.api.wire.account.add({ acc: A, password: 'x' });
        await waitUntil(() => d.store.state.accounts.includes(A));
        d.share.set(A, true);
        await d.add(B);
        expect(d.share.on(B)).toBe(false);
        expect(await d.list(B)).toBeNull();
        await d.backend.request('mock', 'syncRemote', { acc: A, key: WORKSPACES_KEY, value: JSON.stringify({ workspaces: [{ id: 't1', name: 'Work', filter: { symbol: 'W' }, ts: 5 }] }) });
        await rest();
        expect(await d.list(B)).toBeNull();
        await d.synced(A);
        expect(d.share.asking).toBe(B);
        expect(await d.list(B)).toBeNull();
    });

    it('two added: one question after the other', async () => {
        const d = await added();
        await d.add(C);
        expect(d.share.asking).toBe(B);
        d.share.set(B, true);
        await rest();
        expect(d.share.asking).toBe(C);
        expect(await d.list(C)).toBeNull();
        d.share.set(C, false);
        await rest();
        expect(d.share.asking).toBe('');
    });

    it('a pinned chat alone is reason to ask: its address is in the list', async () => {
        const d = await start([A]);
        await d.synced(A);
        const ws = workspaces(d.store);
        await ws.pin(ws.list[0]!, A, 'secret@ann.example', true);
        await d.add(B);
        await rest(200);
        expect(d.share.asking).toBe(B);
        expect(JSON.stringify(await d.dump(B))).not.toContain('secret@ann.example');
    });

    it('left open: not synced, not asked again in this run, asked at the next start', async () => {
        const d = await added();
        d.share.later(B);
        await work(d, 'More');
        await rest();
        expect(d.share.asking).toBe('');
        expect(await d.list(B)).toBeNull();
        const next = await open(d.backend);
        await next.synced(A);
        await next.synced(B);
        expect(next.share.asking).toBe(B);
        expect(await next.list(B)).toBeNull();
    });

    it('a guest is neither asked about nor synced with', async () => {
        markGuestAccount(B, true);
        const d = await added();
        expect(d.share.asking).toBe('');
        expect(await d.list(B)).toBeNull();
        expect(d.share.offered(A)).toBe(false);
    });

    it('the main window alone asks; the others follow its answer', async () => {
        const d = await added();
        usePageWindows(mockPageWindows(), { number: 2, acc: B });
        const second = await open(d.backend);
        await second.synced(B);
        expect(second.share.asking).toBe('');
        await work(second, 'From the second');
        await rest();
        expect(await d.list(B)).toBeNull();
        usePageWindows(null);
        d.share.set(B, true);
        await waitUntil(() => second.share.on(B));
    });
});

describe('the answer goes with the account', () => {
    it('logged out and signed in again, it is asked about again', async () => {
        const d = await added();
        d.share.set(B, false);
        await rest();
        d.store.api.accountRemove(B);
        await waitUntil(() => !d.store.state.accounts.includes(B));
        await rest();
        expect(await d.kept()).toEqual({ [A]: true });
        await d.add(B);
        expect(d.share.asking).toBe(B);
    });

    it('the last one logged out, the next to sign in is asked about: the workspaces are still here', async () => {
        const d = await start([A]);
        await d.synced(A);
        await work(d);
        d.store.api.accountRemove(A);
        await waitUntil(() => !d.store.state.accounts.length);
        await d.add(B);
        expect(d.share.asking).toBe(B);
        expect(d.share.offered(B)).toBe(true);
        expect(await d.list(B)).toBeNull();
    });

    it('Start over forgets them all', async () => {
        const d = await added();
        d.share.set(B, true);
        await d.backend.request('mock', 'emit', { module: 'storage', name: 'Destroyed', args: {} });
        expect(d.share.on(A) || d.share.on(B)).toBe(false);
    });
});

describe('a restored backup', () => {
    /** The mock's import: the settings replaced by the backup's, then told. */
    async function restore(d: Device, accounts: string[], settings: Record<string, string>) {
        for (const acc of accounts) d.store.api.wire.account.add({ acc, password: 'x' });
        for (const key of [WINDOWS, WORKSPACE_SYNC]) await d.backend.request('setting', 'set', { key, value: settings[key] ?? '' });
        await d.backend.request('mock', 'emit', { module: 'storage', name: 'Imported', args: { accounts } });
        await waitUntil(() => d.share.known && accounts.every((a) => d.store.state.accounts.includes(a)));
        for (const acc of accounts) await d.synced(acc);
    }
    const windows = JSON.stringify({ value: { workspaces: [{ id: 't1', name: 'Work', filter: { symbol: 'W' }, ts: 5 }] }, undocked: {} });

    it('of a version before: its first account syncs, the others are asked about', async () => {
        const d = await start([]);
        await restore(d, [A, B], { [WINDOWS]: windows });
        expect(d.names()).toContain('Work');
        expect(d.share.on(A)).toBe(true);
        expect(d.share.asking).toBe(B);
        expect(await d.list(B)).toBeNull();
    });

    it('with answers in it: those stand', async () => {
        const d = await start([]);
        await restore(d, [A, B], { [WINDOWS]: windows, [WORKSPACE_SYNC]: JSON.stringify({ [A]: true, [B]: false }) });
        expect(d.share.asking).toBe('');
        expect(d.share.on(B)).toBe(false);
        expect(await d.list(B)).toBeNull();
    });
});

describe('the question', () => {
    async function prompt(d: Device, hold = false) {
        const el = document.createElement('aim-workspace-sync-prompt');
        el.store = d.store;
        el.hold = hold;
        document.body.append(el);
        await el.updateComplete;
        const sheet = () => el.shadowRoot!.querySelector('aim-sheet');
        return { el, sheet, press: (cls: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(`button.${cls}`)!.click() };
    }

    it('names the account; Sync, Don’t sync and the close are the three ways out', async () => {
        for (const [act, on, asks] of [['sync', true, false], ['dont-sync', false, false], ['', false, true]] as const) {
            const d = await added();
            const p = await prompt(d);
            expect(p.sheet()!.getAttribute('heading')).toBe('Sync workspaces with this account?');
            expect(p.sheet()!.querySelector('p')!.textContent).toContain(B);
            await rest(GUARD_MS + 50);
            if (act) p.press(act);
            else p.sheet()!.dispatchEvent(new CustomEvent('close'));
            await p.el.updateComplete;
            expect(p.sheet()).toBeNull();
            expect(d.share.on(B)).toBe(on);
            expect(B in ((await d.kept()) as object)).toBe(!asks);
        }
    });

    it('waits for the sign-in and for what is open, and stays under what comes later', async () => {
        const d = await added();
        const p = await prompt(d, true);
        expect(p.sheet()).toBeNull();
        d.store.ui.open('contacts', {});
        p.el.hold = false;
        await p.el.updateComplete;
        expect(p.sheet()).toBeNull();
        d.store.ui.closeAll();
        await p.el.updateComplete;
        expect(p.sheet()).not.toBeNull();
        d.store.ui.open('contacts', {});
        await p.el.updateComplete;
        expect(p.sheet()).not.toBeNull();
    });
});
