// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import { typing } from '../src/state/typing.js';
import { typingStyles } from '../src/views/typing-dots.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * Who is typing as Telegram draws it (the user, 2026-10-12: "let's move
 * typing notification to header bar and in chat list just same as
 * Telegram"): the open chat's header says it in place of the line under
 * the name, and the chat's row in the list in place of its preview, both
 * after three small dots in a light tint of the accent; the timeline itself no
 * longer grows a phantom row for it, nor floats a pill.
 *
 * The scroller gets a geometry of its own, as in chat-follow.test.ts: every
 * row ROW pixels tall in a viewport of VIEW.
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
    // A pause lets a typer go after LINGER_MS (typing.test.ts); here, within one settle.
    typing(store).linger = 5;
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
    const list = document.createElement('aim-chat-list');
    const drawList = () => {
        list.acc = store.state.activeAccount;
        list.chats = store.state.chats;
    };
    list.store = store;
    drawList();
    store.subscribe(drawList);
    document.body.append(list, view);
    await view.updateComplete;
    await list.updateComplete;
    await settle();

    const el = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const height = () => el.querySelectorAll('[data-ts]').length * ROW;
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
    const line = () => view.shadowRoot!.querySelector<HTMLElement>('header .subject');
    const header = () => line()?.textContent?.trim();
    const row = (j = jid) =>
        [...list.shadowRoot!.querySelectorAll<HTMLElement>('li')].find((li) =>
            (li.querySelector('aim-avatar') as (HTMLElement & { jid: string }) | null)?.jid === j,
        );
    const preview = (j = jid) => row(j)?.querySelector<HTMLElement>('.preview');
    const done = async () => {
        await backend.stop();
        view.remove();
        list.remove();
    };
    return { store, view, list, el, atBottom, toBottom, up, scrolled, state, arrive, line, header, row, preview, done };
}

describe('typing in the header', () => {
    it('takes the place of the presence line while the contact composes, with the dots, and gives it back', async () => {
        const p = await page();
        await p.toBottom();
        const before = p.header();
        expect(before).toBeTruthy();
        expect(p.line()!.classList.contains('typing-line')).toBe(false);
        await p.state('composing');
        expect(p.header()).toBe('typing');
        expect(p.line()!.classList.contains('typing-line')).toBe(true);
        expect(p.line()!.querySelectorAll('.typing-dots i')).toHaveLength(3);
        expect(p.line()!.querySelector('.typing-dots')!.getAttribute('aria-hidden')).toBe('true');
        // One line under the name, never the two of them.
        expect(p.view.shadowRoot!.querySelectorAll('header .subject')).toHaveLength(1);
        for (const s of ['paused', 'active', 'inactive', 'gone']) {
            await p.state('composing');
            expect(p.header(), s).toBe('typing');
            await p.state(s);
            expect(p.header(), s).toBe(before);
            expect(p.line()!.classList.contains('typing-line'), s).toBe(false);
        }
        await p.done();
    });

    it('gives way to their message', async () => {
        const p = await page();
        const before = p.header();
        await p.state('composing');
        await p.arrive();
        expect(p.header()).toBe(before);
        await p.done();
    });

    it('says it under a PM partner’s nick in place of the room line', async () => {
        const p = await page(PM);
        const before = p.header();
        await p.state('composing');
        expect(p.header()).toBe('typing');
        await p.state('paused');
        expect(p.header()).toBe(before);
        await p.done();
    });

    it('in a room: one by nick, two by name, more counted; each message ends its sender', async () => {
        const p = await page(ROOM);
        const before = p.header();
        await p.state('composing', 'mira');
        expect(p.header()).toBe('mira is typing');
        await p.state('composing', 'reed');
        expect(p.header()).toBe('mira and reed are typing');
        await p.state('composing', 'olle');
        expect(p.header()).toBe('3 people are typing');
        await p.arrive({ from_jid: `${ROOM}/mira`, nick: 'mira' });
        expect(p.header()).toBe('reed and olle are typing');
        await p.state('gone', 'reed');
        await p.state('paused', 'olle');
        expect(p.header()).toBe(before);
        await p.done();
    });
});

