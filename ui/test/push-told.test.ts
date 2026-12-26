// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { toldRow, type ToldRow } from '../src/push/told.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { PushTold, type ToldSource } from '../src/state/push-told.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * What a push told of with the page away does not ring as the app opens
 * (the owner, 2026-12-25: "swiped away, it is not to ring when the app is
 * opened"), and what is new rings once (state/push-told.ts).
 */

const ANN = 'ann@another.im';
const BOB = 'bob@another.im';
const MIRA = 'mira@example.net';
const TEAM = 'team@muc.another.im';

class Shown implements Notifier {
    log: string[] = [];
    ready() {
        return true;
    }
    show(_key: string, a: Alert, quiet?: boolean) {
        this.log.push(`${quiet || a.silent ? 'quiet' : 'ring'} ${a.text ?? a.body}`);
    }
    withdraw(key: string) {
        this.log.push(`gone ${key.split('\u001f')[1]}`);
    }
}

function source(rows: ToldRow[], up: string[] = []) {
    const s = {
        rows: async () => [...rows],
        drop: async (keys: readonly string[]) => void (rows = rows.filter((r) => !keys.includes(r.key))),
        showing: async (key: string) => up.includes(key),
        onShown: (fn: () => void) => void (s.push = (r: ToldRow) => (rows.push(r), fn())),
        push: (_r: ToldRow) => undefined as unknown,
        left: () => rows.map((r) => r.id),
    } satisfies ToldSource & Record<string, unknown>;
    return s;
}

async function start(rows: ToldRow[], up: string[] = [], other?: ToldSource) {
    const seeded = await seededStore({
        [ANN]: [chatRow({ jid: BOB, name: 'Bob' }), chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: `${TEAM}?join`, name: 'Team', groupchat: true })],
    });
    seeded.transport.auto.set('notify.told', (a) => (a.ids as string[]).length);
    const src = source(rows, up);
    const n = new Shown();
    let sounds = 0;
    new Notifications(seeded.store, n, () => false, { sound: () => void sounds++, told: new PushTold(seeded.store, other ?? src) });
    await flush();
    const notify = async (acc: string, jid: string, body: string, at: number, id: string, more: Record<string, unknown> = {}) => {
        seeded.transport.event('notify', 'Notify', { acc, jid, nick: 'x', body, unread: 1, timestamp: at * 1000, id: `o-${id}`, server_id: id, ...more });
        await flush();
    };
    const told = () => seeded.transport.calls('notify', 'told').map(([args]) => args);
    return { ...seeded, src, n, notify, told, sounds: () => sounds };
}

const row = (chat: string, id: string, t: number, count = 1, acc = ANN) => toldRow(acc, chat, id, t, count, Date.now());

