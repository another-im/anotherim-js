// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { Message } from '../src/protocol/model.js';
import { LONG_DRAFTS } from '../src/state/draft-sync.js';
import { drafts } from '../src/state/drafts.js';
import { FILE_WORDS, fileWords } from '../src/state/file-words.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { canonWorkspaces, emptyValue, tags, WINDOWS, WORKSPACES_KEY } from '../src/state/tags.js';
import { MIRROR } from '../src/state/workspace-pins.js';
import { waitUntil } from './timing.js';

/*
 * What this device keeps stands: a settings read that fails or comes late is
 * no "nothing kept", and what one window did the other hears.
 */

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';
const OTHER = 'nadia@another.im';
const rest = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const running: Backend[] = [];
const RETRY = MIRROR.retry;
afterEach(async () => {
    vi.restoreAllMocks();
    MIRROR.retry = RETRY;
    for (const b of running.splice(0)) await b.stop();
    localStorage.clear();
});

async function started(): Promise<Backend> {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    running.push(backend);
    await backend.start();
    await backend.request('mock', 'syncHold', { acc: ACC });
    return backend;
}
const kept = async (b: Backend, key: string) => String((await b.request('setting', 'get', { key })) ?? '');
/** `key`'s first read answers `ms` late, or never. */
function late(store: Store, key: string, ms: number | 'never'): void {
    const read = store.settings.read.bind(store.settings);
    let first = true;
    vi.spyOn(store.settings, 'read').mockImplementation((k: string) => {
        if (k !== key || !first) return read(k);
        first = ms !== 'never' && first;
        return ms === 'never' ? Promise.reject(new Error('no reply in 30000ms')) : rest(ms).then(() => read(k));
    });
}

describe("the windows' records", () => {
    const value = { ...JSON.parse(canonWorkspaces({ ...emptyValue(), workspaces: [{ id: 'w1', name: 'Work', filter: { symbol: 'x' }, ts: 1000 }] })), enabled: true, enabled_ts: 5 };
    const saved = JSON.stringify({ value, undocked: { w1: ACC }, own: [{ id: 'w1', pins: [`${ACC}\nx@y.z`], ts: 900 }] });

    it('a read that is not answered leaves them alone, and is made again', async () => {
        MIRROR.retry = 200;
        const backend = await started();
        await backend.request('setting', 'set', { key: WINDOWS, value: saved });
        const store = new Store(backend);
        late(store, WINDOWS, 'never');
        await store.begin();
        await rest(80);
        expect(tags(store).loaded).toBe(false);
        expect(await kept(backend, WINDOWS)).toBe(saved);
        await waitUntil(() => tags(store).loaded);
        expect(tags(store).record('w1')).toMatchObject({ name: 'Work', docked: false });
        expect(tags(store).enabled).toBe(true);
        expect(JSON.parse(await kept(backend, WINDOWS)).own).toHaveLength(1);
    });

    it("a rename made in a window of its own goes to the account's other devices", async () => {
        const backend = await started();
        await backend.request('setting', 'set', { key: WINDOWS, value: saved });
        const main = new Store(backend);
        await main.begin();
        await waitUntil(() => tags(main).loaded && syncStore(main).loaded(ACC));
        await backend.request('mock', 'syncSynced', { acc: ACC });
        await waitUntil(() => syncStore(main).synced(ACC));
        const second = new Store(backend);
        await second.begin(ACC);
        await waitUntil(() => tags(second).loaded);
        await tags(second).save({ id: 'w1', name: 'Office', filter: tags(second).record('w1')!.filter });
        await waitUntil(() => tags(main).record('w1')?.name === 'Office');
        await waitUntil(() => !!syncStore(main).get(ACC, WORKSPACES_KEY)?.value.includes('Office'));
    });
});

