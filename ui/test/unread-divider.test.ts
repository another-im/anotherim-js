// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * The "New messages" divider, as Telegram and Signal draw one: a chat
 * opened with unread messages has it above the first of them, fixed for
 * the visit, and opens at it when they do not all fit; it goes with a
 * message sent there or the chat left, and nothing arriving while the chat
 * is open makes one.
 *
 * happy-dom lays nothing out: as in chat-follow.test.ts every row is ROW
 * pixels tall in a viewport of VIEW, and a row's (or the divider's)
 * offsetTop counts the rows before it.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';
const ROW = 200;
const VIEW = 300;

const settle = () => new Promise((r) => setTimeout(r, 30));

class Tapped implements Transport {
    #inner: MockTransport;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    /** Answers `message own_read` with this read point instead of the mock's none. */
    readPoint = 0;
    /** How late the read point comes back, in ms: a real backend's round trip, behind the first page. */
    readDelay = 0;
    constructor(inner: MockTransport) {
        this.#inner = inner;
    }
    /** Stamps a catch-up has yet to fill: `message history` pages leave them out while set. */
    gap: [number, number] | null = null;
    #historyTokens = new Set<number>();
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
        return this.#inner.start((f) => {
            const [kind, token, rows] = f as unknown as [string, number, unknown];
            const gap = this.gap;
            if (kind === 'result' && this.#historyTokens.delete(token) && gap && Array.isArray(rows)) {
                const kept = (rows as Message[]).filter((m) => m.timestamp < gap[0] || m.timestamp > gap[1]);
                onFrame(['result', token, kept as unknown as JsonValue] as unknown as InboundFrame);
                return;
            }
            onFrame(f);
        });
    }
    send(frame: OutboundFrame) {
        const [module, method, , token] = frame as unknown as [string, string, unknown, number | undefined];
        if (module === 'message' && method === 'history' && token !== undefined) this.#historyTokens.add(token);
        if (this.readPoint && module === 'message' && method === 'own_read' && token !== undefined) {
            const answer = { timestamp: this.readPoint, unread: 0 } as unknown as JsonValue;
            const answer_ = () => this.#onFrame?.(['result', token, answer]);
            if (this.readDelay) setTimeout(answer_, this.readDelay);
            else queueMicrotask(answer_);
            return;
        }
        this.#inner.send(frame);
    }
    stop() {
        this.#onFrame = null;
        return this.#inner.stop();
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
}

(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-ts], .newmark') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('[data-ts]')) n++;
        return n * ROW;
    },
});

let stamp = 1_900_000_000_000_000;

function incoming(jid: string, over: Partial<Message> = {}): Message {
    return {
        timestamp: (stamp += 1_000_000),
        is_outgoing: false,
        from_jid: jid,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'another one' },
        ...over,
    };
}

async function page() {
    const transport = new Tapped(new MockTransport({ autoScript: false }));
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    let top = 0;
    const scroller = () => view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    /** The geometry, given to the scroller once it is drawn (a chat open). */
    const geometry = () => {
        const s = scroller();
        if ((s as HTMLElement & { faked?: boolean }).faked) return s;
        (s as HTMLElement & { faked?: boolean }).faked = true;
        const height = () => s.querySelectorAll('[data-ts]').length * ROW;
        Object.defineProperty(s, 'scrollHeight', { get: height, configurable: true });
        Object.defineProperty(s, 'clientHeight', { get: () => VIEW, configurable: true });
        Object.defineProperty(s, 'scrollTop', {
            get: () => top,
            set: (v: number) => {
                top = Math.max(0, Math.min(v, s.scrollHeight - VIEW));
            },
            configurable: true,
        });
        s.scrollTo = (o?: ScrollToOptions | number) => {
            s.scrollTop = typeof o === 'number' ? o : (o?.top ?? 0);
        };
        return s;
    };
    const open = async (jid: string) => {
        // The view and its scroller exist before the rows land, as in the app.
        const was = store.state.openChat;
        void store.openChat(jid);
        if (!was) {
            await view.updateComplete;
        }
        geometry();
        await settle();
        await settle();
    };
    const divider = () => view.shadowRoot!.querySelector<HTMLElement>('.newmark');
    /** The stamp of the row right under the divider. */
    const under = () => Number((divider()?.nextElementSibling as HTMLElement | null)?.dataset.ts ?? 0);
    const unreadIs = async (jid: string, unread: number) => {
        const chat = store.state.chats.find((c) => c.jid === jid)!;
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...chat, unread } as unknown as JsonValue });
        await settle();
    };
    const arrive = async (jid: string, m: Message = incoming(jid)) => {
        transport.event('message', 'New', { acc: ACC, jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
        await settle();
    };
    const atBottom = () => {
        const s = scroller();
        return s.scrollHeight - s.scrollTop - s.clientHeight < 10;
    };
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, transport, scroller, open, divider, under, unreadIs, arrive, atBottom, done };
}

