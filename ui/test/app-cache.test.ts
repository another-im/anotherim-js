// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { attachment, media } from '../src/protocol/mock/fixtures.js';
import { AppCache, KEY, appCache, cardName, claimedHash, memoryFiles, savedName, } from '../src/state/app-cache.js';
import { accountFiles } from '../src/state/account-files.js';
import { apps } from '../src/state/apps.js';
import { memoryShelfCache, sha256Hex, type ShelfTransfer } from '../src/state/synced-shelf.js';
import type { AppHostLink, AppHostSpec } from '../src/state/apphost-link.js';
import { WebxdcHost } from '../src/state/webxdc.js';
import { appCards, cardKey } from '../src/state/webxdc-cards.js';
import { keyOf } from '../src/protocol/message-key.js';
import { Store } from '../src/state/store.js';
import '../src/views/rows/webxdc-card.js';
import type { AimWebxdcCard } from '../src/views/rows/webxdc-card.js';
import { waitUntil } from './timing.js';
import { xdcSwitch } from '../src/state/webxdc-switch.js';

beforeEach(() => xdcSwitch.set(true));

/* One copy of an app for the whole application (docs/webxdc.md "One copy per app"). */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const CHESS = new TextEncoder().encode('PK chess, some archive of it');

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    appCards.clear();
});

const text = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);

function settings() {
    const kept = new Map<string, string>();
    return { kept, read: async (k: string) => kept.get(k) ?? '', set: (k: string, v: string) => void kept.set(k, v) };
}

describe('the cache', () => {
    it('keeps an archive once, by its content, for every chat and account, and finds it by a claimed hash', async () => {
        const held = new Map<string, Uint8Array>();
        const c = new AppCache(memoryFiles(held), settings());
        const sha = await c.put('a@x', CHESS, ['one']);
        expect(sha).toBe(await sha256Hex(CHESS));
        await c.put('b@x', CHESS, ['two']);
        // The index and the one archive.
        expect(held.size).toBe(2);
        expect(text(await c.find('b@x', ['one']))).toBe(text(CHESS));
        expect(text(await c.find('c@x', ['three'], sha))).toBe(text(CHESS));
        expect(await c.find('c@x', ['four'], 'f'.repeat(64))).toBeNull();
        // A hash that found it once is a name from then on.
        expect(await c.has(['three'])).toBe(true);
    });

    it('lies on disk sealed: neither the archive, its hash nor who has it can be read there', async () => {
        const held = new Map<string, Uint8Array>();
        const s = settings();
        const c = new AppCache(memoryFiles(held), s);
        const sha = await c.put('a@x', CHESS, [cardName('a@x', 'secret@chat', 'app', 'm1')]);
        const all = [...held].map(([k, v]) => k + new TextDecoder('latin1').decode(v)).join('\n');
        for (const told of ['chess', sha, 'secret@chat']) expect(all).not.toContain(told);
        // Another run of the app reads it with the key from the backend's store.
        expect(text(await new AppCache(memoryFiles(held), s).find('a@x', [], sha))).toBe(text(CHESS));
        // Without that key it is nothing, and goes.
        s.kept.set(KEY, btoa('x'.repeat(32)));
        expect(await new AppCache(memoryFiles(held), s).find('a@x', [], sha)).toBeNull();
        expect(held.size).toBe(0);
    });

    it('never hands out bytes that do not hash to what was asked', async () => {
        const held = new Map<string, Uint8Array>();
        const c = new AppCache(memoryFiles(held), settings());
        const sha = await c.put('a@x', CHESS, ['one']);
        const file = [...held.keys()].find((k) => k !== 'index')!;
        held.get(file)![20]! ^= 1;
        expect(await c.find('a@x', ['one'], sha)).toBeNull();
        expect(held.has(file)).toBe(false);
    });

    it('an account gone takes its archives, one another account refers to stays', async () => {
        const held = new Map<string, Uint8Array>();
        const c = new AppCache(memoryFiles(held), settings());
        const other = new TextEncoder().encode('another app');
        await c.put('a@x', CHESS, ['one']);
        await c.put('b@x', CHESS, ['two']);
        await c.put('a@x', other, ['three']);
        expect(await c.forget('a@x')).toBe(true);
        expect(text(await c.find('b@x', ['two']))).toBe(text(CHESS));
        expect(await c.find('b@x', ['three'], await sha256Hex(other))).toBeNull();
        // The last message that had it retracted: gone too.
        await c.forget('b@x', ['two']);
        expect(held.size).toBe(1);
    });

    it('an account logged out leaves nothing: found with no name of its own, or still coming in as it goes', async () => {
        const held = new Map<string, Uint8Array>();
        const c = new AppCache(memoryFiles(held), settings());
        const sha = await c.put('a@x', CHESS, ['one']);
        await c.forget('a@x', ['one']);
        expect(held.size).toBe(1);
        await c.put('a@x', CHESS, []);
        await c.forget('a@x');
        expect(held.size).toBe(1);
        // Fetched for it as it left.
        await c.put('a@x', CHESS, ['late']);
        expect(await c.find('a@x', [], sha)).toBeNull();
        expect(held.size).toBe(1);
        c.welcome('a@x');
        await c.put('a@x', CHESS, ['again']);
        expect(text(await c.find('a@x', ['again']))).toBe(text(CHESS));
    });

    it('a file whose index could not be written does not stay behind, uncounted', async () => {
        const held = new Map<string, Uint8Array>();
        const files = memoryFiles(held);
        const c = new AppCache({ ...files, put: async (n, b) => (n === 'index' ? Promise.reject(new Error('quota')) : files.put(n, b)) }, settings());
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await c.put('a@x', CHESS, ['one']);
        expect(held.size).toBe(0);
    });

    it('stays within its bound, the longest unused going first', async () => {
        let now = 1;
        const held = new Map<string, Uint8Array>();
        const c = new AppCache(memoryFiles(held), settings(), { now: () => now++, max: 25 });
        const app = (s: string) => new TextEncoder().encode(s.repeat(10));
        await c.put('a@x', app('1'), ['1']);
        await c.put('a@x', app('2'), ['2']);
        await c.find('a@x', ['1']);
        await c.put('a@x', app('3'), ['3']);
        expect([await c.has(['1']), await c.has(['2']), await c.has(['3'])]).toEqual([true, false, true]);
    });

    it('reads a claimed hash off the share or a direct file’s address, and nothing else', () => {
        const h = 'a1'.repeat(32);
        const a = (o: object) => attachment({ url: 'https://x/c.xdc', name: 'c.xdc', mime: '', size: 1, ...o });
        expect(claimedHash(a({ sha256: h.toUpperCase() }))).toBe(h);
        expect(claimedHash(a({ url: `p2p:${h}/c.xdc` }))).toBe(h);
        expect(claimedHash(a({ sha256: 'x' }))).toBe('');
        // `hash` is libtacky's name for its own file, not the content's.
        expect(claimedHash(a({ hash: h }))).toBe('');
    });
});

