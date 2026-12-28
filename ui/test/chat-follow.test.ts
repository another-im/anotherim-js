// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { mockId } from '../src/protocol/mock/ids.js';
import { keyOf } from '../src/protocol/message-key.js';
import { Store } from '../src/state/store.js';
import { VIEW_EVERY_MS, chatScreen } from '../src/state/chat-screen.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import { AimChatView } from '../src/views/chat-view.js';
import { waitUntil } from './timing.js';

/*
 * The feed's following rules (the class comment of chat-view.ts): a row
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
const ROOM = 'tacky@conference.another.im';
const ROW = 200;
const VIEW = 300;

/**
 * The real setTimeout, kept before any test fakes it: the day pill's linger
 * is run on fake timers, and the page still needs real turns to draw.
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
    const unsync = store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    await settle();

    const el = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const height = () => el.querySelectorAll('[data-ts]').length * ROW;
    // Where opening the chat left it: at the newest row.
    let top = Math.max(0, height() - VIEW);
    Object.defineProperty(el, 'scrollHeight', { get: height, configurable: true });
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
    const scrolled = async () => {
        el.dispatchEvent(new Event('scroll'));
        await settle();
    };
    // The open's own scroll, as a browser reports it once laid out.
    await scrolled();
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
    return { store, view, el, transport, atBottom, toBottom, up, scrolled, arrive, latest, badge, composer, unsync, done };
}

describe('the chat feed follows, holds and counts', () => {
    it('glides to a message arriving while the reader is at the bottom', async () => {
        const p = await page();
        await p.toBottom();
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        const rows = p.el.querySelectorAll('aim-message-row').length;
        await p.arrive();
        expect(p.el.querySelectorAll('aim-message-row')).toHaveLength(rows + 1);
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.done();
    });

    it('stays on the bottom when a row grows after the scroll, until the reader moves the feed', async () => {
        const p = await page();
        await p.toBottom();
        await p.arrive();
        expect(p.atBottom()).toBe(true);
        const ro = FakeResizeObserver.last!;
        expect(ro.targets).toContain(p.el);
        expect(ro.targets.some((t) => t.classList.contains('rows'))).toBe(true);
        // A picture in the newest row decodes: the content is taller than
        // the scroll aimed at.
        const base = Object.getOwnPropertyDescriptor(p.el, 'scrollHeight')!.get as () => number;
        let extra = 0;
        Object.defineProperty(p.el, 'scrollHeight', { get: () => base() + extra, configurable: true });
        extra = 120;
        expect(p.atBottom()).toBe(false);
        ro.fire();
        await p.scrolled();
        expect(p.atBottom()).toBe(true);
        // The reader scrolls up by hand: growth no longer moves them.
        p.el.dispatchEvent(new Event('wheel'));
        await p.up();
        extra = 240;
        ro.fire();
        expect(p.el.scrollTop).toBe(500);
        // A row arriving while they are up holds too, and counts.
        await p.arrive();
        expect(p.el.scrollTop).toBe(500);
        expect(p.badge()).toBe('1');
        await p.done();
    });

    it('counts a row that arrives with its chat entry updated in the same update', async () => {
        // A live message brings the chat's own entry with it (its last
        // message, its unread count): the mock's `#touch`, tacky's chatlist
        // Item. The count must not hang on the chat property standing still
        // (it was an `else` of the entry's branch, and never counted in the
        // browser).
        const p = await page();
        await p.up();
        expect(p.badge()).toBe('');
        const m = incoming();
        const chat = p.store.state.chats.find((c) => c.jid === PAVEL)!;
        p.transport.event('chatlist', 'Item', {
            acc: ACC,
            item: { ...chat, last_activity: m.timestamp, last_message: m, unread: 1 } as unknown as JsonValue,
        });
        p.transport.event('message', 'New', { acc: ACC, jid: PAVEL, timestamp: m.timestamp, message: m as unknown as JsonValue });
        await settle();
        expect(p.el.scrollTop).toBe(500);
        expect(p.badge()).toBe('1');
        await p.done();
    });

    it('holds the viewport while the reader is up in the history, and counts on the arrow', async () => {
        const p = await page();
        await p.up();
        expect(p.atBottom()).toBe(false);
        expect(p.latest()).not.toBeNull();
        expect(p.badge()).toBe('');
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message');
        await p.arrive();
        expect(p.el.scrollTop).toBe(500);
        expect(p.badge()).toBe('1');
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message, 1 new');
        await p.arrive();
        expect(p.el.scrollTop).toBe(500);
        expect(p.badge()).toBe('2');
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message, 2 new');
        // An edit, a reaction, a receipt: not news.
        const [a] = HISTORY[PAVEL]!;
        await p.arrive({ ...a!, id: mockId(a!.timestamp), content: { type: 'text', body: 'corrected' }, edited: true });
        expect(p.badge()).toBe('2');
        // Our own row from another device: what stands above it was read there.
        await p.arrive(incoming({ is_outgoing: true, from_jid: ACC }));
        expect(p.badge()).toBe('');
        await p.done();
    });

    it("does not count an archive's tombstone that lands as a row of its own, and draws it as a removed message", async () => {
        const p = await page();
        await p.up();
        // libtacky 1.2.26: a XEP-0424/0425 tombstone met in the archive, whose
        // message was never stored here, is a <New> row already retracted.
        const tomb = incoming({ retracted: true, moderated_by: `${ROOM}/Mod`, retract_reason: 'spam', content: { type: 'text', body: '' } });
        await p.arrive(tomb);
        expect(p.badge()).toBe('');
        const row = [...p.el.querySelectorAll<HTMLElement>('[data-ts]')].find((r) => r.dataset.ts === String(tomb.timestamp));
        expect(row).toBeDefined();
        const drawn = row!.matches('aim-message-row') ? row! : row!.querySelector('aim-message-row')!;
        await (drawn as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
        expect(drawn.shadowRoot!.textContent).toContain('Removed by Mod: spam');
        await p.arrive();
        expect(p.badge()).toBe('1');
        await p.done();
    });

    it('keeps the reader on the nearest row by time when the row at the top leaves the window (review 2026-11-08 J2)', async () => {
        const p = await page();
        await p.up();
        const keys = [...p.el.querySelectorAll<HTMLElement>('[data-ts]')].map((r) => r.dataset.key!);
        expect(keys.length).toBeGreaterThan(5);
        // happy-dom gives a row no height, so the top row the view measures
        // is the first below 500: the fourth, at 600, 100 px into the viewport.
        const top = keys.findIndex((_, i) => i * ROW > 500);
        expect(top).toBe(3);
        // The window read again without it and without the two rows at the
        // start: the row after it is the nearest by time, now the second.
        const gone = new Set([keys[0], keys[1], keys[top]]);
        // The view's own window from here on: no store patch draws the full one over it.
        p.unsync();
        p.view.messages = p.view.messages.filter((m) => !gone.has(keyOf(m)));
        await p.view.updateComplete;
        await settle();
        // At 200 now, and 100 px into the viewport as the row it replaces
        // was; before, the viewport stayed at 500, two rows further on.
        expect(p.el.scrollTop).toBe(100);
        await p.done();
    });

    it('lets go of the bottom when the scrollbar takes the reader up, with no wheel or pointer event', async () => {
        const p = await page();
        await p.toBottom();
        await p.arrive();
        const ro = FakeResizeObserver.last!;
        const base = Object.getOwnPropertyDescriptor(p.el, 'scrollHeight')!.get as () => number;
        let extra = 0;
        Object.defineProperty(p.el, 'scrollHeight', { get: () => base() + extra, configurable: true });
        // A scrollbar dragged sends the page a scroll and nothing else.
        await p.up();
        extra = 120;
        ro.fire();
        expect(p.el.scrollTop).toBe(500);
        await p.arrive();
        expect(p.el.scrollTop).toBe(500);
        expect(p.badge()).toBe('1');
        await p.done();
    });

    it('leaves a reader typing up in the history where they are until a newer row comes', async () => {
        const p = await page();
        await p.up();
        const area = p.composer().shadowRoot!.querySelector('textarea')!;
        area.focus();
        area.value = 'on my way';
        area.dispatchEvent(new Event('input'));
        // A redraw that brings no new row: an edit of an old one.
        const [a] = HISTORY[PAVEL]!;
        await p.arrive({ ...a!, id: mockId(a!.timestamp), content: { type: 'text', body: 'corrected' }, edited: true });
        expect(p.el.scrollTop).toBe(500);
        p.view.requestUpdate();
        await p.view.updateComplete;
        expect(p.el.scrollTop).toBe(500);
        await p.arrive();
        expect(p.atBottom()).toBe(true);
        await p.done();
    });

    it('follows while the reader is typing an answer up in the history', async () => {
        const p = await page();
        await p.up();
        const area = p.composer().shadowRoot!.querySelector('textarea')!;
        area.focus();
        area.value = 'on my way';
        area.dispatchEvent(new Event('input'));
        await p.arrive();
        expect(p.atBottom()).toBe(true);
        expect(p.badge()).toBe('');
        await p.done();
    });

    it('goes to the bottom on our own message from here, and drops the count', async () => {
        const p = await page();
        await p.up();
        await p.arrive();
        expect(p.badge()).toBe('1');
        const area = p.composer().shadowRoot!.querySelector('textarea')!;
        area.value = 'sent from here';
        area.dispatchEvent(new Event('input'));
        p.composer().shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle();
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.done();
    });

    it('takes every send path down: files, a voice note, a forward into this chat', async () => {
        const p = await page();
        // The uploads themselves go nowhere here; the send is reported before
        // they start. The PUT is an XMLHttpRequest (protocol/http.ts), which
        // happy-dom would really send to its default origin and print twenty
        // ECONNREFUSED dumps around the passing test (review 2026-09-28, L6):
        // one that fails at once instead.
        vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
        class OfflineXhr extends EventTarget {
            upload = new EventTarget();
            responseType = '';
            timeout = 0;
            status = 0;
            statusText = '';
            response = null;
            open() {}
            setRequestHeader() {}
            abort() {}
            send() {
                setTimeout(() => this.dispatchEvent(new Event('error')), 0);
            }
        }
        vi.stubGlobal('XMLHttpRequest', OfflineXhr);
        // Each send played out to its end before the next is tried: the
        // upload refused (offline), the forward's row in -- what comes of a
        // send after the 30 ms settle would otherwise land in the next round,
        // after its scroll up, and take the feed down again before the
        // arrival it counts.
        const uploadFailed = () => !!p.store.state.uploads.at(-1)?.error;
        const rows = () => p.store.state.messages.length;
        let before = 0;
        for (const [send, played] of [
            [() => p.store.sendFile([new File(['x'], 'x.txt', { type: 'text/plain' })]), uploadFailed],
            [() => p.store.sendVoice(new Blob(['x'], { type: 'audio/ogg' }), 1200), uploadFailed],
            [() => p.store.forward(ACC, ROOM, mockId(HISTORY[ROOM]![0]!.timestamp), PAVEL), () => rows() > before],
        ] as const) {
            await p.up();
            await p.arrive();
            expect(p.badge()).toBe('1');
            before = rows();
            send();
            await settle();
            expect(p.atBottom()).toBe(true);
            expect(p.latest()).toBeNull();
            await waitUntil(() => played() && p.store.backend.pendingCount === 0);
            await settle();
        }
        // A forward elsewhere is not this chat's business.
        await p.up();
        p.store.forward(ACC, PAVEL, mockId(HISTORY[PAVEL]![0]!.timestamp), ROOM);
        await waitUntil(() => p.store.backend.pendingCount === 0);
        await settle();
        expect(p.el.scrollTop).toBe(500);
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        await p.done();
    });

    it('clears the count on reaching the bottom by hand, and on the arrow', async () => {
        const p = await page();
        await p.up();
        await p.arrive();
        expect(p.badge()).toBe('1');
        await p.toBottom();
        expect(p.latest()).toBeNull();
        await p.up();
        await p.arrive();
        expect(p.badge()).toBe('1');
        p.latest()!.click();
        await settle();
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.done();
    });

    it('starts the count over on a chat change', async () => {
        const p = await page();
        await p.up();
        await p.arrive();
        await p.arrive();
        expect(p.badge()).toBe('2');
        await p.store.openChat(ROOM);
        await settle();
        expect(p.view.chat?.jid).toBe(ROOM);
        await p.store.openChat(PAVEL);
        await settle();
        // Back at the newest row of a freshly opened chat: no arrow, nothing counted.
        expect(p.latest()).toBeNull();
        await p.up();
        expect(p.badge()).toBe('');
        await p.done();
    });

    // Review 2026-09-28 (reviews/2026-09-28/another-im-js.md, finding M1):
    // the observer was attached once per connection, so a scroller rebuilt
    // after the pane was emptied (an account switch) was never observed and
    // the hold no longer corrected growth. The view now observes the
    // scroller it has, not the one it had.
    it('keeps the hold after the pane was emptied and a chat opened again', async () => {
        const p = await page();
        try {
            await p.toBottom();
            expect(FakeResizeObserver.last!.targets).toContain(p.el);
            const entry = p.view.chat;
            p.view.chat = null;
            await p.view.updateComplete;
            expect(p.view.shadowRoot!.querySelector('.scroll')).toBeNull();
            p.view.chat = entry;
            await p.view.updateComplete;
            await settle();
            const el = p.view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
            expect(el).not.toBe(p.el);
            const ro = FakeResizeObserver.last!;
            expect(ro.targets).toContain(el);
            expect(ro.targets.some((t) => t.classList.contains('rows') && t.isConnected)).toBe(true);
            // The detached scroller was let go, not kept beside the new one.
            expect(ro.targets).not.toContain(p.el);
            expect(ro.targets.some((t) => !t.isConnected)).toBe(false);
        } finally {
            await p.done();
        }
    });

    it('reads the exact count past ninety-nine', async () => {
        const p = await page();
        await p.up();
        // Delivered in one go: one render for the lot, and the count is of rows, not renders.
        for (let i = 0; i < 100; i++) void p.arrive();
        await settle();
        expect(p.badge()).toBe('100');
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message, 100 new');
        expect(p.el.scrollTop).toBe(500);
        await p.done();
    });
});

/*
 * Opening a chat ends at its newest row, whatever the reader did in the chat
 * before, and stays there while the rows settle -- a picture decoding, a
 * body decrypted, a preview drawn -- until the reader scrolls the feed
 * themselves (the user: "when we opening chat, we need forcely scroll to the
 * end. now it sometimes not to the end"). A jump to a message is not opening
 * a chat: it lands on its message.
 */
