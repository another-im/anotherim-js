// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { messagePreview } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS, HISTORY, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { chatActions } from '../src/state/chat-actions.js';
import { drafts } from '../src/state/drafts.js';
import { nthChat, stepChat } from '../src/state/keys.js';
import { selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { newestOwnEditable, replyStep } from '../src/views/chat-actions.js';
import { keyOf } from '../src/protocol/message-key.js';
import { mockId } from '../src/protocol/mock/ids.js';
import { menuItems } from '../src/views/menus.js';
import { REPLY_COMMIT_PX, REPLY_PULL_MAX_PX, replyCommits, replyPull, replyWay } from '../src/views/message-row.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        ...over,
    };
}

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

/** A store on the fake transport whose active account is ACC and whose list holds `chats`. */
async function seeded(chats: ChatEntry[] = CHATS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, backend, store };
}

/** The chat page on the mock, as the shell draws it, with every notify kept. */
async function page(jid = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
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
    await mount(view);
    const composer = async () => {
        await view.updateComplete;
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        return c;
    };
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
    const rowOf = (ts: number) => rows().find((r) => r.message?.timestamp === ts)!;
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, frames, composer, rows, rowOf, done };
}

const key = (el: Element, key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init });
    el.dispatchEvent(e);
    return e;
};

function touch(el: Element, type: string, x: number, y = 100, extra: PointerEventInit = {}) {
    el.dispatchEvent(
        new PointerEvent(type, {
            pointerType: 'touch',
            pointerId: 7,
            clientX: x,
            clientY: y,
            bubbles: true,
            composed: true,
            cancelable: true,
            ...extra,
        }),
    );
}

// -- pins -------------------------------------------------------------------

describe('pinned chats', () => {
    it('pins and unpins as chatlist notifies, byte for byte as ChatListModel does', async () => {
        const { transport, store } = await seeded();
        chatActions(store).pin(ACC, PAVEL);
        chatActions(store).unpin(ACC, ROOM);
        // A room's pin also goes to its bookmark (room-mirror.test.ts), which
        // reads the bookmarks first; the chat list's own frames are these.
        expect(transport.sent.filter((f) => f[0] === 'chatlist')).toEqual([
            ['chatlist', 'pin', { acc: ACC, jid: PAVEL }],
            ['chatlist', 'unpin', { acc: ACC, jid: ROOM }],
        ]);
        expect(transport.sent.filter((f) => f[0] !== 'chatlist').map((f) => `${f[0]}.${f[1]}`)).toEqual(['bookmarks.get']);
    });

    it('orders the pinned run first, in pin order, under either sort', async () => {
        const { store } = await seeded();
        const rows = [
            chat({ jid: 'z@x', name: 'Zed', last_activity: 9 }),
            chat({ jid: 'b@x', name: 'Bea', last_activity: 5, pinned: 2 }),
            chat({ jid: 'a@x', name: 'Ann', last_activity: 1 }),
            chat({ jid: 'q@x', name: 'Quinn', last_activity: 3, pinned: 1 }),
        ];
        const actions = chatActions(store);
        expect(actions.ordered(rows).map((c) => c.jid)).toEqual(['q@x', 'b@x', 'z@x', 'a@x']);
        actions.setSort('name');
        expect(actions.ordered(rows).map((c) => c.jid)).toEqual(['q@x', 'b@x', 'a@x', 'z@x']);
        // The search box narrows the same rows, in the same order.
        actions.setFilter('e');
        expect(actions.visible(rows).map((c) => c.jid)).toEqual(['b@x', 'z@x']);
    });

    it('offers Pin chat on the row menu and the header menu, and Unpin once pinned', async () => {
        const { transport, store } = await seeded();
        const pavel = store.state.chats.find((c) => c.jid === PAVEL)!;
        const rowLabels = menuItems('chat-row', { acc: ACC, chat: pavel }, store).map((i) => i.label);
        expect(rowLabels).toContain('Pin chat');
        const header = menuItems('chat-header', { acc: ACC, chat: pavel }, store);
        expect(header.map((i) => i.label)).toEqual([
            'Search this chat',
            // "Threads" only with "Threads" on.
            'Details',
            'Pin chat',
            // No Move to workspace: workspaces are off on a new installation (Settings, Behaviour).
            // A secret chat, with one of Pavel's devices: OTR.
            'Start secret chat',
            'Notifications',
            // The chat's own wallpaper and accent.
            'Chat appearance…',
            'Clear history…',
            'Close chat',
        ]);
        header.find((i) => i.label === 'Pin chat')!.run();
        expect(transport.sent.filter((f) => f[0] !== 'setting')).toEqual([['chatlist', 'pin', { acc: ACC, jid: PAVEL }]]);
        const pinned = { ...pavel, pinned: 1 };
        const again = menuItems('chat-row', { acc: ACC, chat: pinned }, store);
        expect(again.map((i) => i.label)).toContain('Unpin chat');
        expect(again.map((i) => i.label)).not.toContain('Pin chat');
        again.find((i) => i.label === 'Unpin chat')!.run();
        expect(transport.sent.at(-1)).toEqual(['chatlist', 'unpin', { acc: ACC, jid: PAVEL }]);
    });

    it('draws the pinned rows first with the pin glyph', async () => {
        const { store } = await seeded([
            chat({ jid: 'z@x', name: 'Zed', last_activity: 9 }),
            chat({ jid: 'a@x', name: 'Ann', last_activity: 1, pinned: 1 }),
        ]);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        await mount(el);
        const items = [...el.shadowRoot!.querySelectorAll('li')];
        expect(items.map((li) => li.querySelector('.name')?.textContent?.trim())).toEqual(['Ann', 'Zed']);
        expect(items[0]!.querySelector('.pin svg')?.getAttribute('data-icon')).toBe('pushPin');
        expect(items[1]!.querySelector('.pin')).toBeNull();
        el.remove();
    });

    it('the mock keeps the pin order and re-emits every row whose place moved', async () => {
        // The account's own list (`chatlist pin`): the list's own pins are the workspace in front's (workspace-pins.test.ts).
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const place = (jid: string) => store.state.chats.find((c) => c.jid === jid)?.pinned ?? -1;
        expect(store.state.chats.every((c) => c.pinned === 0)).toBe(true);
        void backend.request('chatlist', 'pin', { acc: ACC, jid: MIRA });
        void backend.request('chatlist', 'pin', { acc: ACC, jid: PAVEL });
        await settle();
        expect([place(MIRA), place(PAVEL), place(ROOM)]).toEqual([1, 2, 0]);
        // The unpinned rest keeps its activity order: the room, the OTR
        // secret chat with Mira's desk, quiet an hour longer than her own
        // chat, the private message with one of the room's occupants, the
        // fixture contact who has never spoken, then the Telegram one, quiet
        // for two days, and the Telegram secret chat with her, quiet an hour
        // longer.
        expect(chatActions(store).ordered(store.state.chats).map((c) => c.jid)).toEqual([
            MIRA,
            PAVEL,
            ROOM,
            `${MIRA}/desk`,
            `${ROOM}/Kalev`,
            'nadia@example.org',
            TELEGRAM_PEER,
            `${TELEGRAM_PEER.replace('@', '+e2e-1001@')}`,
        ]);
        void backend.request('chatlist', 'unpin', { acc: ACC, jid: MIRA });
        await settle();
        expect([place(MIRA), place(PAVEL)]).toEqual([0, 1]);
        await backend.stop();
    });
});

