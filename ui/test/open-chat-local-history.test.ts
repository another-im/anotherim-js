// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_BIG_ROOM, MOCK_READ_POINTS } from '../src/protocol/mock/big-room.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { soon } from './timing.js';

/*
 * A chat opened with new messages shows the history it has stored above
 * them at once (the owner's 0.10.1 on Android, 2026-12-17: two new
 * messages, and above them only "Loading" though the rows were on the
 * phone). libtacky's store had a hole between the read point and the new
 * rows -- a reconnect's, above the chat's newest row then -- so the chat's
 * newest page ended at the hole and the page back asked the archive, the
 * rows below the hole waiting on its answer. The mock keeps such a hole
 * (mock/chat.ts MockHoles) and answers across it only ARCHIVE_MS later:
 * whatever the page draws before that is the store's.
 */

(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

/*
 * happy-dom lays nothing out: as in unread-divider.test.ts every row is ROW
 * pixels tall in a viewport of VIEW, and a row's (or the divider's)
 * offsetTop counts the rows before it -- else the feed sits at its top for
 * good and pages back without end.
 */
const ROW = 200;
const VIEW = 600;

Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-ts], .newmark') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('[data-ts]')) n++;
        return n * ROW;
    },
});

const ARCHIVE_MS = 1500;
/*
 * On a clock of the test's own, 16 ms a frame: what is drawn "before the
 * archive answers" is counted in frames, not in how long a loaded machine
 * took to draw them.
 */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const frame = () => wait(16);

const page = (args: Record<string, unknown>) => soon(opened(args));

async function opened(args: Record<string, unknown>) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 5000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await backend.request('mock', 'bigRoom', { occupants: 5, archiveMs: ARCHIVE_MS, ...args });
    for (let i = 0; i < 3; i++) await frame();
    const asked: { method: string; args: Record<string, unknown> }[] = [];
    const request = backend.request.bind(backend);
    backend.request = ((m: string, f: string, a?: never) => {
        asked.push({ method: `${m}.${f}`, args: { ...((a as Record<string, unknown> | undefined) ?? {}) } });
        return request(m, f, a);
    }) as typeof backend.request;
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
    const root = () => view.shadowRoot!;
    let top = 0;
    /** The geometry, given to the scroller once it is drawn (a chat open). */
    const geometry = () => {
        const el = root().querySelector<HTMLElement & { faked?: boolean }>('.scroll');
        if (!el || el.faked) return;
        el.faked = true;
        Object.defineProperty(el, 'scrollHeight', { get: () => el.querySelectorAll('[data-ts]').length * ROW, configurable: true });
        Object.defineProperty(el, 'clientHeight', { get: () => VIEW, configurable: true });
        Object.defineProperty(el, 'scrollTop', {
            get: () => top,
            set: (v: number) => {
                top = Math.max(0, Math.min(v, el.scrollHeight - VIEW));
            },
            configurable: true,
        });
        el.scrollTo = (o?: ScrollToOptions | number) => {
            el.scrollTop = typeof o === 'number' ? o : (o?.top ?? 0);
        };
    };
    const rows = () => [...root().querySelectorAll<HTMLElement>('[data-ts]')];
    const divider = () => root().querySelector<HTMLElement>('.newmark');
    /** The rows drawn above the divider and under it. */
    const split = () => {
        const all = rows();
        const d = divider();
        if (!d) return { above: 0, below: 0 };
        const above = all.filter((r) => r.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING).length;
        return { above, below: all.length - above };
    };
    /** The older-history pill saying Loading (or Offline): what the owner saw above the new rows. */
    const loading = () => root().querySelector('.older:not(.net)');
    const readTs = MOCK_READ_POINTS.get(MOCK_BIG_ROOM) ?? 0;
    const under = () => Number((divider()?.nextElementSibling as HTMLElement | null)?.dataset.ts ?? 0);
    /** The stored row right after the read point: the first unread. */
    const firstUnread = () =>
        store.state.messages
            .map((m) => m.timestamp)
            .filter((t) => t > readTs)
            .sort((a, b) => a - b)[0] ?? 0;
    const frames = async (n: number) => {
        for (let i = 0; i < n; i++) {
            geometry();
            await frame();
            await view.updateComplete;
        }
    };
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, asked, rows, divider, split, loading, readTs, under, firstUnread, frames, done };
}

