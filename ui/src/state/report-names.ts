import type { Store } from './store.js';
import type { Known } from './report.js';
import { accountsState } from './accounts.js';
import { inRoom } from './chat-actions.js';
import { tags } from './tags.js';
import { chatAcc } from '../protocol/model.js';
import { bookmarkOf } from './bookmarks.js';
import { readThisDevice } from './this-device.js';
import type { JsonValue } from '../protocol/frames.js';

/**
 * Everyone and everything this device knows by name, for the anonymous
 * report (report.ts) to find in the log: read from the app's own store, no
 * server asked. What does not answer is left out: the report cuts a word it
 * does not know anyway.
 */
export async function knownNames(store: Store): Promise<Known> {
    const accounts = accountsState(store).listed(store.state.accounts);
    const rooms = new Set<string>();
    const jids = new Set<string>();
    const names: Array<[string, string]> = [];
    const bare = (jid: string) => jid.replace(/\?join$/, '').split('/')[0]!.toLowerCase();
    const add = (name: string | undefined, jid = '') => {
        if (name?.trim()) names.push([name, jid]);
    };
    const ask = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
    const occupants: Array<() => Promise<void>> = [];

    for (const c of store.state.chats) {
        const jid = bare(c.jid);
        (c.groupchat ? rooms : jids).add(jid);
        add(c.name, c.jid.includes('/') ? '' : jid);
        if (c.peer) jids.add(bare(c.peer));
        // A device of theirs, or a nick in a room's private chat.
        if (c.jid.includes('/')) add(c.jid.slice(c.jid.indexOf('/') + 1));
        if (!c.groupchat || !inRoom(c)) continue;
        occupants.push(async () => {
            for (const o of (await ask(store.api.mucOccupants(chatAcc(c, store.state.activeAccount), jid))) ?? []) {
                if (o.jid) jids.add(bare(o.jid));
                add(o.nick, o.jid ? bare(o.jid) : '');
            }
        });
    }
    for (const t of tags(store).list) add(t.name);
    await Promise.all(
        accounts.map(async (acc) => {
            const [roster, marks, nick, keys, device] = await Promise.all([
                ask(store.api.rosterGet(acc)),
                ask(store.api.wire.bookmarks.get<JsonValue>({ acc })),
                ask(store.api.nickGet(acc, acc)),
                ask(store.api.omemoTrustList(acc, acc)),
                readThisDevice(store, acc),
            ]);
            for (const r of roster ?? []) {
                jids.add(bare(r.jid));
                add(r.name, bare(r.jid));
                for (const g of r.groups ?? []) add(g);
            }
            for (const v of Array.isArray(marks) ? marks : []) {
                const b = bookmarkOf(v);
                if (!b.jid) continue;
                rooms.add(bare(b.jid));
                add(b.name, bare(b.jid));
                add(b.nick, acc);
            }
            if (typeof nick === 'string') add(nick, acc);
            for (const k of keys ?? []) add(k.label);
            add(device.resource);
        }),
    );
    // A few rooms at a time: each answer is a list of its own.
    for (let i = 0; i < occupants.length; i += 8) await Promise.all(occupants.slice(i, i + 8).map((f) => f()));
    return { accounts, rooms: [...rooms], jids: [...jids], names };
}