const row = (over: Partial<Message> & { url?: string; sha256?: string }): Message => {
    const { url = 'https://up/chess.xdc', sha256, ...rest } = over;
    return {
        timestamp: 9, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: PAVEL, id: 'm-1', thread: 'chess-1',
        content: media('', [attachment({ url, name: 'chess.xdc', mime: 'application/webxdc+zip', size: CHESS.length, ...(sha256 ? { sha256 } : {}) })]),
        ...rest,
    } as Message;
};

/** The mock, whose libtacky holds only the files whose message id is in `here`; what it was handed, and every fetch of the page. */
async function rig(here: string[] = [], browser = false) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    appCache(store, memoryFiles());
    if (browser) Object.defineProperty(store.backend, 'browser', { configurable: true, get: () => true });
    const handed: string[] = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((mod: string, n: string, args?: Args) => {
        if (mod === 'webxdc' && n === 'describe') {
            if (args?.data) handed.push(atob(String(args.data)));
            else if (args?.path) handed.push('path');
            else if (!here.includes(String(args?.id ?? ''))) return Promise.reject(new Error('webxdc describe: not downloaded (WEBXDC NOT_DOWNLOADED)'));
        }
        return request(mod, n, args);
    }) as typeof backend.request);
    const fetched = vi.spyOn(store, 'attachmentBytes').mockResolvedValue(CHESS);
    const opened: AppHostSpec[] = [];
    const link: AppHostLink = {
        kind: 'android',
        open: async (s) => (opened.push(s), `app-${opened.length}`),
        send: () => undefined,
        close: () => undefined,
        onMessage: () => () => undefined,
        onClosed: () => () => undefined,
    };
    const heard: Array<[string, (a: Record<string, unknown>) => void]> = [];
    const on = vi.spyOn(store.backend, 'on').mockImplementation(((mod: string, name: string, fn: (a: Record<string, unknown>) => void) => (heard.push([`${mod}/${name}`, fn]), () => undefined)) as never);
    const host = new WebxdcHost(store, link);
    on.mockRestore();
    const fire = (ev: string, args: Record<string, unknown>) => heard.filter(([n]) => n === ev).forEach(([, fn]) => fn(args));
    const state = (m: Message, chat = PAVEL, acc = ACC) => appCards.get(cardKey(acc, chat, m.thread!, keyOf(m)))?.state;
    return { store, host, handed, fetched, opened, state, fire };
}