// -- the keys ---------------------------------------------------------------

describe('chat keys', () => {
    const rows = [chat({ jid: 'a@x' }), chat({ jid: 'b@x' }), chat({ jid: 'c@x' })];

    it('steps with a wrap at both ends, and lands on an end with no current chat', () => {
        expect(stepChat(rows, 'a@x', 1)?.jid).toBe('b@x');
        expect(stepChat(rows, 'c@x', 1)?.jid).toBe('a@x');
        expect(stepChat(rows, 'a@x', -1)?.jid).toBe('c@x');
        expect(stepChat(rows, '', 1)?.jid).toBe('a@x');
        expect(stepChat(rows, '', -1)?.jid).toBe('c@x');
        expect(stepChat([], '', 1)).toBeNull();
    });

    it('opens the nth as listed and nothing off the end', () => {
        expect(nthChat(rows, 0)?.jid).toBe('a@x');
        expect(nthChat(rows, 2)?.jid).toBe('c@x');
        expect(nthChat(rows, 3)).toBeNull();
    });

    it('Ctrl+Tab and Ctrl+Shift+Tab cycle the list in display order, pins first', async () => {
        const { transport, store } = await seeded([
            chat({ jid: 'z@x', name: 'Zed', last_activity: 9 }),
            chat({ jid: 'b@x', name: 'Bea', last_activity: 5 }),
            chat({ jid: 'p@x', name: 'Pin', last_activity: 1, pinned: 1 }),
        ]);
        const opened: string[] = [];
        vi.spyOn(store, 'openChat').mockImplementation(async (jid: string) => {
            opened.push(jid);
        });
        const ctrlTab = (shift: boolean) =>
            dispatchShortcut(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, shiftKey: shift, cancelable: true }), store);
        expect(ctrlTab(false)).toBe(true);
        expect(opened).toEqual(['p@x']);
        // The store is mocked, so the "current" chat stays unset: backward lands on the last row.
        expect(ctrlTab(true)).toBe(true);
        expect(opened).toEqual(['p@x', 'b@x']);
        // Alt+2 is the second row as listed.
        expect(dispatchShortcut(new KeyboardEvent('keydown', { key: '2', altKey: true, cancelable: true }), store)).toBe(true);
        expect(opened).toEqual(['p@x', 'b@x', 'z@x']);
        // Off the end the key is left alone.
        expect(dispatchShortcut(new KeyboardEvent('keydown', { key: '9', altKey: true, cancelable: true }), store)).toBe(false);
        // The search box narrows what the digits reach.
        chatActions(store).setFilter('bea');
        expect(dispatchShortcut(new KeyboardEvent('keydown', { key: '1', altKey: true, cancelable: true }), store)).toBe(true);
        expect(opened.at(-1)).toBe('b@x');
        expect(transport.sent).toEqual([]);
    });

    it('reads Tab and a digit from the code where the keymap names the key otherwise', async () => {
        const { store } = await seeded([chat({ jid: 'a@x', last_activity: 2 }), chat({ jid: 'b@x', last_activity: 1 })]);
        const opened: string[] = [];
        vi.spyOn(store, 'openChat').mockImplementation(async (jid: string) => {
            opened.push(jid);
        });
        const press = (init: KeyboardEventInit) => dispatchShortcut(new KeyboardEvent('keydown', { cancelable: true, ...init }), store);
        // WebKitGTK with Shift held: the GTK keymap's ISO_Left_Tab, or no name at all.
        expect(press({ key: 'ISO_Left_Tab', code: 'Tab', ctrlKey: true, shiftKey: true })).toBe(true);
        expect(press({ key: 'Unidentified', code: 'Tab', ctrlKey: true, shiftKey: true })).toBe(true);
        expect(press({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })).toBe(true);
        expect(opened).toEqual(['b@x', 'b@x', 'b@x']);
        // A layout that puts a symbol on the digit, and a letter that is not Latin: the code says which key it was.
        expect(press({ key: '@', code: 'Digit2', altKey: true })).toBe(true);
        expect(opened.at(-1)).toBe('b@x');
        expect(press({ key: '\u0444', code: 'KeyA', altKey: true })).toBe(false);
        // Ctrl+Shift+Tab is not Ctrl+Tab: the same chord without Shift steps the other way.
        expect(press({ key: 'Tab', code: 'Tab', ctrlKey: true })).toBe(true);
        expect(opened.at(-1)).toBe('a@x');
    });

    it('wraps from the open chat to the next one in the list', async () => {
        const { store } = await seeded([chat({ jid: 'a@x', last_activity: 2 }), chat({ jid: 'b@x', last_activity: 1 })]);
        const opened: string[] = [];
        vi.spyOn(store, 'openChat').mockImplementation(async (jid: string) => {
            opened.push(jid);
        });
        // The chat list's filter typed in the box reaches the controller.
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        await mount(el);
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('#chat-filter')!;
        input.value = 'b@';
        input.dispatchEvent(new Event('input'));
        expect(chatActions(store).filter).toBe('b@');
        dispatchShortcut(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, cancelable: true }), store);
        expect(opened).toEqual(['b@x']);
        el.remove();
    });
});