type Page = Awaited<ReturnType<typeof opened>>;

/** Frames until the first one with a row drawn (the first paint). */
async function firstPaint(p: Page): Promise<void> {
    for (let i = 0; i < 60; i++) {
        await p.frames(1);
        if (p.rows().length) return;
    }
    throw new Error('the chat never drew a row');
}

describe('a chat opened with new messages over a hole in the store', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('draws the stored rows above the "New messages" divider within a frame of the first paint, with no Loading', async () => {
        // 300 stored and read, a reconnect's hole above them, 2 new.
        const p = await page({ messages: 302, unread: 2, hole: 'read' });
        try {
            const t0 = performance.now();
            void p.store.openChat(MOCK_BIG_ROOM);
            await p.view.updateComplete;
            await firstPaint(p);
            await p.frames(1);
            expect(performance.now() - t0).toBeLessThan(ARCHIVE_MS / 2);
            const { above, below } = p.split();
            expect(below).toBe(2);
            // The store's rows down from the read point, the archive not yet asked back.
            expect(above).toBeGreaterThanOrEqual(25);
            expect(p.under()).toBe(p.firstUnread());
            expect(p.loading()).toBeNull();
            // Never Loading while the archive is still to answer for the hole.
            while (performance.now() - t0 < ARCHIVE_MS * 0.8) {
                await p.frames(1);
                expect(p.loading()).toBeNull();
                expect(p.split().below).toBe(2);
            }
            // The hole is read from the archive meanwhile, where it is, not as a page back.
            const back = p.asked.filter((a) => a.method === 'message.history' && a.args.before !== undefined);
            expect(back.some((a) => Number(a.args.before) === p.firstUnread())).toBe(true);
            // Once it answered, the divider still stands between the old rows and the new.
            await wait(ARCHIVE_MS);
            await p.frames(1);
            expect(p.split().below).toBe(2);
            expect(p.split().above).toBeGreaterThanOrEqual(25);
        } finally {
            await p.done();
        }
    });

    it("a big backlog jumps once to its read point: the divider there, the rows above it the store's", async () => {
        // 300 read, 150 new, a capped catch-up's hole under the newest page.
        const p = await page({ messages: 450, unread: 150, hole: 'peek' });
        try {
            const t0 = performance.now();
            void p.store.openChat(MOCK_BIG_ROOM);
            await p.view.updateComplete;
            await firstPaint(p);
            for (let i = 0; i < 3 && !p.divider(); i++) await p.frames(1);
            expect(performance.now() - t0).toBeLessThan(ARCHIVE_MS / 2);
            expect(p.asked.filter((a) => a.method === 'message.goto')).toHaveLength(1);
            expect(p.under()).toBe(p.firstUnread());
            expect(p.split().above).toBeGreaterThanOrEqual(25);
            expect(p.loading()).toBeNull();
        } finally {
            await p.done();
        }
    });

    it('a big backlog over a hole above its read point: the rows above come from the store, the divider once the rows past it are in', async () => {
        const p = await page({ messages: 450, unread: 150, hole: 'read' });
        try {
            const t0 = performance.now();
            void p.store.openChat(MOCK_BIG_ROOM);
            await p.view.updateComplete;
            await firstPaint(p);
            await p.frames(3);
            expect(performance.now() - t0).toBeLessThan(ARCHIVE_MS / 2);
            expect(p.asked.filter((a) => a.method === 'message.goto')).toHaveLength(1);
            // The jump landed on the read point: the rows there and below are the store's.
            const drawn = p.rows().map((r) => Number(r.dataset.ts));
            expect(drawn).toContain(p.readTs);
            expect(drawn.filter((t) => t <= p.readTs).length).toBeGreaterThanOrEqual(25);
            expect(p.loading()).toBeNull();
            // The rows past it come across the hole, the divider over the first.
            await wait(ARCHIVE_MS + 200);
            await p.frames(3);
            expect(p.divider()).not.toBeNull();
            expect(p.under()).toBe(p.firstUnread());
            expect(p.split().above).toBeGreaterThanOrEqual(25);
        } finally {
            await p.done();
        }
    });
});
