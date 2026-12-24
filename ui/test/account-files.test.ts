import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsState } from '../src/state/accounts.js';
import { AccountFiles, accountFiles, PENDING } from '../src/state/account-files.js';
import { Attachments, CACHE, cacheOf, PLAIN_CACHE } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import '../src/state/shelf-hooks.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { seededStore } from './seeded-store.js';

/*
 * What a logged-out account leaves readable outside the store
 * (state/account-files.ts): its own caches, and of what every account
 * shares the files only its messages name; a second try at the next start.
 */

const ANN = 'ann@another.im';
const BOB = 'bob@example.org';
const MINE = 'https://up.another.im/1/mine.jpg';
const BOTH = 'https://up.another.im/2/both.jpg';

/** Cache Storage in memory; `stuck`: nothing is deleted. */
function fakeCaches() {
    const all = new Map<string, Map<string, string>>();
    const state = { stuck: false };
    const open = async (name: string) => {
        if (!all.has(name)) all.set(name, new Map());
        const c = all.get(name)!;
        return {
            match: async (url: string) => (c.has(url) ? new Response(c.get(url)) : undefined),
            put: async (url: string, r: Response) => void c.set(url, await r.text()),
            delete: async (url: string) => {
                if (state.stuck) throw new Error('in use');
                return c.delete(url);
            },
        };
    };
    vi.stubGlobal('caches', {
        open,
        keys: async () => [...all.keys()],
        delete: async (name: string) => {
            if (state.stuck) throw new Error('in use');
            return all.delete(name);
        },
    });
    const put = (name: string, url: string) => all.set(name, (all.get(name) ?? new Map<string, string>()).set(url, 'x'));
    return { all, state, put, has: (name: string, url: string) => all.get(name)?.has(url) === true };
}

let c: ReturnType<typeof fakeCaches>;
beforeEach(() => (c = fakeCaches()));
afterEach(() => vi.unstubAllGlobals());

const row = (chat: string, ts: number, a: Record<string, unknown>) => ({
    chat_jid: chat,
    timestamp: ts,
    is_outgoing: false,
    content: { type: 'media', attachments: [{ url: '', path: '', type: 'image', name: 'x.jpg', size: 1, mime: 'image/jpeg', thumb: '', ...a }] },
});

/** Two accounts here, the files their messages name, and the shell's `forget`. */
async function setup(opts: { shell?: boolean; pending?: string; media?: Record<string, unknown[] | Error> } = {}) {
    const { transport, backend } = await fakeBackend();
    const forget = vi.fn(async (_acc: string, _paths: readonly string[], _all: boolean): Promise<string[]> => []);
    if (opts.shell) {
        Object.defineProperty(backend, 'hostUploads', { value: true });
        Object.defineProperty(backend, 'files', { value: { forget } });
    }
    const store = new Store(backend);
    let here = [ANN, BOB];
    const settings = new Map<string, string>([[PENDING, opts.pending ?? '']]);
    vi.spyOn(store.api, 'accountList').mockImplementation(async () => [...here]);
    vi.spyOn(store.api, 'settingGet').mockImplementation(async (k) => settings.get(k) ?? '');
    vi.spyOn(store.api, 'settingSet').mockImplementation((k, v) => void settings.set(k, v));
    const removed = vi.spyOn(store.api, 'accountRemove').mockImplementation((acc) => void (here = here.filter((a) => a !== acc)));
    const uncached = vi.spyOn(store.api, 'fileUncache').mockImplementation(() => undefined);
    const media: Record<string, unknown[] | Error> = {
        [ANN]: [
            row('mira@h', 9, { url: MINE, path: '/data/outbox/mine.jpg', downloaded: 1, localpath: '/data/outbox/mine.jpg' }),
            row('mira@h', 8, { url: BOTH, downloaded: 1, localpath: '/data/attachments/both.jpg' }),
        ],
        [BOB]: [row('pond@muc.h?join', 7, { url: BOTH, downloaded: 1, localpath: '/data/attachments/both.jpg' })],
        ...opts.media,
    };
    const asked = vi.spyOn(store.api.wire.message, 'media').mockImplementation((async (a: { acc: string }) => {
        const m = media[a.acc]!;
        if (m instanceof Error) throw m;
        return m;
    }) as never);
    return { transport: transport as FakeTransport, store, forget, removed, uncached, asked, settings, here: () => here, setHere: (l: string[]) => (here = l) };
}