// -- previews and forwards --------------------------------------------------

describe('chat list previews', () => {
    it('marks a forward before the cut, and names a note for what it is', () => {
        const fwd = row({ is_outgoing: true, forward_author: 'Mira', content: { type: 'text', body: 'x'.repeat(80) } });
        const text = messagePreview(fwd, false);
        expect(text.startsWith('You: Forwarded: xxx')).toBe(true);
        expect(text.endsWith('…')).toBe(true);
        const note = (kind: string) =>
            row({
                content: {
                    type: 'media',
                    caption: '',
                    attachments: [{ url: 'u', path: '', type: 'audio', name: '1695.ogg', size: 1, mime: 'audio/ogg', thumb: '', thumb_width: 0, thumb_height: 0, kind }],
                },
            } as Partial<Message>);
        expect(messagePreview(note('voice'), false)).toBe('Voice message');
        expect(messagePreview(note('video_note'), false)).toBe('Video message');
        // A tombstone and a call are never marked as forwards.
        expect(messagePreview(row({ retracted: true, forward_author: 'Mira', content: undefined }), false)).toBe('Message retracted');
    });
});

describe('a forwarded message names its author', () => {
    it('uses the row\'s name, and the bare JID when tacky had none', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ forward_author: 'Mira', forward_from: MIRA, forward_date: 1_700_000_000 });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.forwarded')?.textContent?.trim()).toMatch(/^Forwarded from Mira, /);
        el.message = row({ forward_from: MIRA });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.forwarded')?.textContent?.trim()).toBe(`Forwarded from ${MIRA}`);
        // The page's better name for that JID wins over the row's.
        el.forwardAuthor = 'You';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.forwarded')?.textContent?.trim()).toBe('Forwarded from You');
    });

    it('resolves a forward_from through the same names as a reply header, in the chat page', async () => {
        const { transport, store } = await seeded();
        const opened = store.openChat(PAVEL);
        transport.answer('message', 'history', [
            row({ timestamp: 5, is_outgoing: true, forward_from: PAVEL }),
            row({ timestamp: 6, is_outgoing: false, forward_from: ACC }),
            row({ timestamp: 7, is_outgoing: false, forward_author: 'Someone', forward_from: PAVEL }),
        ] as never);
        await opened;
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        view.messages = store.state.messages;
        await mount(view);
        transport.answer('author', 'get', { [PAVEL]: 'Pavel' });
        await flush();
        await view.updateComplete;
        const rows = [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
        await Promise.all(rows.map((r) => r.updateComplete));
        const text = (ts: number) =>
            rows.find((r) => r.message?.timestamp === ts)!.shadowRoot!.querySelector('.forwarded')?.textContent;
        expect(text(5)).toBe('Forwarded from Pavel');
        expect(text(6)).toBe('Forwarded from You');
        // The person's name, as the chat names them, wins over the one the forward carried (the owner, 2026-12-03).
        expect(text(7)).toBe('Forwarded from Pavel');
        view.remove();
    });
});

// -- swipe to reply -----------------------------------------------------------