describe('a message a push told of', () => {
    it('swiped away: libtacky is told as the store opens, by each message\u2019s id, and nothing rings', async () => {
        const w = await start([row(BOB, 'A1', 1000), row(BOB, 'A2', 2000, 2), row(TEAM, 'R1', 1500), row(BOB, 'B1', 1000, 1, 'olga@another.im')]);
        expect(w.told()).toEqual([
            { acc: ANN, chat: BOB, ids: ['A1', 'A2'] },
            { acc: ANN, chat: TEAM, ids: ['R1'] },
            { acc: 'olga@another.im', chat: BOB, ids: ['B1'] },
        ]);
        expect(w.src.left()).toEqual([]);
        // What the catch-up tells all the same (told before libtacky took it).
        await w.notify(ANN, BOB, 'one', 900, 'A1');
        await w.notify(ANN, `${TEAM}?join`, 'hi ann', 1400, 'R1', { mention: 1 });
        expect([w.n.log, w.sounds()]).toEqual([[], 0]);
    });

    it('still showing: its words take the notice\u2019s place without a sound, and libtacky is not told before', async () => {
        const w = await start([row(BOB, 'A1', 1000)], [keyFor(ANN, BOB)]);
        expect(w.told()).toEqual([]);
        await w.notify(ANN, BOB, 'one', 900, 'A1');
        expect([w.n.log, w.sounds()]).toEqual([['quiet one'], 0]);
        expect(w.src.left()).toEqual([]);
    });

    it('told by the archive before the shell has said what its pushes showed: the same, and what is new rings once that is known', async () => {
        for (const up of [[], [keyFor(ANN, BOB)]]) {
            let answer!: () => void;
            const rows = [row(BOB, 'A1', 1000)];
            const src = source(rows, up);
            const w = await start([], up, { ...src, rows: () => new Promise((r) => (answer = () => r([...rows]))) });
            await w.notify(ANN, BOB, 'one', 900, 'A1');
            await w.notify(ANN, BOB, 'two', 1100, 'A2');
            expect(w.n.log).toEqual([]);
            answer();
            await flush();
            await flush();
            expect([...w.n.log].sort()).toEqual([...(up.length ? ['quiet one'] : []), 'ring two']);
        }
    });

    it('told by the archive before the page\u2019s store is open: the same', async () => {
        const { transport, backend } = await fakeBackend();
        const n = new Shown();
        const told = new PushTold(new Store(backend), source([row(BOB, 'A1', 1000)]));
        new Notifications(new Store(backend), n, () => false, { told });
        for (const [id, body, at] of [['A1', 'one', 900], ['A2', 'two', 1100]] as const) transport.event('notify', 'Notify', { acc: ANN, jid: BOB, nick: 'x', body, unread: 1, timestamp: at * 1000, id: `o-${id}`, server_id: id });
        await flush();
        expect(n.log).toEqual(['ring two']);
        expect(transport.calls('notify', 'told')).toEqual([]);
    });

    it('a new one beside it, another chat\u2019s and another account\u2019s of the same id ring once each', async () => {
        const w = await start([row(BOB, 'A1', 1000)]);
        await w.notify(ANN, BOB, 'one', 900, 'A1');
        await w.notify(ANN, BOB, 'two', 1100, 'A2');
        await w.notify(ANN, MIRA, 'other chat', 900, 'A1');
        await w.notify('olga@another.im', BOB, 'other account', 900, 'A1');
        expect(w.n.log).toEqual(['ring two', 'ring other chat', 'ring other account']);
    });

    it('of a burst one push counted: as many as it counted and none named, and no more', async () => {
        // The first of the burst went out by itself; the last names the newest and counts four.
        const w = await start([row(BOB, 'A1', 1000), row(BOB, 'A4', 4000, 4)]);
        await w.notify(ANN, BOB, 'two', 2000, 'A2');
        await w.notify(ANN, BOB, 'three', 3000, 'A3');
        expect(w.n.log).toEqual([]);
        await w.notify(ANN, BOB, 'never pushed', 3500, 'A3b');
        await w.notify(ANN, BOB, 'five', 5000, 'A5');
        expect(w.n.log).toEqual(['ring never pushed', 'ring five']);
    });

    it('older and never told of, with the count at one: it rings', async () => {
        const w = await start([row(BOB, 'A2', 2000, 1)]);
        await w.notify(ANN, BOB, 'one', 1000, 'A1');
        expect(w.n.log).toEqual(['ring one']);
    });

    it('edited since: said as any edit is', async () => {
        const w = await start([row(BOB, 'A1', 1000)]);
        await w.notify(ANN, BOB, 'fixed', 900, 'A1', { edited: 1, quiet: 1 });
        expect(w.n.log).toEqual(['quiet Edited: fixed']);
    });

    it('read on another device meanwhile: its words do not come back', async () => {
        const w = await start([row(BOB, 'A1', 1000)], [keyFor(ANN, BOB)]);
        w.transport.event('notify', 'Notify', { acc: ANN, jid: BOB, nick: 'x', body: 'one', unread: 1, timestamp: 900_000, id: 'o', server_id: 'A1' });
        w.transport.event('message', 'OwnRead', { acc: ANN, jid: BOB, timestamp: 900_000 });
        await flush();
        expect(w.n.log.filter((l) => !l.startsWith('gone'))).toEqual([]);
    });

    it('shown while the page is here, hidden: told to libtacky once it is gone from the screen', async () => {
        const w = await start([]);
        w.src.push(row(BOB, 'A1', 1000));
        await flush();
        expect(w.told()).toEqual([{ acc: ANN, chat: BOB, ids: ['A1'] }]);
        await w.notify(ANN, BOB, 'one', 900, 'A1');
        expect(w.n.log).toEqual([]);
    });

    it('is kept for the next start where libtacky does not take it', async () => {
        const w = await start([]);
        w.transport.auto.delete('notify.told');
        w.src.push(row(BOB, 'A1', 1000));
        await flush();
        w.transport.fail('notify', 'told', 'the main tier is closed');
        await flush();
        expect(w.src.left()).toEqual(['A1']);
    });
});

it('a new message on a computer whose clock is three minutes slow rings', async () => {
    const T = 10_000_000;
    // One push of a burst of four, by the server's clock; the notice swiped away.
    const w = await start([toldRow(ANN, BOB, 'A4', T, 4, T - 180_000)]);
    await w.notify(ANN, BOB, 'new, a minute later', T + 60_000 - 180_000, 'N1');
    expect(w.n.log).toEqual(['ring new, a minute later']);
});
