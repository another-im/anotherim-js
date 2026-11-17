// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import { AimChatView } from '../src/views/chat-view.js';

/*
 * The on-screen keyboard and a feed scrolled up (the user, 2026-10-31:
 * "it correctly works if chat is scrolled bottom down; but if it is not,
 * then showing keyboard up keeps the current focused message hidden"):
 * the keys shrink the scroller from below, and the feed moves by the
 * height lost so what sat at the bottom of the view stays there, and back
 * as they go. Held to the bottom nothing changes; a desktop window (no
 * keyboard pops) and a change of width keep scrollTop as before.
 *
 * Copied from chat-follow.test.ts: the feed's following rules (the class comment of chat-view.ts): a row
 * arriving while the reader is at the bottom, or typing, takes the feed
 * down; one arriving while they read history leaves the viewport alone and
 * counts on the arrow's badge; our own message from here goes down whatever
 * the reader was doing; reaching the bottom, the arrow and a chat change
 * clear the count.
 *
 * happy-dom lays nothing out, so the scroller is given a geometry of its
 * own: every row ROW pixels tall, a viewport of VIEW, a `scrollTop` that
 * clamps as a browser's does, and a `scrollTo` that lands at once.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROW = 200;
let VIEW = 300;
let WIDTH = 400;

/**
 * The real setTimeout, for the page's real turns to draw.
 */
const realSetTimeout = globalThis.setTimeout;
const settle = () => new Promise((r) => realSetTimeout(r, 30));

/** The mock, with a way to deliver an event of the test's own into the backend. */
class Tapped implements Transport {
    #inner: MockTransport;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    constructor(inner: MockTransport) {
        this.#inner = inner;
    }
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
        return this.#inner.start(onFrame);
    }
    send(frame: OutboundFrame) {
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

let stamp = 1_900_000_000_000_000;

/**
 * happy-dom has no ResizeObserver; the view holds the feed to the bottom
 * through one, so a stand-in keeps the callback for the test to fire as a
 * browser would after content grew.
 */
class FakeResizeObserver {
    static last: FakeResizeObserver | null = null;
    cb: ResizeObserverCallback;
    targets: Element[] = [];
    constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
    }
    observe(el: Element) {
        this.targets.push(el);
        // The view's own; the composer watches its own width with another.
        if (el.localName !== 'aim-composer') FakeResizeObserver.last = this;
    }
    unobserve() {}
    disconnect() {
        this.targets = [];
    }
    fire() {
        this.cb([], this as unknown as ResizeObserver);
    }
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;

/*
 * The same geometry for a row's place: a row, or the "New messages"
 * divider, sits ROW pixels below each row drawn before it (the divider
 * itself takes no height), so a placement that reads offsetTop -- the
 * divider's, the anchor's -- reads what a browser would.
 */
Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-ts], .newmark') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('[data-ts]')) n++;
        return n * ROW;
    },
});

function incoming(over: Partial<Message> = {}): Message {
    return {
        timestamp: (stamp += 1_000_000),
        is_outgoing: false,
        from_jid: PAVEL,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'another one' },
        ...over,
    };
}

async function page(jid = PAVEL) {
    const transport = new Tapped(new MockTransport({ autoScript: false }));
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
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
    await settle();

    const el = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const height = () => el.querySelectorAll('[data-ts]').length * ROW;
    // Where opening the chat left it: at the newest row.
    let top = Math.max(0, height() - VIEW);
    Object.defineProperty(el, 'scrollHeight', { get: height, configurable: true });
    Object.defineProperty(el, 'clientHeight', { get: () => VIEW, configurable: true });
    Object.defineProperty(el, 'clientWidth', { get: () => WIDTH, configurable: true });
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
    const scrolled = async () => {
        el.dispatchEvent(new Event('scroll'));
        await settle();
    };
    // The open's own scroll, as a browser reports it once laid out, and
    // the observer's first look at the scroller, as a browser's on observe.
    await scrolled();
    FakeResizeObserver.last?.fire();
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 10;
    const toBottom = async () => {
        el.scrollTop = el.scrollHeight;
        await scrolled();
    };
    // Up in the history, but not so far up that the older-page threshold asks for more.
    const up = async () => {
        el.scrollTop = 500;
        await scrolled();
    };
    const arrive = async (m: Message = incoming()) => {
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, timestamp: m.timestamp, message: m as unknown as JsonValue });
        await settle();
    };
    const latest = () => view.shadowRoot!.querySelector<HTMLButtonElement>('.latest');
    const badge = () => latest()?.querySelector('.badge')?.textContent?.trim() ?? '';
    const composer = () => view.shadowRoot!.querySelector('aim-composer')!;
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, el, transport, atBottom, toBottom, up, scrolled, arrive, latest, badge, composer, done };
}