describe('opening a chat', () => {
    /*
     * The room is opened read: a chat with more unread than the viewport
     * holds opens at its "New messages" divider (unread-divider.test.ts),
     * and these are about the newest row.
     */
    async function read(p: Awaited<ReturnType<typeof page>>, jid: string) {
        const chat = p.store.state.chats.find((c) => c.jid === jid)!;
        p.transport.event('chatlist', 'Item', { acc: ACC, item: { ...chat, unread: 0, unread_mentions: 0 } as unknown as JsonValue });
        await settle();
        expect(p.store.state.chats.find((c) => c.jid === jid)?.unread).toBe(0);
    }

    /** The scroller's content made taller by `by`, as a row growing after its first draw makes it. */
    function grow(el: HTMLElement) {
        const base = Object.getOwnPropertyDescriptor(el, 'scrollHeight')!.get as () => number;
        let extra = 0;
        Object.defineProperty(el, 'scrollHeight', { get: () => base() + extra, configurable: true });
        return (by: number) => {
            extra += by;
        };
    }

    /**
     * happy-dom's `scrollIntoView` does nothing: a stand-in that records the
     * row and puts it at the top of the viewport, as a browser would, and
     * sends no scroll event -- that comes a frame later in a browser.
     */
    function landing(el: HTMLElement) {
        const landed: string[] = [];
        // Where the viewport was put before the jump landed: a stop at the
        // bottom on the way is a flash of the wrong rows, and a jump that
        // waited on some later redraw to land at all.
        const before: number[] = [];
        const top = Object.getOwnPropertyDescriptor(el, 'scrollTop')!;
        Object.defineProperty(el, 'scrollTop', {
            get: top.get,
            set: (v: number) => {
                top.set!.call(el, v);
                if (!landed.length) before.push(el.scrollTop);
            },
            configurable: true,
        });
        const was = HTMLElement.prototype.scrollIntoView;
        HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
            landed.push(this.dataset.ts ?? '');
            el.scrollTop = 0;
        };
        return { landed, before, restore: () => (HTMLElement.prototype.scrollIntoView = was) };
    }

    it('ends at the newest row, even when a row grew before the scroll handler ran', async () => {
        const p = await page();
        try {
            await read(p, ROOM);
            // Up in the chat being left.
            p.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
            await p.up();
            await p.store.openChat(ROOM);
            await settle();
            expect(p.view.chat?.jid).toBe(ROOM);
            expect(p.atBottom()).toBe(true);
            // A picture decodes in the frame between the open's own scroll
            // and the handler that reads it; the observer runs after that.
            const more = grow(p.el);
            more(120);
            await p.scrolled();
            FakeResizeObserver.last!.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
            // The chat already open, opened again (a notification for it).
            p.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
            await p.up();
            await p.store.openChat(ROOM);
            await settle();
            more(120);
            await p.scrolled();
            FakeResizeObserver.last!.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
        } finally {
            await p.done();
        }
    });

    it('stays at the bottom while the content grows after the chat opened', async () => {
        const p = await page();
        try {
            await read(p, ROOM);
            await p.store.openChat(ROOM);
            await settle();
            expect(p.atBottom()).toBe(true);
            const ro = FakeResizeObserver.last!;
            const more = grow(p.el);
            // A body decrypted, then a redraw (a receipt, a presence) before
            // the observer has had its turn: the redraw measures the feed off
            // the bottom, and must not take that for the reader leaving.
            more(240);
            p.view.requestUpdate();
            await settle();
            ro.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
            // And again, the next picture, and the next.
            for (let i = 0; i < 3; i++) {
                more(150);
                ro.fire();
                await p.scrolled();
                expect(p.atBottom()).toBe(true);
            }
        } finally {
            await p.done();
        }
    });

    it('lets go when the reader scrolls up themselves, not on a click or a copy', async () => {
        const p = await page();
        try {
            await read(p, ROOM);
            await p.store.openChat(ROOM);
            await settle();
            const ro = FakeResizeObserver.last!;
            const more = grow(p.el);
            // A click on a row, a copy, a wheel turned down at the bottom: no
            // scroll up, so nothing lets go.
            p.el.querySelector('[data-ts]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            p.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true }));
            p.el.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
            more(200);
            ro.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
            // The wheel turned up: let go, and growth leaves the reader be.
            p.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
            await p.up();
            more(300);
            ro.fire();
            p.view.requestUpdate();
            await settle();
            expect(p.el.scrollTop).toBe(500);
            // The scrollbar alone: a scroll up and nothing else.
            await p.toBottom();
            more(100);
            ro.fire();
            await p.scrolled();
            expect(p.atBottom()).toBe(true);
            await p.up();
            more(300);
            ro.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(500);
        } finally {
            await p.done();
        }
    });

    it('lands a jump made straight after the switch on its message, and leaves it there', async () => {
        const p = await page();
        const l = landing(p.el);
        try {
            const target = HISTORY[ROOM]![1]!.timestamp;
            void p.store.openChat(ROOM);
            p.store.history.gotoTimestamp(target, 'local');
            await settle();
            expect(l.landed).toEqual([String(target)]);
            // Straight there: never by the bottom of the rows it landed among.
            expect(Math.max(0, ...l.before)).toBe(0);
            expect(p.el.scrollTop).toBe(0);
            // The rows settle before the scroll handler has run: the jump
            // let go of the bottom itself.
            const more = grow(p.el);
            more(200);
            FakeResizeObserver.last!.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(0);
            // A jump inside the chat already open, from its bottom, likewise.
            await p.toBottom();
            const older = p.view.messages[0]!.timestamp;
            p.store.history.gotoTimestamp(older, 'local');
            await settle();
            expect(l.landed.at(-1)).toBe(String(older));
            more(200);
            FakeResizeObserver.last!.fire();
            await p.scrolled();
            expect(p.el.scrollTop).toBe(0);
        } finally {
            l.restore();
            await p.done();
        }
    });
});

