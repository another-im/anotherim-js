// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Avatars, KEEP_CHARS, KEEP_DRAWN, KEPT_AVATARS_KEY, keepAvatars, takeKeptAvatars, type KeptAvatars } from '../src/state/avatars.js';
import { DeviceLock } from '../src/state/device-lock.js';
import { chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The pictures over the page's reload at a lock (state/avatars.ts
 * keepAvatars; the Android report of 2026-11-04, "while catch up, avatars
 * are missing"): the reloaded page draws the faces it drew before the lock
 * at once, rather than letters until the backend has got through the
 * unlock's presence replay and the catch-up to answer its marks.
 */

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
const URL = `data:image/png;base64,${PNG}`;
const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';

afterEach(() => sessionStorage.clear());

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, avatars: new Avatars(backend, new TackyApi(backend)) };
}

/** A picture told and fetched for `jid`, and drawn once. */
async function drawn(transport: FakeTransport, avatars: Avatars, jid: string, hash: string, b64 = PNG) {
    avatars.src(ANN, jid);
    transport.event('avatar', 'Update', { acc: ANN, jid, hash });
    transport.answer('avatar', 'data', b64);
    await flush();
    return avatars.src(ANN, jid);
}

describe('the pictures kept over a lock’s reload', () => {
    it('keeps what was drawn, newest first, and gives it back to a new page before any answer', async () => {
        const before = await setup();
        expect(await drawn(before.transport, before.avatars, MIRA, 'h1')).toBe(URL);
        expect(await drawn(before.transport, before.avatars, 'bob@x', 'h2', `${PNG}AA`)).toBe(`${URL}AA`);
        before.avatars.src(ANN, MIRA);
        const kept = before.avatars.keep();
        expect(kept.jids).toEqual([
            [`${ANN}\n${MIRA}`, 'h1'],
            [`${ANN}\nbob@x`, 'h2'],
        ]);
        keepAvatars(before.avatars);

        const after = await setup();
        const taken = takeKeptAvatars();
        expect(sessionStorage.getItem(KEPT_AVATARS_KEY)).toBeNull();
        let told = 0;
        after.avatars.subscribe(() => told++);
        after.avatars.seed(taken);
        expect(told).toBe(1);
        expect(after.avatars.src(ANN, MIRA)).toBe(URL);
        expect(after.avatars.src(ANN, 'bob@x')).toBe(`${URL}AA`);
        // The marks go out all the same, and no bytes are asked for.
        expect(after.transport.calls('avatar', 'visible').map(([a]) => a.jid)).toEqual([MIRA, 'bob@x']);
        expect(after.transport.calls('avatar', 'data')).toHaveLength(0);
        // The backend's word is the truth: a picture changed meanwhile replaces the kept one.
        after.transport.event('avatar', 'Update', { acc: ANN, jid: MIRA, hash: '' });
        expect(after.avatars.src(ANN, MIRA)).toBe('');
    });

    it('does not put a kept picture over one the backend has told of already', async () => {
        const { transport, avatars } = await setup();
        transport.event('avatar', 'Update', { acc: ANN, jid: MIRA, hash: 'new' });
        avatars.seed({ v: 1, jids: [[`${ANN}\n${MIRA}`, 'old']], bytes: { old: URL } });
        expect(avatars.hashFor(ANN, MIRA)).toBe('new');
        avatars.seed(null);
    });

    it('keeps no picture whose JID moved on, and stays within its bounds', async () => {
        const { transport, avatars } = await setup();
        await drawn(transport, avatars, MIRA, 'h1');
        transport.event('avatar', 'Update', { acc: ANN, jid: MIRA, hash: 'h2' });
        expect(avatars.keep().jids).toEqual([]);

        const big = `${PNG}${'A'.repeat(KEEP_CHARS)}`;
        await drawn(transport, avatars, 'big@x', 'hb', big);
        expect(avatars.keep().jids).toEqual([]);
        for (let i = 0; i < KEEP_DRAWN + 5; i++) {
            avatars.src(ANN, `c${i}@x`);
            transport.event('avatar', 'Update', { acc: ANN, jid: `c${i}@x`, hash: 'shared' });
        }
        transport.answer('avatar', 'data', PNG);
        await flush();
        for (let i = 0; i < KEEP_DRAWN + 5; i++) avatars.src(ANN, `c${i}@x`);
        const kept = avatars.keep();
        expect(kept.jids).toHaveLength(KEEP_DRAWN);
        expect(kept.jids[0]).toEqual([`${ANN}\nc${KEEP_DRAWN + 4}@x`, 'shared']);
        expect(Object.keys(kept.bytes)).toEqual(['shared']);
    });

    it('takes nothing it cannot read, and survives a storage that refuses', () => {
        const store = (raw: string | null) => ({ getItem: () => raw, removeItem: () => undefined });
        expect(takeKeptAvatars(null)).toBeNull();
        expect(takeKeptAvatars(store(null))).toBeNull();
        expect(takeKeptAvatars(store('{nope'))).toBeNull();
        expect(takeKeptAvatars(store(JSON.stringify({ v: 2, jids: [], bytes: {} })))).toBeNull();
        const odd = takeKeptAvatars(
            store(JSON.stringify({ v: 1, jids: [['k', 'h'], 'x', ['k2', 3]], bytes: { h: URL, j: 'javascript:alert(1)', n: 4 } })),
        ) as KeptAvatars;
        expect(odd).toEqual({ v: 1, jids: [['k', 'h']], bytes: { h: URL } });
        const refusing = {
            setItem: () => {
                throw new Error('quota');
            },
        };
        expect(() => keepAvatars({ keep: () => ({ v: 1, jids: [], bytes: {} }) } as unknown as Avatars, refusing)).not.toThrow();
        expect(() => keepAvatars({} as Avatars, null)).not.toThrow();
    });

    it('is kept when the main tier closes, and drawn by the reloaded page once its messages are open', async () => {
        const first = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        expect(await drawn(first.transport, first.store.avatars, MIRA, 'h1')).toBe(URL);
        new DeviceLock(first.store, () => undefined);
        first.transport.event('storage', 'Locked', { reason: 'main' });
        await flush();
        expect(sessionStorage.getItem(KEPT_AVATARS_KEY)).not.toBeNull();

        const reloaded = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        expect(reloaded.store.avatars.src(ANN, MIRA)).toBe(URL);
        expect(reloaded.transport.calls('avatar', 'data')).toHaveLength(0);
    });
});