/** A phone's width, for `keyboardPops`; restored after. */
async function onPhone<T>(fn: () => Promise<T>, width = 400): Promise<T> {
    const was = window.innerWidth;
    (window as { innerWidth: number }).innerWidth = width;
    try {
        return await fn();
    } finally {
        (window as { innerWidth: number }).innerWidth = was;
        VIEW = 300;
        WIDTH = 400;
    }
}

/** The bottom edge of the viewport, in content pixels. */
const edge = (el: HTMLElement) => el.scrollTop + el.clientHeight;

describe('the on-screen keyboard keeps the bottom of the view in sight', () => {
    it('scrolled up: the keys coming move the feed by the height lost, going back by the same', async () => {
        await onPhone(async () => {
            const p = await page();
            p.el.dispatchEvent(new Event('wheel'));
            await p.up();
            expect(p.atBottom()).toBe(false);
            const ro = FakeResizeObserver.last!;
            expect(ro.targets).toContain(p.el);
            const bottom = edge(p.el);
            // The keyboard comes up: the scroller loses 120px from below.
            VIEW = 180;
            ro.fire();
            await p.scrolled();
            expect(edge(p.el)).toBe(bottom);
            expect(p.el.scrollTop).toBe(620);
            // It goes down again: the feed is back where it was.
            VIEW = 300;
            ro.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(500);
            expect(edge(p.el)).toBe(bottom);
            await p.done();
        });
    });

    it('near the bottom it keeps its distance from it, and the top clamps as the keys go', async () => {
        await onPhone(async () => {
            const p = await page();
            p.el.dispatchEvent(new Event('wheel'));
            p.el.scrollTop = p.el.scrollHeight - VIEW - 50;
            await p.scrolled();
            const ro = FakeResizeObserver.last!;
            VIEW = 180;
            ro.fire();
            await p.scrolled();
            expect(p.el.scrollHeight - edge(p.el)).toBe(50);
            // Read up to the first row with the keys up, then they go:
            // scrollTop cannot go under 0.
            p.el.scrollTop = 60;
            await p.scrolled();
            VIEW = 300;
            ro.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(0);
            await p.done();
        });
    });

    it('at the bottom nothing changes: the feed stays on the newest row', async () => {
        await onPhone(async () => {
            const p = await page();
            await p.toBottom();
            const ro = FakeResizeObserver.last!;
            VIEW = 180;
            ro.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
            VIEW = 300;
            ro.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
            await p.done();
        });
    });

    it('a turn of the phone (the width changing too) keeps scrollTop', async () => {
        await onPhone(async () => {
            const p = await page();
            p.el.dispatchEvent(new Event('wheel'));
            await p.up();
            const ro = FakeResizeObserver.last!;
            VIEW = 180;
            WIDTH = 700;
            ro.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(500);
            await p.done();
        });
    });

    it('a desktop window shorter by hand keeps scrollTop, as before', async () => {
        const was = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 1200;
        try {
            const p = await page();
            p.el.dispatchEvent(new Event('wheel'));
            await p.up();
            const ro = FakeResizeObserver.last!;
            VIEW = 180;
            ro.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(500);
            await p.done();
        } finally {
            (window as { innerWidth: number }).innerWidth = was;
            VIEW = 300;
        }
    });
});
