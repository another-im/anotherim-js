// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { SEND_CHAT_MARKERS } from '../src/state/readers.js';
import { setLanguage } from '../src/i18n/index.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { keyOf } from '../src/protocol/message-key.js';
import { viewsHead } from '../src/views/room-views.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import '../src/views/message-row.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * Who read our message in a room, Telegram's way (the user, 2026-11-18:
 * "Let it work like Telegram"): one check sent, two once any occupant read
 * it; its menu headed by the pair, "N views" and a few faces, a tap on that
 * line listing who. A 1:1 chat keeps its eye.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im?join';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: ACC,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        remote_status: '',
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

afterEach(() => document.body.replaceChildren());

async function ownRow(over: Partial<Message>, readBy = 0): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = msg(over);
    el.readBy = readBy;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe("a room row's ticks", () => {
    it('one check while only the server has it', async () => {
        const el = await ownRow({});
        expect(el.shadowRoot!.querySelector('.row')!.getAttribute('data-status')).toBe('sent');
        const t = el.shadowRoot!.querySelector('.tick--sent')!;
        expect(t.querySelectorAll('svg path')).toHaveLength(1);
        expect(t.getAttribute('aria-label')).toBe('Sent');
    });

    it('two once an occupant read it, said as how many', async () => {
        const el = await ownRow({ remote_status: 'read' }, 3);
        expect(el.shadowRoot!.querySelector('.row')!.getAttribute('data-status')).toBe('read');
        const t = el.shadowRoot!.querySelector('.tick--read')!;
        expect(t.querySelectorAll('svg path')).toHaveLength(2);
        expect(t.getAttribute('aria-label')).toBe('Read by 3 people');
        expect(el.shadowRoot!.querySelector('.read-eye')).toBeNull();
    });

    it('a read pair with no reader known yet says Read', async () => {
        const el = await ownRow({ remote_status: 'read' });
        expect(el.shadowRoot!.querySelector('.tick--read')!.getAttribute('aria-label')).toBe('Read');
    });
});

async function readersStore(list: Array<{ nick: string; timestamp: number; real_jid?: string; reader?: string }>) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const { readers } = await import('../src/state/readers.js');
    readers(store).list(ACC, ROOM);
    transport.answer(
        'message',
        'readers',
        list.map((r) => ({ reader: r.reader ?? `occ:${r.nick}`, nick: r.nick, real_jid: r.real_jid ?? '', timestamp: r.timestamp })),
    );
    await flush();
    return store;
}

const ROOM_CHAT = { jid: ROOM, groupchat: true };

describe('the views line over our room message’s menu', () => {
    it('counts the readers at or past the message, plural by language, with up to three faces', async () => {
        const store = await readersStore([
            { nick: 'reed', timestamp: 3000 },
            { nick: 'mira', timestamp: 2000 },
            { nick: 'Kalev', timestamp: 2000 },
            { nick: 'tlasol', timestamp: 1500 },
            { nick: 'asx', timestamp: 500 },
        ]);
        const at = { x: 1, y: 2 };
        expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 4000 }), at)).toBeUndefined();
        const one = viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 2500 }), at)!;
        expect(one.label).toBe('1 view');
        expect(one.aria).toBe('Read by 1 person');
        const four = viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 1000 }), at)!;
        expect(four.label).toBe('4 views');
        expect(four.aria).toBe('Read by 4 people');
        expect(four.faces.map((f) => f.jid)).toEqual([
            'tacky@conference.another.im/reed',
            'tacky@conference.another.im/mira',
            'tacky@conference.another.im/Kalev',
        ]);
        try {
            await setLanguage('ru');
            expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 2500 }), at)!.label).toBe('1 просмотр');
            expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 1000 }), at)!.label).toBe('4 просмотра');
            expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 100 }), at)!.label).toBe('5 просмотров');
            await setLanguage('uk');
            expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 100 }), at)!.label).toBe('5 переглядів');
            await setLanguage('et');
            expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 100 }), at)!.label).toBe('5 vaatamist');
            await setLanguage('es');
            expect(viewsHead(store, ACC, ROOM_CHAT, msg({ timestamp: 2500 }), at)!.label).toBe('1 vista');
        } finally {
            await setLanguage('en');
        }
    });

    it('none for a 1:1 chat, a message of theirs, one not sent yet, or with read markers off', async () => {
        const store = await readersStore([{ nick: 'reed', timestamp: 3000 }]);
        const at = { x: 0, y: 0 };
        expect(viewsHead(store, ACC, ROOM_CHAT, msg(), at)).toBeDefined();
        expect(viewsHead(store, ACC, { jid: 'pavel@another.im', groupchat: false }, msg(), at)).toBeUndefined();
        expect(viewsHead(store, ACC, ROOM_CHAT, msg({ is_outgoing: false }), at)).toBeUndefined();
        expect(viewsHead(store, ACC, ROOM_CHAT, msg({ server_status: 'sending' }), at)).toBeUndefined();
        store.settings.set(SEND_CHAT_MARKERS, '0');
        expect(viewsHead(store, ACC, ROOM_CHAT, msg(), at)).toBeUndefined();
    });

    it('drawn over the items with the pair, its words and faces; a tap lists who read it, a tap on one their card', async () => {
        const store = await readersStore([
            { nick: 'reed', timestamp: 3000 },
            { nick: 'mira', timestamp: 2000, real_jid: 'mira@example.org' },
        ]);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.appendChild(overlays);
        const head = viewsHead(store, ACC, ROOM_CHAT, msg(), { x: 10, y: 20 })!;
        store.ui.menu({ x: 10, y: 20, head, items: [{ label: 'Copy', icon: 'contentCopy', run: () => {} }] });
        await overlays.updateComplete;
        const root = overlays.shadowRoot!;
        const line = root.querySelector<HTMLButtonElement>('.menu button.views')!;
        expect(line).not.toBeNull();
        // Above the items, not one of them (the keys' item walk keeps its indices).
        expect(line.nextElementSibling!.classList.contains('item')).toBe(true);
        expect(line.querySelector('svg[data-icon="doneAll"]')).not.toBeNull();
        expect(line.querySelector('.label')!.textContent).toBe('2 views');
        expect(line.getAttribute('aria-label')).toBe('Read by 2 people');
        expect(line.querySelectorAll('.faces aim-avatar')).toHaveLength(2);
        line.click();
        await overlays.updateComplete;
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Read by 2 people');
        expect(menu.head).toBeUndefined();
        expect(menu.items.map((i) => [i.label, i.subtitle ?? '', i.avatar?.jid])).toEqual([
            ['reed', '', 'tacky@conference.another.im/reed'],
            ['mira', 'mira@example.org', 'tacky@conference.another.im/mira'],
        ]);
        expect([...root.querySelectorAll('.menu button.item .line1, .menu button.item > .label:not(.two)')].map((x) => x.textContent)).toEqual(['reed', 'mira']);
        menu.items[0]!.run();
        const sheet = [...store.ui.state.sheets, ...store.ui.state.attached].find((x) => x.kind === 'contact-info')!;
        expect(sheet.props).toMatchObject({ acc: ACC, room: ROOM, nick: 'reed', occupantId: 'reed' });
    });
});