describe('swipe to reply', () => {
    it('answers the message when a touch drags the bubble left past the commit, and not short of it', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 9 });
        await el.updateComplete;
        const asked: unknown[] = [];
        el.addEventListener('swipe-reply', (e) => asked.push((e as CustomEvent).detail));
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        touch(bubble, 'pointerdown', 200);
        touch(bubble, 'pointermove', 200 - REPLY_COMMIT_PX + 10);
        touch(bubble, 'pointerup', 200 - REPLY_COMMIT_PX + 10);
        expect(asked).toEqual([]);
        touch(bubble, 'pointerdown', 200);
        touch(bubble, 'pointermove', 180);
        await el.updateComplete;
        expect(el.hasAttribute('swiping')).toBe(true);
        touch(bubble, 'pointermove', 200 - REPLY_COMMIT_PX - 5);
        await el.updateComplete;
        // The row follows the finger, capped a little past the commit.
        expect(el.shadowRoot!.querySelector<HTMLElement>('.row')!.style.getPropertyValue('--pull')).toBe(
            String(REPLY_COMMIT_PX + 5),
        );
        touch(bubble, 'pointerup', 200 - REPLY_COMMIT_PX - 5);
        await el.updateComplete;
        expect(asked).toEqual([{ key: '@9' }]);
        expect(el.hasAttribute('swiping')).toBe(false);
    });

    it('replyWay, replyPull, replyCommits: either way, held on its side, capped (the user, 2026-11-28)', () => {
        expect(replyWay(-20, 5)).toBe(-1);
        expect(replyWay(20, -5)).toBe(1);
        expect(replyWay(10, 10)).toBe(0);
        expect(replyWay(3, -30)).toBe(0);
        // Leftward: positive --pull; rightward: negative, the same formula's mirror.
        expect(replyPull(-30, -1)).toBe(30);
        expect(replyPull(30, 1)).toBe(-30);
        // Never back through zero to the other side.
        expect(replyPull(25, -1)).toBe(0);
        expect(replyPull(-25, 1)).toBe(0);
        expect(Object.is(replyPull(-25, 1), -0)).toBe(false);
        // Capped either way.
        expect(replyPull(-500, -1)).toBe(REPLY_PULL_MAX_PX);
        expect(replyPull(500, 1)).toBe(-REPLY_PULL_MAX_PX);
        expect(replyCommits(REPLY_COMMIT_PX)).toBe(true);
        expect(replyCommits(-REPLY_COMMIT_PX)).toBe(true);
        expect(replyCommits(REPLY_COMMIT_PX - 1)).toBe(false);
        expect(replyCommits(-(REPLY_COMMIT_PX - 1))).toBe(false);
    });

    it('a rightward drag answers too, mirrored: past the commit yes, short of it no, and it keeps its side', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 9 });
        await el.updateComplete;
        const asked: unknown[] = [];
        el.addEventListener('swipe-reply', (e) => asked.push((e as CustomEvent).detail));
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        const pull = () => el.shadowRoot!.querySelector<HTMLElement>('.row')!.style.getPropertyValue('--pull');
        touch(bubble, 'pointerdown', 100);
        touch(bubble, 'pointermove', 100 + REPLY_COMMIT_PX - 10);
        touch(bubble, 'pointerup', 100 + REPLY_COMMIT_PX - 10);
        expect(asked).toEqual([]);
        touch(bubble, 'pointerdown', 100);
        touch(bubble, 'pointermove', 120);
        await el.updateComplete;
        expect(el.hasAttribute('swiping')).toBe(true);
        expect(pull()).toBe('-20');
        // Back past where it started: held at zero, not drawn to the left.
        touch(bubble, 'pointermove', 60);
        expect(pull()).toBe('0');
        touch(bubble, 'pointermove', 400);
        expect(pull()).toBe(String(-REPLY_PULL_MAX_PX));
        touch(bubble, 'pointerup', 400);
        await el.updateComplete;
        expect(asked).toEqual([{ key: '@9' }]);
        expect(el.hasAttribute('swiping')).toBe(false);
        expect(pull()).toBe('0');
        // A leftward swipe that comes back and crosses to the right does not answer.
        touch(bubble, 'pointerdown', 200);
        touch(bubble, 'pointermove', 180);
        touch(bubble, 'pointermove', 200 + REPLY_COMMIT_PX + 10);
        touch(bubble, 'pointerup', 200 + REPLY_COMMIT_PX + 10);
        expect(asked).toEqual([{ key: '@9' }]);
    });

    it("at phone width no reply starts in the left edge's band (the system back gesture), either way", async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 720px'), media: q, addEventListener() {}, removeEventListener() {} }));
        try {
            const el = await mount(document.createElement('aim-message-row'));
            el.message = row({ timestamp: 9 });
            await el.updateComplete;
            const asked: unknown[] = [];
            el.addEventListener('swipe-reply', (e) => asked.push((e as CustomEvent).detail));
            const bubble = el.shadowRoot!.querySelector('.bubble')!;
            touch(bubble, 'pointerdown', 10);
            touch(bubble, 'pointermove', 200);
            touch(bubble, 'pointerup', 200);
            expect(asked).toEqual([]);
            // Just outside the band it is the reply.
            touch(bubble, 'pointerdown', 40);
            touch(bubble, 'pointermove', 200);
            touch(bubble, 'pointerup', 200);
            expect(asked).toEqual([{ key: '@9' }]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('no reply, either way, from something in the bubble with a sideways drag of its own', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 9 });
        await el.updateComplete;
        const asked: unknown[] = [];
        el.addEventListener('swipe-reply', (e) => asked.push((e as CustomEvent).detail));
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        const slider = document.createElement('input');
        slider.type = 'range';
        bubble.append(slider);
        touch(slider, 'pointerdown', 100);
        touch(slider, 'pointermove', 200);
        touch(slider, 'pointerup', 200);
        touch(slider, 'pointerdown', 200);
        touch(slider, 'pointermove', 100);
        touch(slider, 'pointerup', 100);
        expect(asked).toEqual([]);
        slider.remove();
    });

    it('stands down for a vertical drag, a mouse, and a tombstone', async () => {
        const el = await mount(document.createElement('aim-message-row'));
        el.message = row({ timestamp: 9 });
        await el.updateComplete;
        const asked: unknown[] = [];
        el.addEventListener('swipe-reply', (e) => asked.push((e as CustomEvent).detail));
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        // Scrolling: the first clear movement is downward, so a later leftward pull is ignored.
        touch(bubble, 'pointerdown', 200, 100);
        touch(bubble, 'pointermove', 200, 130);
        touch(bubble, 'pointermove', 100, 130);
        touch(bubble, 'pointerup', 100, 130);
        // ... and the same rightward.
        touch(bubble, 'pointerdown', 100, 100);
        touch(bubble, 'pointermove', 100, 130);
        touch(bubble, 'pointermove', 200, 130);
        touch(bubble, 'pointerup', 200, 130);
        // A mouse drag is text selection.
        touch(bubble, 'pointerdown', 200, 100, { pointerType: 'mouse' });
        touch(bubble, 'pointermove', 100, 100, { pointerType: 'mouse' });
        touch(bubble, 'pointerup', 100, 100, { pointerType: 'mouse' });
        expect(asked).toEqual([]);
        el.message = row({ timestamp: 9, retracted: true, content: undefined });
        await el.updateComplete;
        touch(bubble, 'pointerdown', 200);
        touch(bubble, 'pointermove', 100);
        touch(bubble, 'pointerup', 100);
        expect(asked).toEqual([]);
    });

    it('puts up the reply banner in the chat page', async () => {
        const { rowOf, composer, done } = await page();
        const theirs = HISTORY[PAVEL]![0]!;
        const bubble = rowOf(theirs.timestamp).shadowRoot!.querySelector('.bubble')!;
        touch(bubble, 'pointerdown', 200);
        touch(bubble, 'pointermove', 100);
        touch(bubble, 'pointerup', 100);
        const c = await composer();
        expect(c.shadowRoot!.querySelector('.banner strong')?.textContent).toBe('Reply to Pavel');
        await done();
    });

    it("a double click's reply puts the caret at the field's end, the field focused already or not (WebKit keeps it there)", async () => {
        const { rowOf, composer, done } = await page();
        const theirs = HISTORY[PAVEL]![0]!;
        const c = await composer();
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.value = 'so far';
        area.focus();
        area.setSelectionRange(0, 0);
        const toEnd = vi.spyOn(c, 'focusAtEnd');
        rowOf(theirs.timestamp).shadowRoot!.querySelector('.row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0 }));
        await settle();
        expect(c.shadowRoot!.querySelector('.banner strong')?.textContent).toBe('Reply to Pavel');
        expect(toEnd).toHaveBeenCalledTimes(1);
        expect(area.selectionStart).toBe(area.value.length);
        await done();
    });

    it('a double click leaves an edit and a waiting forward be, and answers nothing where there is no field (a room we left)', async () => {
        const { store, view, rowOf, composer, done } = await page();
        const theirs = HISTORY[PAVEL]![0]!;
        const mine = HISTORY[PAVEL]!.find((m) => m.is_outgoing && m.content?.type === 'text')!;
        const twice = async () => {
            await composer().catch(() => undefined);
            rowOf(theirs.timestamp).shadowRoot!.querySelector('.row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0 }));
            await settle();
        };
        const d = drafts(store);
        d.edit(ACC, PAVEL, mine);
        d.setText(ACC, PAVEL, 'half corrected');
        await twice();
        expect(d.get(ACC, PAVEL)).toMatchObject({ editing: keyOf(mine), text: 'half corrected', reply: null });
        d.cancelEdit(ACC, PAVEL);
        d.forward(ACC, PAVEL, PAVEL, [keyOf(mine)], { author: 'You', body: 'y', thumb: '' } as never);
        await twice();
        expect(d.get(ACC, PAVEL).forward).not.toBeNull();
        expect(d.get(ACC, PAVEL).reply).toBeNull();
        d.cancelForward(ACC, PAVEL);
        // A reply already up moves to the message double-clicked, the words staying.
        d.setText(ACC, PAVEL, 'so far');
        d.replyTo(ACC, PAVEL, mine);
        await twice();
        expect(d.get(ACC, PAVEL)).toMatchObject({ text: 'so far', reply: { key: keyOf(theirs) } });
        d.cancelReply(ACC, PAVEL);
        // A room we left has Join in the field's place.
        view.chat = { ...view.chat!, groupchat: true, room_state: 'idle' } as ChatEntry;
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('aim-composer')).toBeNull();
        rowOf(theirs.timestamp).shadowRoot!.querySelector('.row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0 }));
        await settle();
        expect(d.get(ACC, PAVEL).reply).toBeNull();
        await done();
    });
});

