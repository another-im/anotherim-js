// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { LINGER_MS, PAUSE_MS, SEND_CHAT_STATES, STALE_MS, typing, typingText } from '../src/state/typing.js';
import { privacyChoices } from '../src/state/privacy-choices.js';
import { fakeBackend, flush } from './fake-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { DeviceLock } from '../src/state/device-lock.js';
import { androidCallbacks } from '../src/state/android-shell.js';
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
    // The account's privacy status read (nothing chosen): until then nothing is sent (fail private).
    await privacyChoices(store).refresh(ACC);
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
        expect(typingText(typer.who(ACC, PAVEL), false)).toBe('typing');
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'paused' });
        // Still typing for a moment after the pause (LINGER_MS), then not.
        expect(typer.who(ACC, PAVEL)).toEqual(['']);
        vi.advanceTimersByTime(LINGER_MS);
        expect(typer.who(ACC, PAVEL)).toEqual([]);
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'mira', state: 'composing' });
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'olle', state: 'composing' });
        expect(typingText(typer.who(ACC, ROOM), true)).toBe('mira and olle are typing');
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'olle', state: 'gone' });
        expect(typingText(typer.who(ACC, ROOM), true)).toBe('mira is typing');
        // Other accounts' chats are their own.
        expect(typer.who('other@x', PAVEL)).toEqual([]);
        expect(seen).toHaveBeenCalledTimes(5);
    });

    it('does not flicker: a pause or a second device\'s active followed by composing keeps one typing line', async () => {
        const { transport, typer } = await setup();
        const seen = vi.fn();
        typer.subscribe(seen);
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        for (const state of ['paused', 'composing', 'active', 'composing', 'paused', 'composing']) {
            transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state });
            vi.advanceTimersByTime(LINGER_MS - 1);
            expect(typer.who(ACC, PAVEL)).toEqual(['']);
        }
        // Told once that typing began, and never in between.
        expect(seen).toHaveBeenCalledTimes(1);
        // Gone ends it at once.
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'gone' });
        expect(typer.who(ACC, PAVEL)).toEqual([]);
    });

    it('ends with the message that arrives, or after a silence', async () => {
        const { transport, typer } = await setup();
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, message: { is_outgoing: true } });
        expect(typer.who(ACC, PAVEL)).toEqual(['']);
        // An archive's tombstone of an old message of theirs (libtacky 1.2.26, a retracted <New>) is nothing they just sent.
        transport.event('message', 'New', { acc: ACC, jid: PAVEL, message: { is_outgoing: false, retracted: true } });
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
        expect(typingText(['a', 'b', 'c'], true)).toBe('3 people are typing');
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

    it('drops the pause quietly when the backend stopped before it fired (quit, lock)', async () => {
        const { store, typer, states } = await setup();
        typer.typed(ACC, PAVEL, 'h');
        expect(states()).toEqual([`${PAVEL}:composing`]);
        await store.backend.stop();
        expect(() => vi.advanceTimersByTime(PAUSE_MS)).not.toThrow();
        expect(states()).toEqual([`${PAVEL}:composing`]);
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
        privacyChoices(store).set(ACC, SEND_CHAT_STATES, false);
        typer.typed(ACC, PAVEL, 'quiet');
        vi.advanceTimersByTime(PAUSE_MS);
        expect(states()).toEqual([]);
        privacyChoices(store).set(ACC, SEND_CHAT_STATES, true);
        typer.typed(ACC, PAVEL, 'loud');
        expect(states()).toEqual([`${PAVEL}:composing`]);
    });
});