describe('<aim-composer>.typing', () => {
    it('is words in the box with the caret in it, and nothing else', async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        await c.updateComplete;
        const area = c.shadowRoot!.querySelector('textarea')!;
        expect(c.typing).toBe(false);
        area.focus();
        expect(c.typing).toBe(false);
        area.value = 'a';
        expect(c.typing).toBe(true);
        area.blur();
        expect(c.typing).toBe(false);
        c.remove();
    });
});

describe('a paste the webview handed over empty', () => {
    const png = new Uint8Array([137, 80, 78, 71]);

    let lastPaste: Event | null = null;

    async function pasted(c: HTMLElementTagNameMap['aim-composer'], types: string[], text = '', files: File[] = []) {
        const attached: File[][] = [];
        c.addEventListener('attach', (e) => attached.push((e as CustomEvent<{ files: File[] }>).detail.files));
        const ev = new Event('paste', { bubbles: true, cancelable: true });
        const getData = (type: string) => (type === 'text/plain' ? text : '');
        Object.defineProperty(ev, 'clipboardData', { value: { files, items: [], types, getData } });
        lastPaste = ev;
        c.shadowRoot!.querySelector('textarea')!.dispatchEvent(ev);
        await new Promise((r) => setTimeout(r, 0));
        return attached;
    }

    it("never pastes the blob: address a picture copied from the viewer leaves as its text", async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        c.clipboardImage = async () => png;
        await c.updateComplete;
        const address = 'blob:tauri://localhost/5d35af14-6d43-4ab3-a36e-23a6e7b4bd74';
        // Only the address on the page's side: the picture comes from the host.
        const fromHost = await pasted(c, ['text/plain'], address);
        expect(lastPaste!.defaultPrevented).toBe(true);
        expect(fromHost).toHaveLength(1);
        expect(fromHost[0]![0]!.type).toBe('image/png');
        // The picture and the address both handed over: the picture alone.
        const file = new File([png as BlobPart], 'image.png', { type: 'image/png' });
        const both = await pasted(c, ['Files', 'text/plain'], address, [file]);
        expect(lastPaste!.defaultPrevented).toBe(true);
        expect(both).toEqual([[file]]);
        // Words that only mention one are words.
        await pasted(c, ['text/plain'], `see ${address}`);
        expect(lastPaste!.defaultPrevented).toBe(false);
        c.remove();
    });

    it('asks the host for the picture on its clipboard and attaches it as a PNG', async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        c.clipboardImage = async () => png;
        await c.updateComplete;
        const attached = await pasted(c, []);
        expect(attached).toHaveLength(1);
        expect(attached[0]![0]!.type).toBe('image/png');
        expect(attached[0]![0]!.name).toMatch(/^paste-.*\.png$/);
        expect(attached[0]![0]!.size).toBe(png.length);
        c.remove();
    });

    it('leaves a text paste to the browser, and attaches nothing when the host has no picture', async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        let asked = 0;
        c.clipboardImage = async () => {
            asked++;
            return null;
        };
        await c.updateComplete;
        expect(await pasted(c, ['text/plain'])).toHaveLength(0);
        expect(asked).toBe(0);
        expect(await pasted(c, [])).toHaveLength(0);
        expect(asked).toBe(1);
        c.remove();
    });

    it('asks the host when the paste names a picture with words beside it and no file, and pastes no words', async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        c.clipboardImage = async () => png;
        await c.updateComplete;
        // An image copied in a browser on Wayland: its alt text or address
        // as text/plain, the image/png type and no file.
        const attached = await pasted(c, ['text/html', 'text/plain', 'image/png'], 'A cat');
        expect(lastPaste!.defaultPrevented).toBe(true);
        expect(attached).toHaveLength(1);
        expect(attached[0]![0]!.type).toBe('image/png');
        c.remove();
    });

    it('does nothing in a browser, where no host clipboard is offered', async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        await c.updateComplete;
        expect(c.clipboardImage).toBeNull();
        expect(await pasted(c, [])).toHaveLength(0);
        c.remove();
    });
});