// -- the composer's keys --------------------------------------------------------

describe('the composer keys', () => {
    it('asks to edit the newest own message on Up in an empty field, and takes the key only when answered', async () => {
        const el = await mount(document.createElement('aim-composer'));
        const area = el.shadowRoot!.querySelector('textarea')!;
        let asked = 0;
        el.addEventListener('edit-newest', () => asked++);
        expect(key(area, 'ArrowUp').defaultPrevented).toBe(false);
        expect(asked).toBe(1);
        el.addEventListener('edit-newest', (e) => e.preventDefault());
        expect(key(area, 'ArrowUp').defaultPrevented).toBe(true);
        // With words in the field the caret moves as ever.
        area.value = 'some words';
        area.dispatchEvent(new Event('input'));
        key(area, 'ArrowUp');
        expect(asked).toBe(2);
    });

    it('leaves Down to the field in an edit, on the last line too (never lose a draft), and Escape asks to drop the banner', async () => {
        const el = await mount(document.createElement('aim-composer'));
        el.editing = true;
        el.banner = { title: 'Editing message', body: '', cancel: 'Cancel edit' };
        el.value = 'first line\nlast line';
        await el.updateComplete;
        const area = el.shadowRoot!.querySelector('textarea')!;
        let cancelled = 0;
        el.addEventListener('cancel-banner', () => cancelled++);
        area.setSelectionRange(3, 3);
        expect(key(area, 'ArrowDown').defaultPrevented).toBe(false);
        expect(cancelled).toBe(0);
        area.setSelectionRange(area.value.length, area.value.length);
        expect(key(area, 'ArrowDown').defaultPrevented).toBe(false);
        expect(cancelled).toBe(0);
        const esc = key(area, 'Escape');
        expect(esc.defaultPrevented).toBe(true);
        expect(cancelled).toBe(1);
        // Escape with nothing up is left alone, for whoever else wants it.
        el.banner = null;
        await el.updateComplete;
        expect(key(area, 'Escape').defaultPrevented).toBe(false);
        expect(cancelled).toBe(1);
    });

    it('does not fire Down while not editing', async () => {
        const el = await mount(document.createElement('aim-composer'));
        let cancelled = 0;
        el.addEventListener('cancel-banner', () => cancelled++);
        key(el.shadowRoot!.querySelector('textarea')!, 'ArrowDown');
        expect(cancelled).toBe(0);
    });
});