/** A chat's rows the divider counts back over, newest last. */
const newest = (jid: string, n: number) =>
    [...HISTORY[jid]!]
        .filter((m) => !m.is_outgoing && m.content?.type !== 'call' && !m.unreadable)
        .sort((a, b) => a.timestamp - b.timestamp)
        .slice(-n)[0]!.timestamp;

describe('the "New messages" divider', () => {
    it('stands above the first unread message, and the chat opens at it when the unread do not fit', async () => {
        const p = await page();
        try {
            await p.unreadIs(ROOM, 3);
            await p.open(ROOM);
            expect(p.divider()?.textContent?.trim()).toBe('New messages');
            expect(p.view.shadowRoot!.querySelectorAll('.newmark')).toHaveLength(1);
            expect(p.under()).toBe(newest(ROOM, 3));
            // Three rows under it are taller than the viewport: the divider near the top.
            expect(p.scroller().scrollTop).toBe(p.divider()!.offsetTop - 8);
            expect(p.atBottom()).toBe(false);
        } finally {
            await p.done();
        }
    });

    it("stands by libtacky's read point, not the count, when unread thread replies swell the count", async () => {
        const p = await page();
        try {
            // Five unread, three of them replies inside threads the window
            // does not hold: two main-window messages past the read point.
            p.transport.readPoint = newest(ROOM, 3);
            await p.unreadIs(ROOM, 5);
            await p.open(ROOM);
            await settle();
            expect(p.under()).toBe(newest(ROOM, 2));
        } finally {
            await p.done();
        }
    });

    it('reads nothing while the read point is out, then only what the divider shows (r14)', async () => {
        const p = await page();
        try {
            // The first page lands before libtacky's read point: the feed
            // waits on the newest rows, which once read them all -- every
            // unread message told read before the reader saw the first.
            const views = vi.spyOn(p.store.api, 'chatView');
            p.transport.readPoint = newest(ROOM, 4);
            p.transport.readDelay = 120;
            await p.unreadIs(ROOM, 3);
            await p.open(ROOM);
            const newestKey = keyOf(p.view.messages.at(-1));
            expect(views.mock.calls.map(([, , k]) => k)).not.toContain(newestKey);
            await new Promise((r) => setTimeout(r, 200));
            await settle();
            expect(p.under()).toBe(newest(ROOM, 3));
            expect(p.scroller().scrollTop).toBe(p.divider()!.offsetTop - 8);
            // What the viewport shows under the divider is read; the newest is not.
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            const read = views.mock.calls.map(([, , k]) => k);
            expect(read).not.toContain(newestKey);
            expect(read.length).toBeGreaterThan(0);
        } finally {
            await p.done();
        }
    });

    it('moves up to the first unread a catch-up running at the opening fills in, and reads nothing till it ends (r14)', async () => {
        const p = await page();
        try {
            const views = vi.spyOn(p.store.api, 'chatView');
            // The room's walk is under way as the chat opens; the first
            // unread message is in the stretch it has yet to fetch.
            p.transport.event('message', 'CatchupStarted', { acc: ACC, jid: ROOM });
            p.transport.readPoint = newest(ROOM, 4);
            p.transport.gap = [newest(ROOM, 3), newest(ROOM, 3)];
            await p.unreadIs(ROOM, 3);
            await p.open(ROOM);
            expect(p.store.history.state.catchupBusy).toBe(true);
            // Drawn across the hole: the divider over the first row past it.
            expect(p.under()).toBe(newest(ROOM, 2));
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            expect(views).not.toHaveBeenCalled();
            // The walk fills it in and ends: the chat is read again.
            p.transport.gap = null;
            p.transport.event('message', 'CatchupDone', { acc: ACC, jid: ROOM, count: 1 });
            await settle();
            await settle();
            expect(p.store.history.state.catchupBusy).toBe(false);
            expect(p.under()).toBe(newest(ROOM, 3));
            expect(p.scroller().scrollTop).toBe(p.divider()!.offsetTop - 8);
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            expect(views).toHaveBeenCalled();
            expect(views.mock.calls.map(([, , k]) => k)).not.toContain(keyOf(p.view.messages.at(-1)));
        } finally {
            await p.done();
        }
    });

    it('reads what shows once a catch-up has held the chat back for long enough (review FR-JS L1)', async () => {
        const p = await page();
        try {
            const views = vi.spyOn(p.store.api, 'chatView');
            // A long first walk covers the chat as it opens, and goes on.
            p.transport.event('message', 'CatchupStarted', { acc: ACC, jid: PAVEL });
            await p.open(PAVEL);
            expect(p.store.history.state.catchupBusy).toBe(true);
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            expect(views).not.toHaveBeenCalled();
            // Fifteen seconds on, still walking: the reader's next look is read.
            const real = Date.now();
            const clock = vi.spyOn(Date, 'now').mockReturnValue(real + 15_001);
            try {
                p.scroller().dispatchEvent(new Event('scroll'));
                await settle();
            } finally {
                clock.mockRestore();
            }
            expect(p.store.history.state.catchupBusy).toBe(true);
            expect(views).toHaveBeenCalled();
        } finally {
            await p.done();
        }
    });

    it('pages back for a first unread message older than the first page', async () => {
        const p = await page();
        try {
            await p.unreadIs(ROOM, 70);
            await p.open(ROOM);
            await settle();
            expect(p.view.messages.length).toBeGreaterThan(70);
            expect(p.under()).toBe(newest(ROOM, 70));
        } finally {
            await p.done();
        }
    });

    it('keeps the bottom when every unread message fits, and still shows the divider', async () => {
        const p = await page();
        try {
            await p.unreadIs(PAVEL, 1);
            await p.open(PAVEL);
            expect(p.under()).toBe(newest(PAVEL, 1));
            expect(p.atBottom()).toBe(true);
        } finally {
            await p.done();
        }
    });

    it('is not drawn for a chat opened with nothing unread', async () => {
        const p = await page();
        try {
            await p.unreadIs(MIRA, 0);
            await p.open(MIRA);
            expect(p.view.messages.length).toBeGreaterThan(0);
            expect(p.divider()).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('stays where it was while the messages are read and more arrive', async () => {
        const p = await page();
        try {
            await p.unreadIs(ROOM, 3);
            await p.open(ROOM);
            const at = p.under();
            // libtacky reads what the screen shows: the count falls to nothing.
            await p.unreadIs(ROOM, 0);
            p.scroller().scrollTop = 100_000;
            p.scroller().dispatchEvent(new Event('scroll'));
            await settle();
            await p.arrive(ROOM, incoming(`${ROOM}/mira`));
            expect(p.under()).toBe(at);
            expect(p.view.shadowRoot!.querySelectorAll('.newmark')).toHaveLength(1);
        } finally {
            await p.done();
        }
    });

    it('goes when a message is sent in the chat', async () => {
        const p = await page();
        try {
            await p.unreadIs(PAVEL, 1);
            await p.open(PAVEL);
            expect(p.divider()).not.toBeNull();
            p.store.send('read it');
            await settle();
            expect(p.divider()).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('goes with a line of ours written on another device, which answers what stood above it', async () => {
        const p = await page();
        try {
            await p.unreadIs(ROOM, 3);
            await p.open(ROOM);
            expect(p.divider()).toBeTruthy();
            await p.arrive(ROOM, incoming(ACC, { is_outgoing: true }));
            expect(p.divider()).toBeNull();
            await p.arrive(ROOM);
            expect(p.divider()).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('moves down to what came after our line of another device, and the arrow counts that alone', async () => {
        const p = await page();
        try {
            await p.unreadIs(ROOM, 3);
            await p.open(ROOM);
            // The reader is up at the divider: what arrives counts on the arrow.
            await p.arrive(ROOM);
            await p.arrive(ROOM);
            const unseen = () => (p.view as unknown as { unseen: number }).unseen;
            expect(unseen()).toBe(2);
            const own = incoming(ACC, { is_outgoing: true });
            const after = incoming(ROOM);
            // Both in one page, as a catch-up brings them.
            const rows = [...p.view.messages, own, after];
            p.view.messages = rows;
            await p.view.updateComplete;
            expect(p.under()).toBe(after.timestamp);
            expect(unseen()).toBe(1);
        } finally {
            await p.done();
        }
    });

    it('goes when the chat is left, and does not come back for a chat reopened with nothing unread', async () => {
        const p = await page();
        try {
            await p.unreadIs(PAVEL, 1);
            await p.open(PAVEL);
            expect(p.divider()).not.toBeNull();
            await p.unreadIs(PAVEL, 0);
            await p.open(MIRA);
            expect(p.divider()).toBeNull();
            await p.open(PAVEL);
            expect(p.view.chat?.jid).toBe(PAVEL);
            expect(p.divider()).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('is not made by messages arriving while the chat is open', async () => {
        const p = await page();
        try {
            await p.unreadIs(MIRA, 0);
            await p.open(MIRA);
            // The entry counts the arrival a moment before the screen reads it.
            await p.unreadIs(MIRA, 1);
            await p.arrive(MIRA);
            await p.arrive(MIRA);
            expect(p.divider()).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('never stands above our own message, a call line, an unreadable run, a notice or a tombstone', async () => {
        const first = incoming(MIRA);
        const rows = [
            incoming(MIRA),
            first,
            incoming(MIRA, { retracted: true }),
            incoming(ACC, { is_outgoing: true }),
            incoming('', { content: { type: 'call', state: 'missed', direction: 'in' } }),
            incoming(MIRA, { unreadable: 'not_for_us' }),
            incoming('', { unreadable: 'run', content: { type: 'unreadable', count: 2 } }),
            incoming(MIRA),
            incoming('', { content: { type: 'omemo_session', jid: MIRA, device: 3, direction: 'out' } }),
        ];
        const view = document.createElement('aim-chat-view') as AimChatView;
        document.body.appendChild(view);
        try {
            view.acc = ACC;
            view.chat = { jid: MIRA, name: 'Mira', groupchat: false, autojoin: false, last_activity: 0, unread: 2, unread_mentions: 0, approved: true, groups: [] };
            await view.updateComplete;
            view.messages = rows;
            await view.updateComplete;
            const mark = view.shadowRoot!.querySelector<HTMLElement>('.newmark')!;
            expect(Number((mark.nextElementSibling as HTMLElement).dataset.ts)).toBe(first.timestamp);
        } finally {
            view.remove();
        }
    });
});