describe('Escape over a filled tray', () => {
    it('takes every queued file back, and does nothing with an empty tray', async () => {
        const c = document.createElement('aim-composer');
        document.body.appendChild(c);
        const file = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
        c.tray = [
            { id: 'q1', file, name: 'a.png', size: 1, mime: 'image/png', preview: '' },
            { id: 'q2', file, name: 'b.png', size: 1, mime: 'image/png', preview: '' },
        ];
        await c.updateComplete;
        const gone: string[] = [];
        c.addEventListener('unattach', (e) => gone.push((e as CustomEvent<{ id: string }>).detail.id));
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(gone).toEqual(['q1', 'q2']);
        c.tray = [];
        await c.updateComplete;
        const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        area.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
        expect(gone).toHaveLength(2);
        c.remove();
    });
});

/*
 * Opening an unread chat reads it (the user, 2026-10-05: "when you open
 * unread chat, it does not marking read, badge not disappearing"). WebKitGTK
 * can answer document.hasFocus() false in the window being clicked in, so a
 * press in the page since the window last lost the focus counts as being in
 * front; a blur takes that back.
 */
describe('reading a chat in a window that says it has no focus', () => {
    it('reads it after a press, and not after the window is left', async () => {
        const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        try {
            const p = await page();
            const unread = () => p.store.state.chats.find((c) => c.jid === PAVEL)!.unread;
            await p.toBottom();
            expect(unread()).toBe(1);
            window.dispatchEvent(new PointerEvent('pointerdown'));
            await p.scrolled();
            await settle();
            expect(unread()).toBe(0);
            // Left for another window: a message arriving at the bottom is not read.
            window.dispatchEvent(new Event('blur'));
            const marks = vi.spyOn(p.store.api, 'chatView');
            await p.arrive();
            await p.toBottom();
            expect(marks).not.toHaveBeenCalled();
            // A key in the page again: read.
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
            await p.scrolled();
            expect(marks).toHaveBeenCalled();
            await p.done();
        } finally {
            focus.mockRestore();
        }
    });
});

