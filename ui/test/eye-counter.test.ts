// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { readers, readersOf, SEND_CHAT_MARKERS } from '../src/state/readers.js';
import { privacyChoices } from '../src/state/privacy-choices.js';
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
    el.seenCount = count;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('the eye and its count', () => {
    it('says 1 right after the eye, a control labelled for a screen reader', async () => {
        const el = await row(1);
        const eye = el.shadowRoot!.querySelector('.meta .read-eye')!;
        expect(eye.tagName).toBe('BUTTON');
        expect(eye.querySelector('svg[data-icon="eye"]')).not.toBeNull();
        expect(eye.querySelector('.read-count')!.textContent).toBe('1');
        expect(eye.lastElementChild!.classList.contains('read-count')).toBe(true);
        expect(eye.getAttribute('aria-label')).toBe('Read by 1 person');
    });

    it('draws none with no count', async () => {
        const el = await row(0);
        expect(el.shadowRoot!.querySelector('.read-eye')).toBeNull();
    });
});

describe("a room's readers", () => {
    it('counts those whose read point is at or past the message', () => {
        const list = [
            { reader: 'occ:a', nick: 'a', real_jid: '', timestamp: 300, read_at: 0 },
            { reader: 'occ:b', nick: 'b', real_jid: '', timestamp: 200, read_at: 0 },
            { reader: 'occ:c', nick: 'c', real_jid: '', timestamp: 100, read_at: 0 },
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
        const pc = privacyChoices(store);
        // Unread: no count (fail private); read, the account's own value.
        expect(r.counting('ann@another.im')).toBe(false);
        await pc.refresh('ann@another.im');
        await pc.refresh('bob@example.org');
        expect(r.counting('ann@another.im')).toBe(true);
        pc.set('ann@another.im', SEND_CHAT_MARKERS, false);
        expect(r.counting('ann@another.im')).toBe(false);
        // Each account's own (libtacky issue #88): another account still counts.
        expect(r.counting('bob@example.org')).toBe(true);
        pc.set('ann@another.im', SEND_CHAT_MARKERS, true);
        expect(r.counting('ann@another.im')).toBe(true);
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
    it("a room's read rows carry the pair, said as how many read, and the room's eye (not the 1:1 one)", async () => {
        const room = 'tacky@conference.another.im';
        const p = await open(room);
        p.backend.notify('mock', 'readers', { jid: room, nicks: ['reed', 'mira', 'Kalev'] });
        const own = () => [...p.view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => r.message?.is_outgoing);
        await waitUntil(() => own().length > 0 && own().every((r) => r.shadowRoot?.querySelector('.tick--read')?.getAttribute('aria-label') === 'Read by 3 people'));
        expect(p.eye()!.classList.contains('read-eye--seen')).toBe(true);
        expect(p.eye()!.tagName).toBe('BUTTON');
        await p.done();
    });

    it('a 1:1 chat: an eye with 1 on every row of ours the peer read, read markers off none', async () => {
        const p = await open('pavel@another.im');
        await waitUntil(() => p.eye() !== null);
        const rows = () => [...p.view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => r.message);
        const read = rows().filter((r) => r.message!.is_outgoing && r.message!.remote_status === 'read');
        expect(read.length).toBeGreaterThan(0);
        expect(read.every((r) => r.shadowRoot!.querySelector('.read-eye .read-count')?.textContent === '1')).toBe(true);
        expect(rows().filter((r) => !(r.message!.is_outgoing && r.message!.remote_status === 'read')).every((r) => !r.shadowRoot!.querySelector('.read-eye'))).toBe(true);
        privacyChoices(p.store).set(p.store.state.activeAccount, SEND_CHAT_MARKERS, false);
        await waitUntil(() => p.eye() === null);
        privacyChoices(p.store).set(p.store.state.activeAccount, SEND_CHAT_MARKERS, true);
        await waitUntil(() => p.eye() !== null);
        await p.done();
    });
});
