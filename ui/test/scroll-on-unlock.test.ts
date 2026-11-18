// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { keepLockChat, LOCK_CHAT, reopenLockChat, takeLockChat } from '../src/state/device-lock.js';
import { readViewport, restoreViewport, takeViewport } from '../src/state/chat-viewport.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * The open chat's place over the phone's lock (tester og9jcr2gy,
 * 2026-11-18): "I'm reading (scrolled up into them); I lock the phone; I
 * unlock it — and I'm thrown to the latest messages of the chat". Behind a
 * secure lock screen the Android shell closes the messages as the phone
 * locks and the page reloads (state/device-lock.ts `keepLockChat`,
 * DeviceLock.kt `relock`); the reloaded page opens the chat again. It
 * must open where the reader was, and read nothing they did not see; a
 * reader at the bottom still comes back to the bottom.
 *
 * The reload is a second page -- a new store, a new view -- over the same
 * sessionStorage. happy-dom lays nothing out: every row is ROW pixels
 * tall in a viewport of VIEW, as in chat-follow.test.ts.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROW = 200;
const VIEW = 300;
/** More than a page (state/history.ts PAGE = 50), so a place far up is not in the newest page. */
const EXTRA = 80;

const settle = () => new Promise((r) => setTimeout(r, 30));

class Tapped implements Transport {
    #inner: MockTransport;
    sent: OutboundFrame[] = [];
    constructor(inner: MockTransport) {
        this.#inner = inner;
    }
    start(onFrame: (f: InboundFrame) => void) {
        return this.#inner.start(onFrame);
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        this.#inner.send(frame);
    }
    stop() {
        return this.#inner.stop();
    }
    /** The read points the page told libtacky (`chats view`), by stamp. */
    views(): number[] {
        return this.sent
            .map((f) => f as unknown as [string, string, Record<string, unknown>])
            .filter(([m, n]) => m === 'chats' && n === 'view')
            .map(([, , a]) => Number(a.timestamp ?? 0));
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
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
        return this.matches('[data-ts]') ? ROW : 0;
    },
});

const added = HISTORY[PAVEL]!.length;
{
    // A long chat with Pavel: older rows than the fixture's, plain words.
    const oldest = Math.min(...HISTORY[PAVEL]!.map((m) => m.timestamp));
    const older: Message[] = [];
    for (let i = EXTRA; i > 0; i--) {
        older.push({
            timestamp: oldest - i * 60_000_000,
            is_outgoing: i % 3 === 0,
            from_jid: i % 3 === 0 ? ACC : PAVEL,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: `older ${i}` },
        });
    }
    HISTORY[PAVEL]!.unshift(...older);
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
    /** Opens the chat through `open` (the store's, or the lock's reopen), the view drawn before the rows land. */
    const opening = async (open: () => void) => {
        const was = store.state.openChat;
        open();
        if (!was) await view.updateComplete;
        geometry();
        for (let i = 0; i < 6; i++) await settle();
    };
    /** The reader's own hand: the feed moved to `y`, a wheel turned up first. */
    const scrollTo = async (y: number) => {
        const s = scroller();
        s.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
        s.scrollTop = y;
        s.dispatchEvent(new Event('scroll'));
        await settle();
    };
    /** The row at the top of the viewport: its stamp, and how far below the top it sits. */
    const topRow = () => {
        const s = scroller();
        const rows = [...s.querySelectorAll<HTMLElement>('[data-ts]')];
        const row = rows.find((r) => r.offsetTop + r.offsetHeight > s.scrollTop)!;
        return { ts: Number(row.dataset.ts), offset: row.offsetTop - s.scrollTop };
    };
    const atBottom = () => {
        const s = scroller();
        return s.scrollHeight - s.scrollTop - s.clientHeight < 10;
    };
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, transport, scroller, opening, scrollTo, topRow, atBottom, done };
}