/*
 * libtacky reads the chat up to the newest message on screen (chats view,
 * state/chat-screen.ts): at the bottom that is the newest of all, scrolled
 * up the newest row whose top shows, so what is below the fold stays unread.
 */
describe('how far down the chat is read', () => {
    it("never reads the chat switched to up to a row of the one it left", async () => {
        const p = await page();
        await p.toBottom();
        const views = vi.spyOn(p.store.api, 'chatView');
        const left = new Set(p.store.state.messages.map((m) => keyOf(m)));
        // The switch draws the new chat's header before its rows: a scroll then
        // found the last chat's newest row on screen, and libtacky was told to
        // read the room up to it.
        const opening = p.store.openChat(ROOM);
        p.el.dispatchEvent(new Event('scroll'));
        await opening;
        await settle();
        await p.scrolled();
        // The room opens with unread messages: nothing is read until libtacky's
        // read point has placed its divider (r14), then what the screen shows.
        await settle();
        await p.scrolled();
        const room = new Set(p.store.state.messages.map((m) => keyOf(m)));
        const toRoom = views.mock.calls.filter(([, jid]) => jid === ROOM).map(([, , k]) => k);
        expect(toRoom.length).toBeGreaterThan(0);
        // A key both chats hold (the mock's ids are its stamps) is the room's too.
        for (const k of toRoom) {
            expect(room.has(k)).toBe(true);
            expect(left.has(k) && ![...room].includes(k)).toBe(false);
        }
        await p.done();
    });

    it('views the newest row on screen, and the newest of all at the bottom', async () => {
        const p = await page();
        const rows = () => [...p.el.querySelectorAll<HTMLElement>('[data-ts]')];
        const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop');
        Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
            get(this: HTMLElement) {
                const i = rows().indexOf(this);
                return i < 0 ? 0 : i * ROW;
            },
            configurable: true,
        });
        try {
            const views = vi.spyOn(p.store.api, 'chatView');
            // Up in the history while four messages arrive: none of them is on screen.
            await p.up();
            for (let i = 0; i < 4; i++) await p.arrive();
            expect(views).not.toHaveBeenCalled();
            // Down far enough for the first two to show their tops, not to the bottom.
            const n = rows().length;
            p.el.scrollTop = (n - 2) * ROW - VIEW;
            await p.scrolled();
            // The opening's own view went just now: this one waits out VIEW_EVERY_MS.
            await new Promise((r) => setTimeout(r, VIEW_EVERY_MS + 20));
            const seen = rows()[n - 3]!.dataset.key;
            expect(views.mock.calls).toEqual([[ACC, PAVEL, seen]]);
            expect(Number(rows()[n - 3]!.dataset.ts)).toBeLessThan(p.store.state.messages.at(-1)!.timestamp);
            await p.toBottom();
            // A view so soon after the last is held for the rest of VIEW_EVERY_MS, then goes.
            await new Promise((r) => setTimeout(r, VIEW_EVERY_MS + 20));
            expect(views.mock.calls.at(-1)).toEqual([ACC, PAVEL, keyOf(p.store.state.messages.at(-1))]);
            await p.done();
        } finally {
            if (offsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTop);
        }
    });

    it('shows the open chat to libtacky while the view is on the page, and hides it when the view goes', async () => {
        const p = await page();
        const screen = chatScreen(p.store);
        expect(screen.showing(ACC, PAVEL)).toBe(true);
        const hides = vi.spyOn(p.store.api, 'chatHide');
        p.view.remove();
        expect(hides.mock.calls).toEqual([[ACC, PAVEL]]);
        expect(screen.shown).toBeNull();
        await p.done();
    });
});