describe('the composer reply keys', () => {
    it('asks for a reply step on Ctrl+Up / Ctrl+Down (and Cmd), taking the key only when answered', async () => {
        const el = await mount(document.createElement('aim-composer'));
        const area = el.shadowRoot!.querySelector('textarea')!;
        const asked: boolean[] = [];
        el.addEventListener('reply-step', (e) => asked.push((e as CustomEvent<{ older: boolean }>).detail.older));
        expect(key(area, 'ArrowUp', { ctrlKey: true }).defaultPrevented).toBe(false);
        el.addEventListener('reply-step', (e) => e.preventDefault());
        expect(key(area, 'ArrowUp', { metaKey: true }).defaultPrevented).toBe(true);
        expect(key(area, 'ArrowDown', { ctrlKey: true }).defaultPrevented).toBe(true);
        expect(asked).toEqual([true, true, false]);
        // Not with Shift or Alt held, and plain Up is still the edit's.
        key(area, 'ArrowUp', { ctrlKey: true, shiftKey: true });
        key(area, 'ArrowUp', { ctrlKey: true, altKey: true });
        key(area, 'ArrowUp');
        expect(asked).toHaveLength(3);
        // Nor during an edit.
        el.editing = true;
        await el.updateComplete;
        expect(key(area, 'ArrowUp', { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(asked).toHaveLength(3);
    });
});

describe('replyStep', () => {
    const rows = [
        row({ timestamp: 1, content: { type: 'text', body: 'oldest' } }),
        row({ timestamp: 2, is_outgoing: true }),
        row({ timestamp: 3, retracted: true, content: undefined }),
        row({ timestamp: 4, content: { type: 'call', state: 'ended', direction: 'out' } }),
        row({ timestamp: 5, content: { type: 'omemo_session', jid: PAVEL, device: 7, direction: 'in' } }),
        row({ timestamp: 6, content: { type: 'unreadable' } }),
        row({ timestamp: 7 }),
    ] as Message[];

    it('starts at the newest message, any sender, and walks older past what takes no reply', () => {
        expect(replyStep(rows, '', true)?.timestamp).toBe(7);
        expect(replyStep(rows, '@7', true)?.timestamp).toBe(2);
        expect(replyStep(rows, '@2', true)?.timestamp).toBe(1);
        // The oldest held stays put (the caller pages older).
        expect(replyStep(rows, '@1', true)?.timestamp).toBe(1);
        // A reply to a row no longer held starts again from the newest.
        expect(replyStep(rows, '@99', true)?.timestamp).toBe(7);
        expect(replyStep([], '', true)).toBeUndefined();
    });

    it('walks back toward the newest and drops the reply past it; Down with none is not its key', () => {
        expect(replyStep(rows, '@1', false)?.timestamp).toBe(2);
        expect(replyStep(rows, '@2', false)?.timestamp).toBe(7);
        expect(replyStep(rows, '@7', false)).toBeNull();
        expect(replyStep(rows, '@99', false)).toBeNull();
        expect(replyStep(rows, '', false)).toBeUndefined();
    });
});

describe('newestOwnEditable', () => {
    it('skips tombstones and call rows, and gives nothing off the tail', () => {
        const rows = [
            row({ timestamp: 1, is_outgoing: true, content: { type: 'text', body: 'older' } }),
            row({ timestamp: 2, is_outgoing: false }),
            row({ timestamp: 3, is_outgoing: true, retracted: true, content: undefined }),
            row({ timestamp: 4, is_outgoing: true, content: { type: 'call', state: 'ended', direction: 'out' } }),
        ];
        expect(newestOwnEditable(rows, true)?.timestamp).toBe(1);
        expect(newestOwnEditable(rows, false)).toBeNull();
        expect(newestOwnEditable([rows[1]!], true)).toBeNull();
    });
});

describe('the chat page keys', () => {
    const newestOwn = [...HISTORY[PAVEL]!]
        .sort((a, b) => b.timestamp - a.timestamp)
        .find((m) => m.is_outgoing && !m.retracted && m.content?.type !== 'call')!;

    it('Up picks up the newest own message; Down leaves it up; Escape puts it back, then leaves a reply', async () => {
        const { store, composer, done } = await page();
        let c = await composer();
        const area = () => c.shadowRoot!.querySelector('textarea')!;
        key(area(), 'ArrowUp');
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).editing).toBe(mockId(newestOwn.timestamp));
        expect(c.shadowRoot!.querySelector('.banner strong')?.textContent).toBe('Editing message');
        expect(area().value).toBe((newestOwn.content as { body: string }).body);
        // Down from the end of the (one-line) correction is the field's: the
        // edit stays (the owner, 2026-12-16: a tester lost his correction to it).
        area().setSelectionRange(area().value.length, area().value.length);
        key(area(), 'ArrowDown');
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).editing).toBe(mockId(newestOwn.timestamp));
        // Escape puts the unchanged message back, unasked.
        expect(key(area(), 'Escape').defaultPrevented).toBe(true);
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).editing).toBe('');
        expect(c.shadowRoot!.querySelector('.banner')).toBeNull();
        expect(area().value).toBe('');
        // Escape drops a reply; with none the key goes on to the window.
        drafts(store).replyTo(ACC, PAVEL, HISTORY[PAVEL]![0]!);
        c = await composer();
        expect(c.shadowRoot!.querySelector('.banner strong')?.textContent).toBe('Reply to Pavel');
        expect(key(area(), 'Escape').defaultPrevented).toBe(true);
        expect(drafts(store).get(ACC, PAVEL).reply).toBeNull();
        c = await composer();
        expect(key(area(), 'Escape').defaultPrevented).toBe(false);
        await done();
    });

    it('the "Editing message" bar shows a line of the message, and a click goes to it', async () => {
        const { store, composer, done } = await page();
        drafts(store).edit(ACC, PAVEL, newestOwn);
        const c = await composer();
        const bar = c.shadowRoot!.querySelector('.banner')!;
        expect(bar.querySelector('strong')?.textContent).toBe('Editing message');
        const first = (newestOwn.content as { body: string }).body.split('\n')[0];
        expect(bar.querySelector('.text > span')?.textContent).toBe(first);
        // Changing the field does not change the line: it is the message as sent.
        drafts(store).setText(ACC, PAVEL, 'something else entirely');
        const c2 = await composer();
        expect(c2.shadowRoot!.querySelector('.banner .text > span')?.textContent).toBe(first);
        const go = c2.shadowRoot!.querySelector<HTMLButtonElement>('.banner button.goto')!;
        expect(go.title).toBe('Go to the message');
        go.click();
        expect(store.history.state.highlight).toBe(keyOf(newestOwn));
        // The edit stays up; only the cross ends it.
        expect(drafts(store).get(ACC, PAVEL).editing).toBe(keyOf(newestOwn));
        await done();
    });

    it('Escape after an edit begun from the menu gives back the draft it displaced; Down never does', async () => {
        const { store, composer, done } = await page();
        drafts(store).setText(ACC, PAVEL, 'half a thought');
        drafts(store).edit(ACC, PAVEL, newestOwn);
        const c = await composer();
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.setSelectionRange(area.value.length, area.value.length);
        key(area, 'ArrowDown');
        await composer();
        expect(drafts(store).get(ACC, PAVEL).editing).toBe(keyOf(newestOwn));
        key(area, 'Escape');
        await composer();
        expect(drafts(store).get(ACC, PAVEL)).toMatchObject({ editing: '', text: 'half a thought' });
        // Up with words in the field is the caret's, not an edit.
        key(area, 'ArrowUp');
        expect(drafts(store).get(ACC, PAVEL).editing).toBe('');
        await done();
    });

    it('Ctrl+Up replies to the newest, again to older ones; Ctrl+Down walks back and out; Escape drops it', async () => {
        const { store, composer, done } = await page();
        const answerable = store.state.messages.filter((m) => !m.retracted && m.content?.type !== 'call' && m.content?.type !== 'omemo_session' && m.content?.type !== 'unreadable');
        const newest = answerable[answerable.length - 1]!;
        const older = answerable[answerable.length - 2]!;
        let c = await composer();
        const area = () => c.shadowRoot!.querySelector('textarea')!;
        expect(key(area(), 'ArrowUp', { ctrlKey: true }).defaultPrevented).toBe(true);
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).reply?.key).toBe(keyOf(newest));
        expect(store.history.state.highlight).toBe(keyOf(newest));
        expect(c.shadowRoot!.querySelector('.banner strong')?.textContent).toMatch(/^Reply to /);
        key(area(), 'ArrowUp', { ctrlKey: true });
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).reply?.key).toBe(keyOf(older));
        expect(store.history.state.highlight).toBe(keyOf(older));
        key(area(), 'ArrowDown', { ctrlKey: true });
        expect(drafts(store).get(ACC, PAVEL).reply?.key).toBe(keyOf(newest));
        expect(key(area(), 'ArrowDown', { ctrlKey: true }).defaultPrevented).toBe(true);
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).reply).toBeNull();
        expect(c.shadowRoot!.querySelector('.banner')).toBeNull();
        // With no reply up, Ctrl+Down is left to the field.
        expect(key(area(), 'ArrowDown', { ctrlKey: true }).defaultPrevented).toBe(false);
        // Escape drops one begun with the key.
        key(area(), 'ArrowUp', { metaKey: true });
        c = await composer();
        expect(drafts(store).get(ACC, PAVEL).reply?.key).toBe(keyOf(newest));
        expect(key(area(), 'Escape').defaultPrevented).toBe(true);
        expect(drafts(store).get(ACC, PAVEL).reply).toBeNull();
        // Plain Up is still the edit of our own newest.
        await composer();
        key(area(), 'ArrowUp');
        expect(drafts(store).get(ACC, PAVEL).editing).toBe(mockId(newestOwn.timestamp));
        await done();
    });

    it('Up does nothing while the window is off the tail', async () => {
        const { transport, store } = await seeded();
        const opened = store.openChat(PAVEL);
        transport.answer('message', 'history', [row({ timestamp: 5, is_outgoing: true })] as never);
        await opened;
        // A jump whose slice does not hold the anchor replaces the window and leaves the tail behind.
        store.history.gotoTimestamp(1);
        transport.answer('message', 'goto', { anchor: 1, messages: [row({ timestamp: 1, is_outgoing: true })] } as never);
        await flush();
        expect(store.history.state.atTail).toBe(false);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        view.messages = store.state.messages;
        await mount(view);
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        expect(key(c.shadowRoot!.querySelector('textarea')!, 'ArrowUp').defaultPrevented).toBe(false);
        expect(drafts(store).get(ACC, PAVEL).editing).toBe('');
        view.remove();
    });
});