describe('typing in the chat list', () => {
    it('takes the place of the preview, keeping the name, time and marks, and gives it back', async () => {
        const p = await page();
        const before = p.preview()!.textContent!.trim();
        const when = p.row()!.querySelector('.when')!.textContent;
        expect(p.preview()!.querySelector('.typing-line')).toBeNull();
        await p.state('composing');
        const typed = p.preview()!.querySelector('.typing-line')!;
        expect(typed.textContent!.trim()).toBe('typing');
        expect(typed.querySelectorAll('.typing-dots i')).toHaveLength(3);
        expect(p.preview()!.textContent!.trim()).toBe('typing');
        expect(p.row()!.querySelector('.name')!.textContent).toBeTruthy();
        expect(p.row()!.querySelector('.when')!.textContent).toBe(when);
        await p.state('paused');
        expect(p.preview()!.querySelector('.typing-line')).toBeNull();
        expect(p.preview()!.textContent!.trim()).toBe(before);
        await p.done();
    });

    it('stands over a draft, which comes back when the typing stops', async () => {
        const p = await page();
        // A draft shows on a row that is not open (NOTIFY.md §3).
        await p.store.openChat(ROOM);
        drafts(p.store).setText(ACC, PAVEL, 'half a thought', Date.now() + 60_000);
        p.list.requestUpdate();
        await p.list.updateComplete;
        expect(p.preview(PAVEL)!.textContent).toContain('half a thought');
        await p.state('composing');
        expect(p.preview(PAVEL)!.textContent!.trim()).toBe('typing');
        await p.state('active');
        expect(p.preview(PAVEL)!.textContent).toContain('half a thought');
        await p.done();
    });

    it('names a room’s typers as the header does', async () => {
        const p = await page(ROOM);
        await p.state('composing', 'mira');
        expect(p.preview()!.textContent!.trim()).toBe('mira is typing');
        await p.state('composing', 'reed');
        expect(p.preview()!.textContent!.trim()).toBe('mira and reed are typing');
        await p.state('composing', 'olle');
        expect(p.preview()!.textContent!.trim()).toBe('3 people are typing');
        await p.done();
    });
});

describe('the timeline', () => {
    it('grows no phantom row and floats no pill for someone typing, at the bottom or up in the history', async () => {
        const p = await page();
        await p.toBottom();
        const rows = p.el.querySelectorAll('.rows > *').length;
        await p.state('composing');
        expect(p.view.shadowRoot!.querySelector('.phantom')).toBeNull();
        expect(p.view.shadowRoot!.querySelector('.content .typing, .typing .why')).toBeNull();
        expect(p.el.querySelectorAll('.rows > *')).toHaveLength(rows);
        expect(p.atBottom()).toBe(true);
        await p.up();
        await p.state('paused');
        await p.state('composing');
        expect(p.el.scrollTop).toBe(500);
        expect(p.view.shadowRoot!.querySelector('.phantom, .typing .why')).toBeNull();
        await p.done();
    });
});