const settle = async () => {
    for (let i = 0; i < 40; i++) await flush();
};

describe('a log out', () => {
    it("deletes the account's cached files, encrypted or kept decrypted, and leaves another account's", async () => {
        const { store, removed } = await setup();
        for (const kind of [CACHE, PLAIN_CACHE]) for (const acc of [ANN, BOB]) c.put(cacheOf(kind, acc), BOTH);
        new AccountsState(store).logOut(ANN);
        await settle();
        expect(removed).toHaveBeenCalledWith(ANN);
        for (const kind of [CACHE, PLAIN_CACHE]) {
            expect(c.all.has(cacheOf(kind, ANN))).toBe(false);
            expect(c.has(cacheOf(kind, BOB), BOTH)).toBe(true);
        }
    });

    it('takes of what every account shares only what no other account names: the cache of before, the copies of sent files, the downloads', async () => {
        const { store, forget, uncached, settings } = await setup({ shell: true });
        for (const url of [MINE, BOTH, 'https://up.h/nobody.jpg']) c.put(CACHE, url);
        new AccountsState(store).logOut(ANN);
        await settle();
        expect([...c.all.get(CACHE)!.keys()]).toEqual([BOTH, 'https://up.h/nobody.jpg']);
        expect(forget.mock.calls).toEqual([[ANN, ['/data/outbox/mine.jpg'], false]]);
        // libtacky's own copies while the account can still be asked, and again by one that is here.
        expect(uncached.mock.calls).toEqual([[ANN, MINE], [BOB, MINE]]);
        expect(settings.get(PENDING)).toBe('');
    });

    it('with no account left, deletes all of it', async () => {
        const { store, forget, setHere } = await setup({ shell: true });
        setHere([ANN]);
        for (const url of [MINE, 'https://up.h/nobody.jpg']) c.put(CACHE, url);
        c.put(cacheOf(CACHE, 'gone@long.ago'), MINE);
        new AccountsState(store).logOut(ANN);
        await settle();
        expect([...c.all.keys()]).toEqual([]);
        expect(forget.mock.calls.at(-1)).toEqual([ANN, ['/data/outbox/mine.jpg', '/data/attachments/both.jpg'], true]);
    });

    it('keeps what is shared while another account cannot say what it uses, and takes it at a later start', async () => {
        const { store, forget, settings, asked } = await setup({ shell: true, media: { [BOB]: new Error('locked') } });
        c.put(CACHE, MINE);
        new AccountsState(store).logOut(ANN);
        await settle();
        expect(c.has(CACHE, MINE)).toBe(true);
        expect(forget.mock.calls).toEqual([[ANN, [], false]]);
        expect(JSON.parse(settings.get(PENDING)!)[ANN].paths).toContain('/data/outbox/mine.jpg');
        asked.mockImplementation((async () => []) as never);
        await accountFiles(store).sweep();
        expect(c.has(CACHE, MINE)).toBe(false);
        expect(forget.mock.calls.at(-1)![1]).toContain('/data/outbox/mine.jpg');
        expect(settings.get(PENDING)).toBe('');
    });

    it('is not held up by a file that cannot go: the account is removed, and the next start tries again', async () => {
        const { store, forget, settings, removed } = await setup({ shell: true });
        c.put(cacheOf(CACHE, ANN), MINE);
        c.state.stuck = true;
        forget.mockImplementation(async (_acc, paths) => [...paths]);
        new AccountsState(store).logOut(ANN);
        await settle();
        expect(removed).toHaveBeenCalledTimes(1);
        expect(c.has(cacheOf(CACHE, ANN), MINE)).toBe(true);
        expect(settings.get(PENDING)).toContain('/data/outbox/mine.jpg');
        // The next start: another store over the same settings.
        const again = await setup({ shell: true, pending: settings.get(PENDING)! });
        again.setHere([BOB]);
        c.state.stuck = false;
        await accountFiles(again.store).sweep();
        expect(c.all.has(cacheOf(CACHE, ANN))).toBe(false);
        expect(again.forget.mock.calls).toEqual([[ANN, ['/data/outbox/mine.jpg'], false]]);
        expect(again.settings.get(PENDING)).toBe('');
    });

    it('goes on when the messages do not answer', async () => {
        vi.useFakeTimers();
        try {
            const { store, removed, asked } = await setup();
            asked.mockReturnValue(new Promise(() => undefined) as never);
            new AccountsState(store).logOut(ANN);
            await vi.advanceTimersByTimeAsync(9_000);
            expect(removed).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1_500);
            expect(removed).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('deletes nothing of an account signed in again before the next start', async () => {
        const left = JSON.stringify({ [ANN]: { urls: [MINE], held: [], paths: ['/data/outbox/mine.jpg'], apps: [] } });
        const { store, forget, settings } = await setup({ shell: true, pending: left });
        c.put(cacheOf(CACHE, ANN), MINE);
        await accountFiles(store).sweep();
        expect(c.has(cacheOf(CACHE, ANN), MINE)).toBe(true);
        expect(forget).not.toHaveBeenCalled();
        expect(settings.get(PENDING)).toBe('');
    });

    it('under way in the main window is not undone by a window opened beside it, which sweeps nothing', async () => {
        const sweep = vi.spyOn(AccountFiles.prototype, 'sweep').mockResolvedValue(undefined);
        for (const [search, sweeps] of [['?window=2&acc=bob%40example.org', 0], ['', 1]] as const) {
            vi.stubGlobal('location', { search, pathname: '/', href: `http://localhost/${search}` });
            sweep.mockClear();
            await seededStore({ [ANN]: [] });
            expect(sweep).toHaveBeenCalledTimes(sweeps);
        }
        sweep.mockRestore();
    });

    it('of another window is heard here: nothing more is kept for the account until it is added again', async () => {
        const { store, transport } = await setup();
        accountFiles(store);
        const keep = vi.spyOn(store, 'keepFilesOf');
        transport.event('account', 'Removed', { acc: ANN });
        transport.event('account', 'Added', { acc: ANN });
        expect(keep.mock.calls).toEqual([[ANN, false], [ANN, true]]);
    });

    it('is Log out and a removal alone: a disconnect, Disable or Enable deletes nothing', async () => {
        const { store, forget, asked } = await setup({ shell: true });
        c.put(cacheOf(CACHE, ANN), MINE);
        const a = new AccountsState(store);
        a.disconnect(ANN);
        a.disable(ANN);
        a.enable(ANN);
        await settle();
        expect(c.has(cacheOf(CACHE, ANN), MINE)).toBe(true);
        expect(forget).not.toHaveBeenCalled();
        expect(asked).not.toHaveBeenCalled();
    });
});

describe('the attachment caches', () => {
    const make = (acc: { now: string }) => {
        const a = new Attachments({ fileThumbnail: async () => null } as never, () => undefined);
        a.useAccount(() => acc.now);
        return a;
    };

    it('are one per account; a file another account has here is taken over, not fetched again', async () => {
        const acc = { now: ANN };
        const a = make(acc);
        c.put(cacheOf(CACHE, BOB), BOTH);
        c.put(CACHE, MINE);
        await expect(a.bytes(BOTH)).resolves.toEqual(new TextEncoder().encode('x'));
        await expect(a.bytes(MINE)).resolves.toEqual(new TextEncoder().encode('x'));
        expect([...c.all.get(cacheOf(CACHE, ANN))!.keys()]).toEqual([BOTH, MINE]);
        expect(c.has(cacheOf(CACHE, BOB), BOTH)).toBe(true);
    });

    it("hold an upload under the account it went up from, whichever is in front when it ends", async () => {
        const acc = { now: BOB };
        const a = make(acc);
        await a.adopt(ANN, MINE, new Blob(['x'], { type: 'application/pdf' }), new TextEncoder().encode('x').buffer as ArrayBuffer);
        expect(c.has(cacheOf(CACHE, ANN), MINE)).toBe(true);
        expect(c.has(cacheOf(CACHE, BOB), MINE)).toBe(false);
    });

    it('keep nothing that comes in after the account was logged out', async () => {
        const acc = { now: ANN };
        const a = make(acc);
        a.forgetAccount(ANN);
        await a.adopt(ANN, MINE, new Blob(['x'], { type: 'application/pdf' }), new TextEncoder().encode('x').buffer as ArrayBuffer);
        expect(c.has(cacheOf(CACHE, ANN), MINE)).toBe(false);
        a.forgetAccount(ANN, true);
        await a.forget(MINE).catch(() => undefined);
        await a.adopt(ANN, MINE, new Blob(['x'], { type: 'application/pdf' }), new TextEncoder().encode('x').buffer as ArrayBuffer);
        expect(c.has(cacheOf(CACHE, ANN), MINE)).toBe(true);
    });
});