describe('a draft in two windows of the app', () => {
    async function two() {
        const backend = await started();
        const open = async (front?: string) => {
            const store = new Store(backend);
            await store.begin(front);
            const d = drafts(store);
            await waitUntil(() => syncStore(store).loaded(ACC) && store.state.chatsListed.includes(ACC));
            return { store, d };
        };
        return { a: await open(), b: await open(ACC) };
    }

    it('sent in one, it is gone from the other', async () => {
        const { a, b } = await two();
        a.d.setText(ACC, CHAT, 'see you at six');
        a.d.onHeld!(ACC, CHAT);
        await waitUntil(() => b.d.get(ACC, CHAT).text === 'see you at six');
        await b.store.openChat(CHAT, ACC);
        b.d.send(ACC, CHAT);
        await waitUntil(() => a.d.get(ACC, CHAT).text === '');
    });

    it('its own words written twice in a row do not come back older', async () => {
        const { a } = await two();
        const seen: string[] = [];
        a.d.subscribe(() => seen.push(a.d.get(ACC, CHAT).text));
        for (const text of ['one', 'one two', 'one two three', 'one']) {
            a.d.setText(ACC, CHAT, text);
            a.d.onHeld!(ACC, CHAT);
        }
        await rest(150);
        expect(seen).toEqual(['one', 'one two', 'one two three', 'one']);
        expect(syncStore(a.store).json(ACC, `draft/${CHAT}`)).toEqual({ text: 'one' });
    });

    it('words being typed in the other stand', async () => {
        const { a, b } = await two();
        await a.store.openChat(CHAT, ACC);
        a.d.setText(ACC, CHAT, 'typed here');
        b.d.setText(ACC, CHAT, 'typed there');
        b.d.onHeld!(ACC, CHAT);
        await rest(150);
        expect(a.d.get(ACC, CHAT).text).toBe('typed here');
    });
});

describe('settings that answer late at the start', () => {
    it("a long text sent as a file meanwhile leaves the last page's words there, and they come back", async () => {
        const backend = await started();
        await backend.request('setting', 'set', { key: FILE_WORDS, value: JSON.stringify([{ id: 'k1', page: 'gone', acc: ACC, jid: OTHER, text: 'the long words of before', after: 0, seen: [], at: '' }]) });
        const store = new Store(backend);
        late(store, FILE_WORDS, 400);
        await store.begin();
        const d = drafts(store);
        await store.openChat(CHAT, ACC);
        const f = new File(['x'], 'a.txt', { type: 'text/plain' });
        store.sendFile([f]);
        fileWords(store).keep(f, { acc: ACC, jid: CHAT, text: 'words now' });
        await waitUntil(() => d.get(ACC, OTHER).text === 'the long words of before');
    });

    it('a long draft written meanwhile leaves the others there, and is not put back older', async () => {
        const backend = await started();
        const long = (w: string) => `${w} `.repeat(6000).trim();
        const k = (jid: string) => `${ACC}\u001f${jid}`;
        await backend.request('setting', 'set', { key: LONG_DRAFTS, value: JSON.stringify({ [k(OTHER)]: long('other'), [k(CHAT)]: long('older') }) });
        const store = new Store(backend);
        late(store, LONG_DRAFTS, 500);
        await store.begin();
        const d = drafts(store);
        d.setText(ACC, CHAT, long('newer'));
        d.onHeld!(ACC, CHAT);
        await rest(900);
        const m = JSON.parse(await kept(backend, LONG_DRAFTS)) as Record<string, string>;
        expect(m[k(OTHER)]).toBe(long('other'));
        expect(m[k(CHAT)]).toBe(long('newer'));
        expect(d.get(ACC, CHAT).text).toBe(long('newer'));
    });
});

it('an account logged out leaves no words of an edit for its next sign-in', async () => {
    const backend = await started();
    const store = new Store(backend);
    await store.begin();
    const d = drafts(store);
    const m = { id: 'x1', timestamp: 5, is_outgoing: true, content: { type: 'text', body: 'sent long ago' } } as unknown as Message;
    d.setText(ACC, CHAT, 'old words');
    d.edit(ACC, CHAT, m);
    d.forgetAccount(ACC);
    d.setText(ACC, CHAT, 'new words');
    d.edit(ACC, CHAT, m);
    d.cancelEdit(ACC, CHAT);
    expect(d.get(ACC, CHAT).text).toBe('new words');
});