/** The phone locks with the chat open (Android's `__anotherDeviceLocked('relock')`), and the page reloads into a new one. */
async function lockAndReload(before: Awaited<ReturnType<typeof page>>) {
    keepLockChat(before.store);
    await before.done();
    const after = await page();
    await after.opening(() => {
        reopenLockChat(after.store, (acc, jid) => void after.store.openChat(jid, acc || undefined));
    });
    return after;
}

afterEach(() => {
    sessionStorage.clear();
    takeViewport('', '');
});

describe('the open chat over the phone lock', () => {
    it('opens again where the reader was, up in the newest page', async () => {
        const a = await page();
        let b: Awaited<ReturnType<typeof page>> | null = null;
        try {
            await a.opening(() => void a.store.openChat(PAVEL));
            expect(a.atBottom()).toBe(true);
            // A few rows up from the newest, in the middle of a row.
            const y = a.scroller().scrollHeight - VIEW - 5 * ROW - 70;
            await a.scrollTo(y);
            expect(a.atBottom()).toBe(false);
            const was = a.topRow();
            b = await lockAndReload(a);
            expect(b.store.state.openChat).toBe(PAVEL);
            expect(b.atBottom()).toBe(false);
            expect(b.topRow()).toEqual(was);
            // Nothing past what the reader saw was read by the reopen.
            const newest = Math.max(...b.store.state.messages.map((m) => m.timestamp));
            expect(b.transport.views()).not.toContain(newest);
        } finally {
            await (b ?? a).done();
        }
    });

    it('opens again where the reader was, far above the newest page, untinted', async () => {
        const a = await page();
        let b: Awaited<ReturnType<typeof page>> | null = null;
        try {
            await a.opening(() => void a.store.openChat(PAVEL));
            // Paged back past the newest page (`loadOlder` at the top), then read up there.
            for (let i = 0; i < 4; i++) await a.scrollTo(0);
            expect(a.store.state.messages.length).toBeGreaterThan(50);
            await a.scrollTo(3 * ROW + 40);
            const was = a.topRow();
            b = await lockAndReload(a);
            expect(b.atBottom()).toBe(false);
            expect(b.topRow()).toEqual(was);
            expect(b.store.history.state.highlight).toBe('');
            const newest = Math.max(...HISTORY[PAVEL]!.map((m) => m.timestamp));
            expect(b.transport.views()).not.toContain(newest);
        } finally {
            await (b ?? a).done();
        }
    });

    it('comes back to the bottom when the reader was at the bottom', async () => {
        const a = await page();
        let b: Awaited<ReturnType<typeof page>> | null = null;
        try {
            await a.opening(() => void a.store.openChat(PAVEL));
            expect(a.atBottom()).toBe(true);
            expect(readViewport(ACC, PAVEL)).toBeNull();
            b = await lockAndReload(a);
            expect(b.store.state.openChat).toBe(PAVEL);
            expect(b.atBottom()).toBe(true);
        } finally {
            await (b ?? a).done();
        }
    });

    it('keeps the place in sessionStorage beside the chat, and only a well-formed one comes back', () => {
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ acc: ACC, jid: PAVEL, view: { key: 'k', ts: 5, offset: -20 } }));
        expect(takeLockChat()).toEqual({ acc: ACC, jid: PAVEL, view: { key: 'k', ts: 5, offset: -20 } });
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ acc: ACC, jid: PAVEL, view: { key: '', ts: 'x' } }));
        expect(takeLockChat()).toEqual({ acc: ACC, jid: PAVEL });
    });

    it('a kept place goes to the first chat opened, and only if it is that chat', () => {
        restoreViewport(ACC, PAVEL, { key: 'k', ts: 5, offset: 0 });
        expect(takeViewport(ACC, 'mira@example.org')).toBeNull();
        expect(takeViewport(ACC, PAVEL)).toBeNull();
        restoreViewport(ACC, PAVEL, { key: 'k', ts: 5, offset: 0 });
        expect(takeViewport(ACC.toUpperCase(), PAVEL)).toEqual({ key: 'k', ts: 5, offset: 0 });
    });

    it('the fixture is long enough to need the archive', () => {
        expect(HISTORY[PAVEL]!.length).toBe(added + EXTRA);
    });
});