describe('the dots', () => {
    it('animate, except under reduced motion', () => {
        const text = typingStyles.cssText.replace(/\s+/g, ' ');
        expect(text).toMatch(/\.typing-dots i \{[^}]*animation: typing-dot/);
        expect(text).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.typing-dots i \{ animation: none;/);
    });

    // The user, 2026-10-29: "The typing notification is still sometime
    // overlaps the status". A transform or opacity animation puts each dot
    // on a compositing layer of its own, apart from the line's paint, and
    // WebKitGTK sometimes kept the last frame of them over the status drawn
    // in the line's place; the beat is the dot's offset and colour instead.
    it('beat by offset and colour, never by transform or opacity', () => {
        const text = typingStyles.cssText.replace(/\s+/g, ' ');
        const frames = /@keyframes typing-dot \{(.*?\}) \}/.exec(text)?.[1] ?? '';
        expect(frames).toMatch(/top: -0\.12em/);
        expect(frames).toMatch(/background-color:/);
        expect(frames).not.toMatch(/transform|opacity/);
        expect(text).not.toMatch(/\.typing-dots i \{[^}]*(transform|opacity|will-change)/);
    });

    // The user, 2026-10-30: "sometimes the js/tauri version takes too much
    // cpu". An offset is laid out: each frame of the beat dirtied the layout
    // of everything around the dots -- the chat list's whole column for a
    // row's dots, 53 % of a core in WebKitGTK (make bench-catchup
    // BENCH_MODES=typing-list) against 6 % with the box a layout boundary
    // of its own: sized by itself (its three dots and two gaps, one ex
    // high) and containing its layout, never its paint (the beat rises to
    // the box's top edge, and a clip there would cut the dot's rim).
    it('beat inside a box of their own, whose layout stops at its edge', () => {
        const text = typingStyles.cssText.replace(/\s+/g, ' ');
        const box = /\.typing-dots \{([^}]*)\}/.exec(text)?.[1] ?? '';
        expect(box).toMatch(/contain: layout size style;/);
        expect(box).toMatch(/width: calc\(3 \* 0\.26em \+ 2 \* 0\.16em\);/);
        expect(box).toMatch(/height: 1ex;/);
        expect(box).not.toMatch(/contain:[^;]*(paint|strict|content)/);
        // The same three dots and gaps the width is made of.
        expect(text).toMatch(/\.typing-dots i \{[^}]*width: 0\.26em;/);
        expect(box).toMatch(/gap: 0\.16em;/);
    });
});

describe('one box under the name', () => {
    const viewCss = () =>
        ((customElements.get('aim-chat-view') as unknown as { elementStyles: { cssText: string }[] }).elementStyles ?? [])
            .map((c) => c.cssText)
            .join('\n')
            .replace(/\s+/g, ' ');

    it('is one line high and contains its paint', () => {
        const rule = /\.under \{([^}]*)\}/.exec(viewCss())?.[1] ?? '';
        expect(rule).toMatch(/height: calc\(var\(--font-size-small\) \* var\(--line-height/);
        expect(rule).toMatch(/overflow: hidden/);
        expect(rule).toMatch(/contain: paint/);
    });

    for (const [what, jid, nick] of [
        ['a 1:1', PAVEL, ''],
        ['a PM', PM, ''],
        ['a room', ROOM, 'mira'],
    ] as const) {
        it(`in ${what}: the typing line and the status take turns in the very same box, never both`, async () => {
            const p = await page(jid);
            const under = () => p.view.shadowRoot!.querySelectorAll<HTMLElement>('header .who .under');
            const box = under()[0]!;
            expect(under()).toHaveLength(1);
            // The status's kind (presence, pm-line, room-line); its tone may move, a
            // contact who typed counting as online (state/idle.ts).
            const kind = () => box.firstElementChild!.className.split(' ').slice(0, 2).join(' ');
            const status = kind();
            expect(box.children).toHaveLength(1);
            for (const end of ['paused', 'gone', 'composing-then-message']) {
                await p.state('composing', nick || undefined);
                expect(under()).toHaveLength(1);
                expect(under()[0], end).toBe(box);
                expect(box.children, end).toHaveLength(1);
                expect(box.firstElementChild!.classList.contains('typing-line'), end).toBe(true);
                expect(p.view.shadowRoot!.querySelectorAll('header .subject'), end).toHaveLength(1);
                if (end === 'composing-then-message') await p.arrive(nick ? { from_jid: `${ROOM}/${nick}`, nick } : {});
                else await p.state(end, nick || undefined);
                expect(under()[0], end).toBe(box);
                expect(box.children, end).toHaveLength(1);
                expect(kind(), end).toBe(status);
                expect(p.view.shadowRoot!.querySelector('header .typing-line, header .typing-dots'), end).toBeNull();
            }
            await p.done();
        });
    }
});
