import type { JsonValue } from '../src/protocol/frames.js';
import type { FakeTransport } from './fake-transport.js';

/**
 * The account's own pins over a FakeTransport, as libtacky 1.3 keeps them:
 * the stored list in the sync store (`pins/<chat>`, answered by `sync
 * list`, written by `sync set`/`delete`) and each pin looked up here by its
 * id (`message goto_reply`), all answered at once from what the test says.
 * `answer` is what a chat's pins resolve to now (as tacky's
 * `pinned_messages` answered before); `remote` is another device's change
 * (a `sync <Changed>`); `reads` counts the look-ups (`message goto_reply`).
 */
export interface RigPin {
    id: string;
    at: number;
    timestamp: number;
    message_id?: string;
}

export function ownPinsRig(transport: FakeTransport) {
    /** "acc\nkey" -> value */
    const stored = new Map<string, string>();
    /** pin id -> where its row is here */
    const rows = new Map<string, { timestamp: number; message_id: string }>();
    let ts = 1;
    transport.auto.set('sync.list', (a) => {
        const acc = String(a.acc ?? '');
        const entries = [...stored]
            .filter(([k]) => k.startsWith(`${acc}\n`))
            .map(([k, value]) => ({ ns: 'shared', key: k.slice(acc.length + 1), exists: true, value, ts: 1 }));
        return { entries, more: false, last: '' } as unknown as JsonValue;
    });
    transport.auto.set('sync.set', (a) => {
        stored.set(`${String(a.acc)}\n${String(a.key)}`, String(a.value));
        return { ns: 'shared', key: String(a.key), exists: true, value: String(a.value), ts: ++ts };
    });
    transport.auto.set('sync.delete', (a) => {
        stored.delete(`${String(a.acc)}\n${String(a.key)}`);
        return { ns: 'shared', key: String(a.key), exists: false, value: '', ts: ++ts, deleted: true };
    });
    transport.auto.set('message.goto_reply', (a) => {
        const r = rows.get(String(a.reply_id ?? ''));
        if (!r || !r.timestamp) return { anchor: '', messages: [], bounded_before: true, bounded_after: true };
        return { anchor: r.timestamp, messages: [{ timestamp: r.timestamp, ...(r.message_id ? { id: r.message_id } : {}) }], bounded_before: true, bounded_after: true };
    });
    const put = (acc: string, jid: string, list: RigPin[]) => {
        for (const p of list) rows.set(p.id, { timestamp: Number(p.timestamp) || 0, message_id: p.message_id ?? '' });
        const value = JSON.stringify(list.map((p) => ({ id: p.id, at: p.at })));
        if (list.length) stored.set(`${acc}\npins/${jid}`, value);
        else stored.delete(`${acc}\npins/${jid}`);
        return value;
    };
    return {
        /** What the chat's pins resolve to from now on (a read's answer). */
        answer(acc: string, jid: string, list: RigPin[]): void {
            put(acc, jid, list);
        },
        /** Another device changed the chat's pins: stored, and told as `sync <Changed>`. */
        remote(acc: string, jid: string, list: RigPin[]): void {
            const value = put(acc, jid, list);
            transport.event('sync', 'Changed', { acc, ns: 'shared', key: `pins/${jid}`, value: list.length ? value : '', deleted: !list.length, ts: ++ts, remote: true });
        },
        /** The stored list of a chat, as written. */
        stored(acc: string, jid: string): Array<{ id: string; at: number; also?: string[] }> {
            const v = stored.get(`${acc}\npins/${jid}`);
            return v ? (JSON.parse(v) as Array<{ id: string; at: number }>) : [];
        },
        /** How many times `acc`'s pins were looked up (one `message goto_reply` per pin id tried). */
        reads(acc: string): number {
            return transport.calls('message', 'goto_reply').filter(([a]) => a.acc === acc).length;
        },
    };
}
