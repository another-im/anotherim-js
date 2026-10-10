// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { PAUSE_MS, SEND_CHAT_STATES, STALE_MS, typing, typingText } from '../src/state/typing.js';
import { fakeBackend, flush } from './fake-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';

/*
 * Typing notifications, XEP-0085 (the user: "let's add typing notifications
 * ... receive typing notifications from contacts and also (optionally,
 * configured in settings) send it while typing"). Tacky speaks the protocol;
 * the page keeps who is typing and says when we are.
 */
const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'pond@conference.another.im?join';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const typer = typing(store);
    const states = () => transport.calls('message', 'chat_state').map(([a]) => `${a.chat}:${a.state}`);
    return { transport, store, typer, states };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('who is typing', () => {
    it('is a contact from composing until paused, and a room by nick', async () => {
        const { transport, typer } = await setup();
        const seen = vi.fn();
        typer.subscribe(seen);
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        expect(typer.who(ACC, PAVEL)).toEqual(['']);
        expect(typingText(typer.who(ACC, PAVEL), false)).toBe('typing…');
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'paused' });
        expect(typer.who(ACC, PAVEL)).toEqual([]);
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'mira', state: 'composing' });
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'olle', state: 'composing' });
        expect(typingText(typer.who(ACC, ROOM), true)).toBe('mira and olle are typing…');
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'olle', state: 'gone' });
        expect(typingText(typer.who(ACC, ROOM), true)).toBe('mira is typing…');
        // Other accounts' chats are their own.
        expect(typer.who('other@x', PAVEL)).toEqual([]);
        expect(seen).toHaveBeenCalledTimes(5);
    });

    it('ends with the message that arrives, or after a silence', async () => {
        const { transport, typer } = await setup();
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, message: { is_outgoing: true } });
        expect(typer.who(ACC, PAVEL)).toEqual(['']);
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, message: { is_outgoing: false } });
        expect(typer.who(ACC, PAVEL)).toEqual([]);
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'mira', state: 'composing' });
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'olle', state: 'composing' });
        transport.event('message', 'New', { acc: ACC, jid: ROOM, message: { is_outgoing: false, nick: 'mira' } });
        expect(typer.who(ACC, ROOM)).toEqual(['olle']);
        vi.advanceTimersByTime(STALE_MS);
        expect(typer.who(ACC, ROOM)).toEqual([]);
    });

    it('counts a crowd', () => {
        expect(typingText(['a', 'b', 'c'], true)).toBe('3 people are typing…');
        expect(typingText([], true)).toBe('');
    });
});