/*
 * The arrow's badge counts down as the reader scrolls through what arrived
 * (the tester, 0.10.0-rc1: "29" stood still all the way down a busy room):
 * a row comes off it when it is read, so the badge, the chat list's count
 * and the read marker move together -- and not while the window is behind.
 */
describe("the arrow's badge counts down as the rows come into view", () => {
    async function rig() {
        const p = await page();
        const rows = () => [...p.el.querySelectorAll<HTMLElement>('[data-ts]')];
        // Up in the history while five messages arrive below the fold.
        await p.up();
        for (let i = 0; i < 5; i++) await p.arrive();
        expect(p.badge()).toBe('5');
        // Scrolled so that the row `fromEnd` from the end (1: the newest) is
        // the newest whose top shows, the bottom of the feed still below.
        const showUpTo = async (fromEnd: number) => {
            p.el.dispatchEvent(new Event('wheel'));
            p.el.scrollTop = (rows().length - fromEnd) * ROW + 1 - VIEW;
            await p.scrolled();
            expect(p.atBottom()).toBe(false);
        };
        return { ...p, rows, showUpTo };
    }

    it('takes each arrival off the badge once it shows, and hides the badge at 0', async () => {
        const p = await rig();
        await p.showUpTo(4);
        expect(p.badge()).toBe('3');
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message, 3 new');
        await p.showUpTo(2);
        expect(p.badge()).toBe('1');
        await p.showUpTo(1);
        expect(p.badge()).toBe('');
        expect(p.latest()?.querySelector('.badge') ?? null).toBeNull();
        await p.done();
    });

    it('never counts down while the window is in the background', async () => {
        const p = await rig();
        const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        try {
            window.dispatchEvent(new Event('blur'));
            await settle();
            await p.showUpTo(3);
            expect(p.badge()).toBe('5');
            // Back in front: what shows is read, and off the badge.
            focus.mockReturnValue(true);
            window.dispatchEvent(new Event('focus'));
            await settle();
            await p.scrolled();
            expect(p.badge()).toBe('2');
        } finally {
            focus.mockRestore();
        }
        await p.done();
    });
});

