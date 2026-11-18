// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { readers, readersOf, SEND_CHAT_MARKERS } from '../src/state/readers.js';
import { Store } from '../src/state/store.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { waitUntil } from './timing.js';

/*
 * The eye's count and who read (the user, 2026-10-29: "(eye) 1 which means
 * "1 person read it". in public chats we can have "10 persons read it".
 * just (eye) 10. and when it is not 1, you can hover the (eye) 10 and watch
 * particpiants (who read it) list").
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im?join';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'me@example.com',
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        remote_status: 'read',
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

async function row(count: number): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = msg();
    el.readHere = true;
    el.readCount = count;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('the eye and its count', () => {
    it('says 1 right after the eye in a 1:1 chat, with no list', async () => {
        const el = await row(1);
        const eye = el.shadowRoot!.querySelector('.meta .read-eye')!;
        expect(eye.tagName).toBe('SPAN');
        expect(eye.querySelector('svg[data-icon="eye"]')).not.toBeNull();
        expect(eye.querySelector('.read-count')!.textContent).toBe('1');
        expect(eye.lastElementChild!.classList.contains('read-count')).toBe(true);
        expect(eye.getAttribute('aria-label')).toBe('Read by 1 person');
        expect(el.shadowRoot!.querySelector('button.read-eye')).toBeNull();
    });

    it('draws the eye alone with no count to give', async () => {
        const el = await row(0);
        const eye = el.shadowRoot!.querySelector('.meta .read-eye')!;
        expect(eye.querySelector('.read-count')).toBeNull();
        expect(eye.getAttribute('aria-label')).toBe('Read up to here');
    });
});

describe("a room's readers", () => {
    it('counts those whose read point is at or past the message', () => {
        const list = [
            { reader: 'occ:a', nick: 'a', real_jid: '', timestamp: 300 },
            { reader: 'occ:b', nick: 'b', real_jid: '', timestamp: 200 },
            { reader: 'occ:c', nick: 'c', real_jid: '', timestamp: 100 },
        ];
        expect(readersOf(list, 200).map((r) => r.nick)).toEqual(['a', 'b']);
        expect(readersOf(list, 301)).toEqual([]);
        expect(readersOf(list, 0)).toEqual([]);
    });

    it('are read once, then kept by <Readers>, the newest move first', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const r = readers(store);
        let told = 0;
        r.subscribe(() => told++);
        expect(r.list(ACC, ROOM)).toEqual([]);
        expect(transport.calls('message', 'readers').map(([a]) => a.chat)).toEqual([ROOM]);
        transport.answer('message', 'readers', [
            { reader: 'occ:a', nick: 'reed', real_jid: '', timestamp: '200' },
            { reader: 'occ:b', nick: 'mira', real_jid: '', timestamp: 100 },
        ]);
        await flush();
        expect(r.of(ACC, ROOM, 150).map((x) => x.nick)).toEqual(['reed']);
        transport.event('message', 'Readers', { acc: ACC, jid: ROOM, reader: 'occ:b', nick: 'mira', real_jid: '', timestamp: 300 });
        expect(r.list(ACC, ROOM).map((x) => [x.nick, x.timestamp])).toEqual([
            ['mira', 300],
            ['reed', 200],
        ]);
        expect(r.of(ACC, ROOM, 150)).toHaveLength(2);
        expect(told).toBeGreaterThanOrEqual(2);
        // Read once: the event kept it current.
        expect(transport.calls('message', 'readers')).toHaveLength(1);
        // A cleared history forgets them.
        transport.event('message', 'Cleared', { acc: ACC, jid: ROOM });
        expect(r.list(ACC, ROOM)).toEqual([]);
        expect(transport.calls('message', 'readers')).toHaveLength(2);
    });

    it('count nothing while read markers are off', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const r = readers(store);
        expect(r.counting).toBe(true);
        store.settings.set(SEND_CHAT_MARKERS, '0');
        expect(r.counting).toBe(false);
        store.settings.set(SEND_CHAT_MARKERS, '1');
        expect(r.counting).toBe(true);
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
    const eye = () => {
        for (const r of view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')) {
            const e = r.shadowRoot?.querySelector('.read-eye');
            if (e) return e;
        }
        return null;
    };
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, backend, view, eye, done };
}

describe('the eye in the chat view', () => {
    it("a room has no eye (the user, 2026-11-18: \"Let it work like Telegram\"): its read rows carry the pair, said as how many read", async () => {
        const room = 'tacky@conference.another.im';
        const p = await open(room);
        p.backend.notify('mock', 'readers', { jid: room, nicks: ['reed', 'mira', 'Kalev'] });
        const own = () => [...p.view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => r.message?.is_outgoing);
        await waitUntil(() => own().length > 0 && own().every((r) => r.shadowRoot?.querySelector('.tick--read')?.getAttribute('aria-label') === 'Read by 3 people'));
        expect(p.eye()).toBeNull();
        await p.done();
    });

    it('a 1:1 chat keeps its one eye, read markers off none', async () => {
        const p = await open('pavel@another.im');
        await waitUntil(() => p.eye() !== null);
        expect(p.eye()!.querySelector('.read-count')!.textContent).toBe('1');
        expect(p.eye()!.tagName).toBe('SPAN');
        p.store.settings.set(SEND_CHAT_MARKERS, '0');
        await waitUntil(() => p.eye() === null);
        p.store.settings.set(SEND_CHAT_MARKERS, '1');
        await waitUntil(() => p.eye() !== null);
        await p.done();
    });
});