describe('saying we are typing', () => {
    it('composing once, paused after a rest, composing again, active when emptied', async () => {
        const { typer, states } = await setup();
        typer.typed(ACC, PAVEL, 'h');
        typer.typed(ACC, PAVEL, 'he');
        typer.typed(ACC, PAVEL, 'hel');
        expect(states()).toEqual([`${PAVEL}:composing`]);
        vi.advanceTimersByTime(PAUSE_MS);
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`]);
        typer.typed(ACC, PAVEL, 'hell');
        typer.typed(ACC, PAVEL, '');
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`, `${PAVEL}:composing`, `${PAVEL}:active`]);
        // Nothing more: no pause after an emptied field.
        vi.advanceTimersByTime(PAUSE_MS * 2);
        expect(states()).toHaveLength(4);
    });

    it('a sent message says active itself; a chat left mid-word is told inactive', async () => {
        const { typer, store, states } = await setup();
        typer.typed(ACC, PAVEL, 'hi');
        typer.sent(ACC, PAVEL);
        vi.advanceTimersByTime(PAUSE_MS);
        expect(states()).toEqual([`${PAVEL}:composing`]);
        typer.typed(ACC, PAVEL, 'more');
        void store.openChat(ROOM).catch(() => undefined);
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:composing`, `${PAVEL}:inactive`]);
        vi.advanceTimersByTime(PAUSE_MS);
        expect(states()).toHaveLength(3);
    });

    it('says nothing with the setting off', async () => {
        const { typer, store, states } = await setup();
        store.settings.set(SEND_CHAT_STATES, '0');
        typer.typed(ACC, PAVEL, 'quiet');
        vi.advanceTimersByTime(PAUSE_MS);
        expect(states()).toEqual([]);
        store.settings.set(SEND_CHAT_STATES, '1');
        typer.typed(ACC, PAVEL, 'loud');
        expect(states()).toEqual([`${PAVEL}:composing`]);
    });
});

describe('on screen', () => {
    const entry = (over: Partial<ChatEntry>): ChatEntry =>
        ({ jid: PAVEL, name: 'Pavel', groupchat: false, unread: 0, last_activity: 1, ...over }) as ChatEntry;

    it("the chat says so in a phantom row at its tail, not in the header, and stops; the chat list's row never does", async () => {
        vi.useRealTimers();
        const { transport, store } = await setup();
        const listEl = document.createElement('aim-chat-list');
        listEl.store = store;
        listEl.acc = ACC;
        listEl.chats = [entry({}), entry({ jid: ROOM, name: 'Pond', groupchat: true })];
        const view = document.createElement('aim-chat-view');
        view.store = store;
        view.acc = ACC;
        view.chat = entry({});
        document.body.append(listEl, view);
        await listEl.updateComplete;
        await view.updateComplete;
        const rowTyping = () => [...listEl.shadowRoot!.querySelectorAll('.preview .typing')].map((n) => n.textContent?.trim());
        const pillTyping = () => view.shadowRoot!.querySelector('.typing .why')?.textContent?.trim();
        // Dino's phantom message (typing-phantom.test.ts has the rest); the
        // pill is for a reader up in the history, which this one is not.
        const rowWords = () => view.shadowRoot!.querySelector('.phantom .what')?.textContent?.trim();
        // The user, 2026-10-06: the header's "typing…" ran into the presence line as it went.
        const headerLine = () => view.shadowRoot!.querySelector('header .subject')?.textContent?.trim();
        expect(rowTyping()).toEqual([]);
        expect(pillTyping()).toBeUndefined();
        const before = headerLine();
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'mira', state: 'composing' });
        await flush();
        await listEl.updateComplete;
        await view.updateComplete;
        // The user, 2026-10-05: "Typing indicator in chat list (left panel)
        // should not happen".
        expect(rowTyping()).toEqual([]);
        expect(rowWords()).toBe('Pavel is typing…');
        expect(pillTyping()).toBeUndefined();
        expect(headerLine()).toBe(before);
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'active' });
        await flush();
        await view.updateComplete;
        expect(rowWords()).toBeUndefined();
        expect(pillTyping()).toBeUndefined();
        listEl.remove();
        view.remove();
    });
});

describe('a contact in the chat counts as online (state/idle.ts)', () => {
    // The user, 2026-10-05: "Online is last seen <5 minutes ago and/or typing and/or focused".
    const ACC2 = 'ann@another.im';
    const PEER = 'pavel@another.im';

    it('while typing, and for five minutes after saying they are in the chat; inactive or gone ends it', async () => {
        const { transport, typer } = await setup();
        expect(typer.engaged(ACC2, PEER)).toBe(false);
        transport.event('message', 'ChatState', { acc: ACC2, jid: PEER, state: 'composing' });
        expect(typer.engaged(ACC2, PEER)).toBe(true);
        transport.event('message', 'ChatState', { acc: ACC2, jid: PEER, state: 'active' });
        expect(typer.engaged(ACC2, PEER)).toBe(true);
        vi.advanceTimersByTime(5 * 60_000 - 1000);
        expect(typer.engaged(ACC2, PEER)).toBe(true);
        vi.advanceTimersByTime(2000);
        expect(typer.engaged(ACC2, PEER)).toBe(false);
        transport.event('message', 'ChatState', { acc: ACC2, jid: PEER, state: 'active' });
        transport.event('message', 'ChatState', { acc: ACC2, jid: PEER, state: 'gone' });
        expect(typer.engaged(ACC2, PEER)).toBe(false);
    });

    it('is a 1:1 peer only: a room occupant in the chat says nothing of the room', async () => {
        const { transport, typer } = await setup();
        transport.event('message', 'ChatState', { acc: ACC2, jid: 'pond@rooms.example', nick: 'mira', state: 'active' });
        expect(typer.engaged(ACC2, 'pond@rooms.example')).toBe(false);
    });
});