describe('the floating day pill', () => {
    /**
     * happy-dom lays nothing out: the scroller's top is 0, and each day
     * heading's top is the test's to set (`at[i]`, a heading 20 pixels tall).
     */
    async function rig() {
        const p = await page();
        // A message of a later day: two headings at least.
        await p.arrive(incoming({ timestamp: Date.now() * 1000 }));
        const heads = () => [...p.el.querySelectorAll<HTMLElement>('.daybreak')];
        expect(heads().length).toBeGreaterThan(1);
        const at: number[] = heads().map(() => 1000);
        const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON() {} });
        vi.spyOn(p.el, 'getBoundingClientRect').mockImplementation(() => rect(0, VIEW) as DOMRect);
        for (const [i, h] of heads().entries()) vi.spyOn(h, 'getBoundingClientRect').mockImplementation(() => rect(at[i]!, 20) as DOMRect);
        const pill = () => p.view.shadowRoot!.querySelector<HTMLElement>('.floatday')!;
        const shown = () => pill().classList.contains('on');
        const scroll = async () => {
            p.el.dispatchEvent(new Event('wheel'));
            await p.up();
        };
        return { ...p, heads, at, pill, shown, scroll };
    }

    it('shows the day whose heading went above the top while the feed scrolls, and fades once it stops', async () => {
        const p = await rig();
        // The linger on a clock of the test's own: on the wall clock, a
        // slow turn after the scroll could outlast it before the pill was
        // even looked at.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            p.at[0] = -500;
            await p.scroll();
            expect(p.shown()).toBe(true);
            expect(p.pill().textContent).toBe(p.heads()[0]!.textContent!.trim());
            expect(p.pill().getAttribute('aria-hidden')).toBe('true');
            await vi.advanceTimersByTimeAsync(AimChatView.dayPillLinger - 1);
            expect(p.shown()).toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            expect(p.shown()).toBe(false);
        } finally {
            vi.useRealTimers();
            await p.done();
        }
    });

    it('is not drawn while a day heading is on screen near the top, nor at the newest row', async () => {
        const p = await rig();
        // The day's own heading still in view.
        p.at[0] = -10;
        await p.scroll();
        expect(p.shown()).toBe(false);
        // Gone above, but the next day's heading just under the top.
        p.at[0] = -500;
        p.at[1] = 15;
        await p.scroll();
        expect(p.shown()).toBe(false);
        // That heading further down: the pill again, with the day above it.
        p.at[1] = 200;
        await p.scroll();
        expect(p.shown()).toBe(true);
        // Back at the newest row, held there: none.
        await p.toBottom();
        expect(p.shown()).toBe(false);
        await p.done();
    });
});

