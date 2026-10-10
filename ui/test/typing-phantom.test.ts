// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { phantomText } from '../src/state/typing.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * Who is typing as Dino draws it (the user, 2026-10-10: "make the typing
 * indicator like in Dino: basically a phantom new message indication with
 * 'Typing' tinted"): a row at the tail of the timeline, the typer's picture
 * and dimmed words, while the reader is at the newest row; the pill at the
 * foot of the history stands in for a reader up in it.
 *
 * The scroller gets a geometry of its own, as in chat-follow.test.ts: every
 * row, the phantom one too, ROW pixels tall in a viewport of VIEW.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const PM = 'tacky@conference.another.im/Kalev';
const ROW = 200;
const VIEW = 300;

const settle = () => new Promise((r) => setTimeout(r, 30));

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

let stamp = 1_950_000_000_000_000;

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
    const height = () => el.querySelectorAll('[data-ts], .phantom').length * ROW;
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
    await scrolled();
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 10;
    const toBottom = async () => {
        el.scrollTop = el.scrollHeight;
        await scrolled();
    };
    const up = async () => {
        el.dispatchEvent(new Event('wheel', { bubbles: true }));
        el.scrollTop = 500;
        await scrolled();
    };
    const state = async (s: string, nick = '') => {
        transport.event('message', 'ChatState', { acc: ACC, jid, state: s, ...(nick ? { nick } : {}) });
        await settle();
    };
    const arrive = async (over: Partial<Message> = {}) => {
        const m: Message = {
            timestamp: (stamp += 1_000_000),
            is_outgoing: false,
            from_jid: jid,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'here it is' },
            ...over,
        };
        transport.event('message', 'New', { acc: ACC, jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
        await settle();
    };
    const phantom = () => view.shadowRoot!.querySelector<HTMLElement>('.rows .phantom');
    const phantomWords = () => phantom()?.querySelector('.what')?.textContent?.trim();
    const pill = () => view.shadowRoot!.querySelector('.typing .why')?.textContent?.trim();
    const header = () => view.shadowRoot!.querySelector('header .subject')?.textContent?.trim();
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, el, atBottom, toBottom, up, scrolled, state, arrive, phantom, phantomWords, pill, header, done };
}

describe('the phantom typing row', () => {
    it('comes at the tail on composing, a 1:1 by the contact’s name, and holds the feed to the bottom', async () => {
        const p = await page();
        await p.toBottom();
        const header = p.header();
        expect(p.phantom()).toBeNull();
        await p.state('composing');
        const row = p.phantom()!;
        expect(row).not.toBeNull();
        expect(p.phantomWords()).toBe('Pavel is typing…');
        // Last in the timeline, after every message.
        expect(row.parentElement!.lastElementChild).toBe(row);
        // A message's frame: the typer's picture in the gutter.
        const face = row.querySelector('.gutter aim-avatar') as HTMLElement & { jid: string };
        expect(face.jid).toBe(PAVEL);
        // Announced politely, never a stop for the keyboard.
        expect(row.getAttribute('aria-live')).toBe('polite');
        expect(row.hasAttribute('tabindex')).toBe(false);
        expect(row.querySelector('[tabindex], button, a')).toBeNull();
        // The row is taller content: still at the bottom, and no pill beside it.
        expect(p.atBottom()).toBe(true);
        expect(p.pill()).toBeUndefined();
        // The header's presence line is the header's.
        expect(p.header()).toBe(header);
        await p.done();
    });

    it('goes on paused, active, inactive and gone, keeping the feed at the bottom', async () => {
        const p = await page();
        await p.toBottom();
        for (const s of ['paused', 'active', 'inactive', 'gone']) {
            await p.state('composing');
            expect(p.phantom(), s).not.toBeNull();
            await p.state(s);
            expect(p.phantom(), s).toBeNull();
            expect(p.atBottom(), s).toBe(true);
            expect(p.pill(), s).toBeUndefined();
        }
        await p.done();
    });

    it('gives way to their message', async () => {
        const p = await page();
        await p.toBottom();
        await p.state('composing');
        const rows = p.el.querySelectorAll('aim-message-row').length;
        await p.arrive();
        expect(p.phantom()).toBeNull();
        expect(p.el.querySelectorAll('aim-message-row')).toHaveLength(rows + 1);
        expect(p.atBottom()).toBe(true);
        await p.done();
    });

    it('is not added for a reader up in the history, who gets the pill and keeps their place', async () => {
        const p = await page();
        await p.up();
        expect(p.atBottom()).toBe(false);
        await p.state('composing');
        expect(p.phantom()).toBeNull();
        expect(p.el.scrollTop).toBe(500);
        expect(p.pill()).toBe('typing…');
        // Back at the bottom: the row comes, the pill goes.
        await p.toBottom();
        expect(p.phantom()).not.toBeNull();
        expect(p.atBottom()).toBe(true);
        expect(p.pill()).toBeUndefined();
        // Scrolled up again with the row there: it stays below, out of sight,
        // and the pill says it again.
        await p.up();
        expect(p.phantom()).not.toBeNull();
        expect(p.el.scrollTop).toBe(500);
        expect(p.pill()).toBe('typing…');
        await p.state('paused');
        expect(p.phantom()).toBeNull();
        expect(p.pill()).toBeUndefined();
        await p.done();
    });

    it('names a PM’s partner', async () => {
        const p = await page(PM);
        await p.toBottom();
        await p.state('composing');
        expect(p.phantomWords()).toBe('Kalev is typing…');
        await p.done();
    });

    it('in a room: one by nick with their picture, two by name, more counted; each message ends its sender', async () => {
        const p = await page(ROOM);
        await p.toBottom();
        await p.state('composing', 'mira');
        expect(p.phantomWords()).toBe('mira is typing…');
        const face = p.phantom()!.querySelector('.gutter aim-avatar') as HTMLElement & { jid: string; nick: string };
        expect(face.jid).toBe(`${ROOM}/mira`);
        expect(face.nick).toBe('mira');
        await p.state('composing', 'reed');
        expect(p.phantomWords()).toBe('mira and reed are typing…');
        await p.state('composing', 'olle');
        expect(p.phantomWords()).toBe('mira, reed and 1 other are typing…');
        await p.state('composing', 'pavel');
        expect(p.phantomWords()).toBe('mira, reed and 2 others are typing…');
        await p.arrive({ from_jid: `${ROOM}/mira`, nick: 'mira' });
        expect(p.phantomWords()).toBe('reed, olle and 1 other are typing…');
        await p.done();
    });
});

describe('phantomText', () => {
    it('words each case', () => {
        expect(phantomText([], false, 'Pavel')).toBe('');
        expect(phantomText([''], false, 'owl@another.im')).toBe('owl@another.im is typing…');
        expect(phantomText(['mira'], true, 'Pond')).toBe('mira is typing…');
        expect(phantomText(['a', 'b'], true, 'Pond')).toBe('a and b are typing…');
        expect(phantomText(['a', 'b', 'c'], true, 'Pond')).toBe('a, b and 1 other are typing…');
        expect(phantomText(['a', 'b', 'c', 'd', 'e'], true, 'Pond')).toBe('a, b and 3 others are typing…');
    });
});