describe('on screen', () => {
    const entry = (over: Partial<ChatEntry>): ChatEntry =>
        ({ jid: PAVEL, name: 'Pavel', groupchat: false, unread: 0, last_activity: 1, ...over }) as ChatEntry;

    it("the header and the chat list's rows say so (typing-header.test.ts has the rest), and stop", async () => {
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
        const rowTyping = () => [...listEl.shadowRoot!.querySelectorAll('.preview .typing-line')].map((n) => n.textContent?.trim());
        const headerLine = () => view.shadowRoot!.querySelector('header .subject')?.textContent?.trim();
        const phantom = () => view.shadowRoot!.querySelector('.phantom');
        expect(rowTyping()).toEqual([]);
        const before = headerLine();
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'composing' });
        transport.event('message', 'ChatState', { acc: ACC, jid: ROOM, nick: 'mira', state: 'composing' });
        await flush();
        await listEl.updateComplete;
        await view.updateComplete;
        // The user, 2026-10-12: "let's move typing notification to header
        // bar and in chat list just same as Telegram".
        expect(rowTyping()).toEqual(['typing', 'mira is typing']);
        expect(headerLine()).toBe('typing');
        expect(phantom()).toBeNull();
        // Gone ends it at once; a pause or active only after LINGER_MS.
        transport.event('message', 'ChatState', { acc: ACC, jid: PAVEL, state: 'gone' });
        await flush();
        await listEl.updateComplete;
        await view.updateComplete;
        expect(rowTyping()).toEqual(['mira is typing']);
        expect(headerLine()).toBe(before);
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

describe('the device locks while typing', () => {
    afterEach(() => {
        sessionStorage.clear();
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
        delete androidCallbacks().__anotherDeviceLocked;
        delete androidCallbacks().__anotherCloseHeld;
        delete androidCallbacks().__anotherScreenOff;
        delete androidCallbacks().__anotherScreenUnlocked;
    });

    it('says paused at once, clears the pause, and says nothing more after the unlock until the next keystroke', async () => {
        const { transport, store, typer, states } = await setup();
        const lock = new DeviceLock(store, () => undefined);
        typer.typed(ACC, PAVEL, 'h');
        expect(states()).toEqual([`${PAVEL}:composing`]);
        lock.locked('relock', 1);
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`]);
        // The pause timer is gone, and the shell's screen-off or a second lock adds nothing.
        lock.screenOff();
        lock.locked();
        vi.advanceTimersByTime(PAUSE_MS * 2);
        lock.screenUnlocked();
        vi.advanceTimersByTime(PAUSE_MS * 2);
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`]);
        // The close was held back: the store's status, read after the lock, finds the tier open.
        transport.answer('storage', 'status', 'unlocked');
        await vi.advanceTimersByTimeAsync(0);
        typer.typed(ACC, PAVEL, 'he');
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`, `${PAVEL}:composing`]);
    });

    it("says it at Android's screen-off, the shell's first word, and nothing for a chat already paused", async () => {
        const { store, typer, states } = await setup();
        new DeviceLock(store, () => undefined);
        typer.typed(ACC, PAVEL, 'h');
        vi.advanceTimersByTime(PAUSE_MS);
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`]);
        androidCallbacks().__anotherScreenOff!();
        expect(states()).toHaveLength(2);
        sessionStorage.clear();
        typer.typed(ACC, PAVEL, 'he');
        androidCallbacks().__anotherScreenOff!();
        expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`, `${PAVEL}:composing`, `${PAVEL}:paused`]);
        vi.advanceTimersByTime(PAUSE_MS * 2);
        expect(states()).toHaveLength(4);
    });

    it('says it as the page leaves sight on Android', async () => {
        (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}' };
        const { store, typer, states } = await setup();
        new DeviceLock(store, () => undefined);
        typer.typed(ACC, PAVEL, 'h');
        let hidden = true;
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
        try {
            document.dispatchEvent(new Event('visibilitychange'));
            expect(states()).toEqual([`${PAVEL}:composing`, `${PAVEL}:paused`]);
            hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
            vi.advanceTimersByTime(PAUSE_MS * 2);
            expect(states()).toHaveLength(2);
        } finally {
            delete (document as { visibilityState?: unknown }).visibilityState;
        }
    });

    it('creates no typing feature of its own where nothing was typed', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        new DeviceLock(store, () => undefined).locked();
        expect(store.hasFeature('typing')).toBe(false);
        expect(transport.calls('message', 'chat_state')).toHaveLength(0);
    });
});
