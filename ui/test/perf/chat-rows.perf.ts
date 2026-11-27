// @vitest-environment happy-dom
import { it, vi } from 'vitest';
import type { ChatEntry } from '../../src/protocol/model.js';
import { RowWindow } from '../../src/views/row-window.js';
import '../../src/views/chat-list.js';
import type { AimChatList } from '../../src/views/chat-list.js';

/*
 * The chat list's row cost: 500 rows drawn whole (the window off), then 20
 * updates that change every row (its unread, time and preview), timed.
 * `make perf-lists-profile` runs it with the other profiles; PERF_ROUNDS
 * rounds, the median and the best printed.
 */

const N = 500;
const UPDATES = 20;
const ROUNDS = Number(process.env.PERF_ROUNDS || 7);

function chats(gen: number): ChatEntry[] {
    const out: ChatEntry[] = [];
    for (let i = 0; i < N; i++) {
        const room = i % 5 === 0;
        out.push({
            jid: room ? `room${i}@conference.example.org` : `u${i}@example.org`,
            name: `Person ${i}`,
            groupchat: room,
            autojoin: room,
            last_activity: 1_763_640_000 - i * 60 + gen,
            unread: (i + gen) % 4 === 0 ? i + gen : 0,
            unread_mentions: (i + gen) % 9 === 0 ? 1 : 0,
            approved: true,
            groups: [],
            ...(room ? { room_state: 'joined' } : {}),
            ...(i % 6 === 0 ? { muted: 1 } : {}),
            ...(i % 11 === 0 ? { pinned: 1 + (i % 3) } : {}),
            last_message: {
                timestamp: 1_763_640_000 - i * 60 + gen,
                is_outgoing: i % 3 === 0,
                edited: false,
                edited_ts: 0,
                retracted: false,
                reply_to_ts: 0,
                reactions: {},
                from: 'bob',
                content: { type: 'text', body: `words ${i} ${gen}` },
            },
        } as ChatEntry);
    }
    return out;
}

it('times 500 rows and 20 updates of every row', { timeout: 600_000 }, async () => {
    vi.spyOn(RowWindow.prototype, 'slice').mockImplementation(<T,>(rows: readonly T[]) => ({ rows: rows as T[], first: 0, before: 0, after: 0, windowed: false }));
    const first: number[] = [];
    const upd: number[] = [];
    const gens = Array.from({ length: UPDATES + 1 }, (_, g) => chats(g));
    for (let r = 0; r < ROUNDS; r++) {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.acc = 'ann@another.im';
        const t0 = performance.now();
        el.chats = gens[0]!;
        document.body.append(el);
        await el.updateComplete;
        const t1 = performance.now();
        for (let g = 1; g <= UPDATES; g++) {
            el.chats = gens[g]!;
            await el.updateComplete;
        }
        const t2 = performance.now();
        if (el.shadowRoot!.querySelectorAll('ul.chats > li').length !== N) throw new Error('not every row drawn');
        first.push(t1 - t0);
        upd.push(t2 - t1);
        el.remove();
    }
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
    console.log(`chat rows: first draw median ${med(first).toFixed(1)} ms (best ${Math.min(...first).toFixed(1)}), ${UPDATES} updates median ${med(upd).toFixed(1)} ms (best ${Math.min(...upd).toFixed(1)})`);
});