describe('the arrow goes back to where a jump left from', () => {
    // happy-dom's scrollIntoView does nothing: the row to the viewport's top, as a browser puts it.
    // And a row is ROW tall, as the geometry above lays it out, for the row
    // at the viewport's top to be found the way a browser finds it.
    const was = HTMLElement.prototype.scrollIntoView;
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    beforeEach(() => {
        HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
            const feed = this.closest<HTMLElement>('.scroll');
            if (feed) feed.scrollTop = this.offsetTop;
        };
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
            configurable: true,
            get(this: HTMLElement) {
                return this.matches('[data-ts]') ? ROW : ((height?.get?.call(this) as number | undefined) ?? 0);
            },
        });
    });
    afterEach(() => {
        HTMLElement.prototype.scrollIntoView = was;
        if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
        else delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    });

    type Page = Awaited<ReturnType<typeof page>>;
    const rowsOf = (p: Page) => [...p.el.querySelectorAll<HTMLElement>('[data-key]')];
    const topTs = (p: Page) => rowsOf(p)[Math.floor(p.el.scrollTop / ROW)]?.dataset.ts ?? '';
    const label = (p: Page) => p.latest()?.getAttribute('aria-label');

    /** A chat with rows enough to read up in, the reader `back` rows up from the newest. */
    async function reading(back = 4) {
        const p = await page();
        for (let i = 0; i < 6; i++) await p.arrive();
        await p.toBottom();
        expect(rowsOf(p).length).toBeGreaterThan(8);
        await read(p, rowsOf(p).length - back);
        return p;
    }
    /** The reader's own hand puts the row `i` at the top. */
    async function read(p: Page, i: number) {
        p.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
        p.el.scrollTop = i * ROW;
        await p.scrolled();
    }
    /** A jump, as the search, a pin or the media browser asks it of the history; landed. */
    async function jump(p: Page, i: number) {
        const ts = rowsOf(p)[i]!.dataset.ts!;
        p.store.history.gotoTimestamp(Number(ts), 'local');
        await waitUntil(() => topTs(p) === ts);
        await p.scrolled();
    }
    async function arrow(p: Page) {
        p.latest()!.click();
        await settle();
        await p.scrolled();
    }

    it('back to the place first, then to the bottom', async () => {
        const p = await reading();
        const origin = topTs(p);
        expect(label(p)).toBe('Jump to the latest message');
        await jump(p, 0);
        expect(label(p)).toBe('Back to where you were reading');
        await arrow(p);
        expect(topTs(p)).toBe(origin);
        expect(p.atBottom()).toBe(false);
        expect(label(p)).toBe('Jump to the latest message');
        await arrow(p);
        expect(p.atBottom()).toBe(true);
        await p.done();
    });

    it('draws a reply that arrives after the arrow brought the reader back from a jump into older history (issue #171)', async () => {
        const p = await page();
        // A long chat: a jump to its first message lands outside the window.
        p.store.backend.notify('mock', 'backlog', { jid: PAVEL, count: 120 });
        await settle();
        p.store.history.resetToBottom();
        await waitUntil(() => rowsOf(p).length > 20);
        await p.toBottom();
        await read(p, rowsOf(p).length - 4);
        const origin = topTs(p);
        // The quote's jump, to the oldest message the chat has.
        p.store.history.gotoTimestamp(1, 'local');
        await waitUntil(() => p.store.history.state.messages[0]?.content?.body === 'Backlog 1 of 120.');
        await p.scrolled();
        expect(p.store.history.state.atTail).toBe(false);
        await arrow(p);
        await waitUntil(() => topTs(p) === origin);
        // Back where the reader was, a few rows above the newest: the window
        // holds the chat's tail again, and says so.
        expect(p.store.history.state.atTail).toBe(true);
        p.store.backend.notify('mock', 'message', {
            jid: PAVEL,
            message: { from_jid: PAVEL, reply_body: 'Backlog 1 of 120.', reply_to_ts: 1, content: { type: 'text', body: 'Answering that' } },
        });
        await waitUntil(() => p.store.state.messages.at(-1)?.content?.body === 'Answering that');
        expect(rowsOf(p).at(-1)?.dataset.ts).toBe(String(p.store.state.messages.at(-1)!.timestamp));
        await p.done();
    });

    it('keeps the place a quote left from as any jump', async () => {
        const p = await reading();
        const origin = topTs(p);
        p.el.dispatchEvent(
            new CustomEvent('goto-forwarded', { detail: { chat: PAVEL, ts: Number(rowsOf(p)[0]!.dataset.ts) }, bubbles: true, composed: true }),
        );
        await waitUntil(() => topTs(p) === rowsOf(p)[0]!.dataset.ts);
        await p.scrolled();
        await arrow(p);
        expect(topTs(p)).toBe(origin);
        await p.done();
    });

    it('keeps only the place the reader came to: jump after jump, as through search hits, goes back to the first one left', async () => {
        const p = await reading();
        const origin = topTs(p);
        await jump(p, 0);
        await jump(p, 2);
        await arrow(p);
        expect(topTs(p)).toBe(origin);
        await arrow(p);
        expect(p.atBottom()).toBe(true);
        await p.done();
    });

    it('goes back place by place when the reader read on between jumps', async () => {
        const p = await reading();
        const first = topTs(p);
        await jump(p, 0);
        await read(p, 2);
        const second = topTs(p);
        await jump(p, 0);
        await arrow(p);
        expect(topTs(p)).toBe(second);
        await arrow(p);
        expect(topTs(p)).toBe(first);
        await arrow(p);
        expect(p.atBottom()).toBe(true);
        await p.done();
    });

    it('goes to the bottom once the reader has read back down to the place', async () => {
        const p = await reading();
        const origin = topTs(p);
        await jump(p, 0);
        expect(label(p)).toBe('Back to where you were reading');
        // Down by hand until the row read from comes up from below (older
        // rows may have landed above since: found by its stamp).
        const at = rowsOf(p).findIndex((r) => r.dataset.ts === origin);
        p.el.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
        p.el.scrollTop = (at - 1) * ROW;
        await p.scrolled();
        expect(label(p)).toBe('Jump to the latest message');
        await arrow(p);
        expect(p.atBottom()).toBe(true);
        await p.done();
    });

    it('keeps nothing for a jump made from the bottom', async () => {
        const p = await reading();
        await p.toBottom();
        await jump(p, 0);
        expect(label(p)).toBe('Jump to the latest message');
        await arrow(p);
        expect(p.atBottom()).toBe(true);
        await p.done();
    });
});

describe("the arrow in a muted chat (the owner, 2026-12-03: Telegram's grey count)", () => {
    const mute = (p: Awaited<ReturnType<typeof page>>, over: Record<string, JsonValue>) => {
        const chat = p.store.state.chats.find((c) => c.jid === PAVEL)!;
        p.transport.event('chatlist', 'Item', { acc: ACC, item: { ...chat, ...over } as unknown as JsonValue });
    };

    it('shows up there as anywhere, its count grey; unmuted, the accent', async () => {
        const p = await page();
        mute(p, { muted: 1, muted_until: '' });
        await settle();
        await p.up();
        expect(p.latest()).not.toBeNull();
        await p.arrive();
        expect(p.badge()).toBe('1');
        const b = () => p.latest()!.querySelector('.badge')!;
        expect(b().classList.contains('badge--muted')).toBe(true);
        mute(p, { muted: 0 });
        await settle();
        expect(b().classList.contains('badge--muted')).toBe(false);
        // A tap takes the feed to the newest row.
        p.latest()!.click();
        await settle();
        await p.scrolled();
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.done();
    });
});