// -- the selection bar ------------------------------------------------------------

describe('the selection bar', () => {
    const own = HISTORY[PAVEL]!.find((m) => m.is_outgoing && !m.retracted)!;
    const theirs = HISTORY[PAVEL]![0]!;
    const buttons = (view: AimChatView) =>
        [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('header button')].map((b) => b.title);

    it('offers Forward, Copy and Delete for one own message, then Cancel; no Reply, Edit or View XML (the owner, 2026-12-07)', async () => {
        const { store, view, done } = await page();
        selection(store).toggle(own);
        await view.updateComplete;
        expect(buttons(view)).toEqual(['Forward…', 'Copy', 'Delete…', 'Clear selection']);
        // Each in words with how many it takes.
        const words = [...view.shadowRoot!.querySelectorAll<HTMLButtonElement>('header .pick-main')].map((b) => b.textContent!.replace(/\s+/g, ' ').trim());
        expect(words).toEqual(['Forward 1', 'Copy 1', 'Delete 1']);
        // Delete asks first, then retracts (a call since #99: its refusal is told).
        const retract = vi.spyOn(store.api, 'messageRetract');
        view.shadowRoot!.querySelector<HTMLButtonElement>('header button[title="Delete…"]')!.click();
        await settle();
        const dialog = store.ui.state.dialog!;
        expect(dialog.type === 'confirm' && dialog.title).toBe('Delete message?');
        expect(dialog.type === 'confirm' && dialog.text).toBe('For everyone, it will read “Message retracted”; the text stays in its history here.');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await settle();
        expect(retract).toHaveBeenCalledWith(ACC, PAVEL, keyOf(own));
        await done();
    });

    it('folds Delete… for another\'s message and for a tombstone; keeps Delete… for ours in a room', async () => {
        const { store, view, done } = await page();
        selection(store).toggle(theirs);
        await view.updateComplete;
        expect(buttons(view)).not.toEqual(expect.arrayContaining(['Delete…']));
        selection(store).clear();
        const gone = HISTORY[PAVEL]!.find((m) => m.retracted)!;
        selection(store).toggle({ ...gone, is_outgoing: true });
        await view.updateComplete;
        expect(buttons(view)).not.toEqual(expect.arrayContaining(['Edit']));
        // A tombstone has no words: Copy is there, off, saying why.
        const copy = view.shadowRoot!.querySelector<HTMLButtonElement>('header .pick-main[data-act="copy"]')!;
        expect(copy.disabled).toBe(true);
        expect(copy.title).toBe('No text to copy');
        await done();
        const room = await page(ROOM);
        const mine = { ...HISTORY[ROOM]!.at(-1)!, is_outgoing: true };
        selection(room.store).toggle(mine);
        await room.view.updateComplete;
        expect(buttons(room.view)).not.toEqual(expect.arrayContaining(['Edit']));
        // A room retracts ours by its stanza-id (anotherim-js#99).
        expect(buttons(room.view)).toEqual(expect.arrayContaining(['Delete…']));
        await room.done();
    });
});