/** The mock's world in a chat view, `jid` open. */
async function open(jid: string) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const st = store.state;
        view.acc = st.activeAccount;
        view.chat = st.chats.find((c) => c.jid === st.openChat) ?? null;
        view.messages = st.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
    const menuOn = (r: AimMessageRow) => {
        const b = r.shadowRoot!.querySelector('.bubble')!;
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 50, clientY: 60 }));
        return store.ui.state.menu;
    };
    return { store, backend, view, rows, menuOn, done: () => backend.stop() };
}

describe('in the chat view', () => {
    it("a room's own rows: the pair on every one up to the newest read, no eye; the menu heads with the views", async () => {
        const room = 'tacky@conference.another.im';
        const p = await open(room);
        const own = () => p.rows().filter((r) => r.message?.is_outgoing);
        await waitUntil(() => own().length > 0);
        expect(own().every((r) => r.shadowRoot!.querySelector('.tick--sent'))).toBe(true);
        expect(p.menuOn(own()[0]!)?.head).toBeUndefined();
        p.store.ui.closeMenu();
        p.backend.notify('mock', 'readers', { jid: room, nicks: ['reed', 'mira'] });
        await waitUntil(() => own().every((r) => r.shadowRoot!.querySelector('.tick--read')));
        expect(p.rows().some((r) => r.shadowRoot!.querySelector('.read-eye'))).toBe(false);
        const menu = p.menuOn(own()[0]!)!;
        expect(menu.head!.label).toBe('2 views');
        expect(menu.head!.faces.map((f) => f.name)).toEqual(['mira', 'reed']);
        // The message's own items are all still there under it.
        expect(menu.items.length).toBeGreaterThan(1);
        menu.head!.run();
        expect(p.store.ui.state.menu!.items.map((i) => i.label)).toEqual(['mira', 'reed']);
        await p.done();
    });

    it('a 1:1 chat: the eye stays on the newest read row, and the menu has no views line', async () => {
        const p = await open('pavel@another.im');
        await waitUntil(() => p.rows().some((r) => r.shadowRoot?.querySelector('.read-eye')));
        const withEye = p.rows().filter((r) => r.shadowRoot!.querySelector('.read-eye'));
        expect(withEye).toHaveLength(1);
        expect(withEye[0]!.shadowRoot!.querySelector('.read-eye')!.getAttribute('aria-label')).toBe('Read by 1 person');
        expect(withEye[0]!.shadowRoot!.querySelector('.tick--read')!.getAttribute('aria-label')).toBe('Read');
        const m = p.menuOn(withEye[0]!)!;
        expect(m.head).toBeUndefined();
        expect(keyOf(withEye[0]!.message)).toBeTruthy();
        await p.done();
    });
});