describe('an app had once is had in every chat', () => {
    it('downloaded in one chat, opens in another whose message claims its hash, with no download', async () => {
        const { store, host, handed, fetched, opened, state } = await rig(['m-1']);
        const first = row({});
        await host.describe(ACC, PAVEL, first, first.content!.attachments![0]!);
        const names = [cardName(ACC, PAVEL, 'chess-1', 'm-1')];
        await vi.waitFor(async () => expect(await appCache(store).has(names)).toBe(true));
        expect(fetched).toHaveBeenCalledTimes(1);
        const there = row({ id: 'm-2', thread: 'chess-2', url: 'https://else/where.xdc', sha256: await sha256Hex(CHESS) });
        const a = there.content!.attachments![0]!;
        await host.look(ACC, 'room@muc', there, a);
        expect(state(there, 'room@muc')).toBe('ready');
        await host.open(ACC, 'room@muc', there, a);
        expect(opened).toHaveLength(1);
        expect(handed[0]).toBe(text(CHESS));
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it('one that names no hash waits for its download, and an app nobody has is only looked for', async () => {
        const { host, handed, fetched, state } = await rig();
        const m = row({});
        await host.look(ACC, PAVEL, m, m.content!.attachments![0]!);
        expect(state(m)).toBe('away');
        expect([handed.length, fetched.mock.calls.length]).toEqual([0, 0]);
    });

    it('a saved app sent into a chat is ready there: its own card looks again as it goes in, and downloads nothing', async () => {
        const { store, host, handed, fetched, state } = await rig();
        let sentId = '';
        vi.spyOn(store.api.wire.webxdc, 'send_app').mockImplementation((async () => (sentId = 'chess-9')) as never);
        if (!store.backend.files) Object.defineProperty(store.backend, 'files', { configurable: true, get: () => ({ put: async () => '/x/chess.xdc', scratch: async () => '/x', take: async () => CHESS }) });
        const ours = row({ is_outgoing: true, id: 'own-1', thread: 'chess-9' });
        const el = document.createElement('aim-webxdc-card') as AimWebxdcCard;
        Object.assign(el, { message: ours, attachment: ours.content!.attachments![0], acc: ACC, chat: 'eve@x' });
        el.addEventListener('card-action', (e) => {
            const what = (e as CustomEvent).detail as { action: string };
            if (what.action === 'app-look') void host.look(ACC, 'eve@x', ours, ours.content!.attachments![0]!);
        });
        document.body.append(el);
        // Drawn before the send was answered: not here yet.
        await waitUntil(() => state(ours, 'eve@x') === 'away');
        expect(el.shadowRoot!.querySelector('button.download')).not.toBeNull();
        await apps(store, { cache: memoryShelfCache(), transfer: {} as ShelfTransfer }).sendFile(ACC, 'eve@x', new File([CHESS], 'chess.xdc'));
        expect(sentId).toBe('chess-9');
        await waitUntil(() => !!el.shadowRoot!.querySelector('button.open'));
        expect(el.shadowRoot!.querySelector('button.download')).toBeNull();
        expect(handed.at(-1)).toBe(text(CHESS));
        expect(fetched).not.toHaveBeenCalled();
    });

    it('a browser tab: what one account fetched, another’s chat has by its hash', async () => {
        const { store, host, fetched } = await rig([], true);
        const m = row({});
        await host.describe(ACC, PAVEL, m, m.content!.attachments![0]!);
        await vi.waitFor(async () => expect(await appCache(store).has([cardName(ACC, PAVEL, 'chess-1', 'm-1')])).toBe(true));
        const m2 = row({ id: 'm-5', thread: 'chess-5', sha256: await sha256Hex(CHESS) });
        await host.describe('bob@x', PAVEL, m2, m2.content!.attachments![0]!);
        expect(appCards.get(cardKey('bob@x', PAVEL, 'chess-5', 'm-5'))?.state).toBe('ready');
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it('a saved app this device has is not asked of the server; Save app takes the application’s copy', async () => {
        const { store, fetched } = await rig();
        const cache = appCache(store);
        await cache.put(ACC, CHESS, [cardName(ACC, PAVEL, 'chess-1', 'm-1')]);
        const put = vi.fn(async () => ({ key: 'ab'.repeat(32), iv: 'cd'.repeat(12), parts: ['e'.repeat(64)] }));
        const a = apps(store, { cache: memoryShelfCache(), transfer: { put, get: async () => null, drop: async () => undefined } });
        await a.saveFromMessage(ACC, { url: 'https://up/chess.xdc', name: 'chess.xdc' }, [cardName(ACC, PAVEL, 'chess-1', 'm-1')]);
        expect(fetched).not.toHaveBeenCalled();
        const id = await sha256Hex(CHESS);
        await vi.waitFor(async () => expect(await cache.has([savedName(id)])).toBe(true));
    });

    it('a retracted message lets its app go', async () => {
        const { store, host, state, fire } = await rig(['m-1']);
        const m = row({});
        await host.describe(ACC, PAVEL, m, m.content!.attachments![0]!);
        const name = cardName(ACC, PAVEL, 'chess-1', 'm-1');
        await vi.waitFor(async () => expect(await appCache(store).has([name])).toBe(true));
        fire('message/Retracted', { acc: ACC, jid: PAVEL, id: 'm-1' });
        await vi.waitFor(async () => expect(await appCache(store).has([name])).toBe(false));
        expect(state(m)).toBeUndefined();
    });

    it('a logged-out account’s archives go with its files', async () => {
        const { store } = await rig();
        await appCache(store).put('gone@x', CHESS, ['card|gone@x|c|t|m']);
        await accountFiles(store).after('gone@x');
        await vi.waitFor(async () => expect(await appCache(store).has(['card|gone@x|c|t|m'])).toBe(false));
    });
});