// -- swipe to close -----------------------------------------------------------

describe('swipe the chat to the left to close it (the user, 2026-10-29)', () => {
    async function narrow<T>(fn: () => Promise<T>): Promise<T> {
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 400;
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 720px'), media: q, addEventListener() {}, removeEventListener() {} }));
        try {
            return await fn();
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
            vi.unstubAllGlobals();
        }
    }

    it('a leftward drag off the bubbles, past the threshold, goes back to the list; short of it, the chat stays', async () => {
        await narrow(async () => {
            const p = await page();
            await p.view.updateComplete;
            const scroll = p.view.shadowRoot!.querySelector('.scroll')!;
            touch(scroll, 'pointerdown', 300, 300, { isPrimary: true });
            touch(scroll, 'pointermove', 280, 300, { isPrimary: true });
            // 50 px, under even a fling's share of the width.
            touch(scroll, 'pointermove', 250, 302, { isPrimary: true });
            touch(scroll, 'pointerup', 250, 302, { isPrimary: true });
            await new Promise((r) => setTimeout(r, 260));
            expect(p.store.state.openChat).toBe(PAVEL);
            touch(scroll, 'pointerdown', 300, 300, { isPrimary: true });
            touch(scroll, 'pointermove', 280, 300, { isPrimary: true });
            expect(p.view.style.transform).toBe('translateX(-20px)');
            touch(scroll, 'pointermove', 120, 305, { isPrimary: true });
            touch(scroll, 'pointerup', 120, 305, { isPrimary: true });
            await new Promise((r) => setTimeout(r, 260));
            expect(p.store.state.openChat).toBe('');
            expect(p.view.style.transform).toBe('');
            await p.done();
        });
    });

    it("a drag from the right edge's band closes even over a bubble, and the bubble's reply stands aside there", async () => {
        await narrow(async () => {
            const p = await page();
            await p.view.updateComplete;
            const row = p.rows().find((r) => r.message && !r.message.retracted)!;
            await row.updateComplete;
            const replies: unknown[] = [];
            row.addEventListener('swipe-reply', (e) => replies.push((e as CustomEvent).detail));
            const bubble = row.shadowRoot!.querySelector('.bubble')!;
            touch(bubble, 'pointerdown', 392, 300, { isPrimary: true });
            touch(bubble, 'pointermove', 372, 300, { isPrimary: true });
            touch(bubble, 'pointermove', 200, 300, { isPrimary: true });
            touch(bubble, 'pointerup', 200, 300, { isPrimary: true });
            await new Promise((r) => setTimeout(r, 260));
            expect(replies).toEqual([]);
            expect(p.store.state.openChat).toBe('');
            await p.done();
        });
    });

    it('on a bubble the same drag is the reply swipe, never the close; nor with the composer holding the caret, nor wide', async () => {
        await narrow(async () => {
            const p = await page();
            await p.view.updateComplete;
            const row = p.rows().find((r) => r.message && !r.message.retracted)!;
            await row.updateComplete;
            const replies: unknown[] = [];
            row.addEventListener('swipe-reply', (e) => replies.push((e as CustomEvent).detail));
            const bubble = row.shadowRoot!.querySelector('.bubble')!;
            touch(bubble, 'pointerdown', 300, 300, { isPrimary: true });
            touch(bubble, 'pointermove', 280, 300, { isPrimary: true });
            touch(bubble, 'pointermove', 120, 300, { isPrimary: true });
            touch(bubble, 'pointerup', 120, 300, { isPrimary: true });
            await new Promise((r) => setTimeout(r, 260));
            expect(replies.length).toBe(1);
            expect(p.store.state.openChat).toBe(PAVEL);
            // The keyboard up: the composer has the caret.
            const c = await p.composer();
            c.focus();
            const scroll = p.view.shadowRoot!.querySelector('.scroll')!;
            if (c.hasCaret) {
                touch(scroll, 'pointerdown', 300, 300, { isPrimary: true });
                touch(scroll, 'pointermove', 280, 300, { isPrimary: true });
                touch(scroll, 'pointermove', 100, 300, { isPrimary: true });
                touch(scroll, 'pointerup', 100, 300, { isPrimary: true });
                await new Promise((r) => setTimeout(r, 260));
                expect(p.store.state.openChat).toBe(PAVEL);
            }
            await p.done();
        });
        // Both panes stand: no close swipe.
        const p = await page();
        await p.view.updateComplete;
        const scroll = p.view.shadowRoot!.querySelector('.scroll')!;
        touch(scroll, 'pointerdown', 900, 300, { isPrimary: true });
        touch(scroll, 'pointermove', 880, 300, { isPrimary: true });
        touch(scroll, 'pointermove', 300, 300, { isPrimary: true });
        touch(scroll, 'pointerup', 300, 300, { isPrimary: true });
        await new Promise((r) => setTimeout(r, 260));
        expect(p.store.state.openChat).toBe(PAVEL);
        await p.done();
    });
});
