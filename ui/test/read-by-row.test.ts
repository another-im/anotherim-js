// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { readEyes } from '../src/state/read-eyes.js';
import { readers } from '../src/state/readers.js';
import { fakeBackend, flush } from './fake-transport.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import '../src/views/message-row.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { waitUntil } from './timing.js';

/*
 * The read row atop our message's menu (the user, 2026-11-18, "Let it work
 * like Telegram"; #148's first group, "(own) read count"): "✓✓ N views" with
 * the readers' faces, first in every menu of our read message, whichever
 * part of the bubble it was opened on (#143, #144: the words, a file, the
 * bubble's edge) and by a long press as by a right-click, and whether or
 * not the chat's eyes are shown, since the row is not an eye.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

afterEach(() => document.body.replaceChildren());

async function open(jid: string, before?: (store: Store) => void) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    before?.(store);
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
    const own = () => rows().filter((r) => r.message?.is_outgoing);
    const rightClick = (el: Element) => {
        store.ui.closeMenu();
        const b = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: b.left + 2, clientY: b.top + 2 }));
        return store.ui.state.menu;
    };
    return { store, backend, view, rows, own, rightClick, done: () => backend.stop() };
}

/** Our picture in the room, before anyone read it: the file menu's case. */
function ownPicture(backend: Backend) {
    backend.notify('mock', 'message', {
        jid: ROOM,
        message: {
            is_outgoing: true,
            server_status: '',
            content: {
                type: 'media',
                caption: 'The pond at dawn',
                attachments: [{ type: 'image', url: 'https://example.org/upload/rb-1.png', name: 'pond.png', mime: 'image/png', size: 4, path: '', thumb_width: 160, thumb_height: 120 }],
            },
        },
    });
}

describe("our room message's menu starts with who read it", () => {
    it('on the words, a picture, the caption and the bubble alike', async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.own().length > 0);
        ownPicture(p.backend);
        const pic = () => p.own().find((r) => r.message?.content?.caption === 'The pond at dawn');
        await waitUntil(() => !!pic()?.shadowRoot?.querySelector('.file[data-att="0"]'));
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['reed', 'mira'] });
        await waitUntil(() => p.own().every((r) => r.shadowRoot!.querySelector('.tick--read')));
        const text = p.own().find((r) => r.message?.content?.type === 'text')!;
        const at = {
            words: text.shadowRoot!.querySelector('.body')!,
            bubble: text.shadowRoot!.querySelector('.bubble')!,
            picture: pic()!.shadowRoot!.querySelector('.file[data-att="0"] > *')!,
            caption: pic()!.shadowRoot!.querySelector('.body')!,
        };
        for (const [where, el] of Object.entries(at)) {
            const menu = p.rightClick(el);
            expect(menu?.head?.label, where).toBe('2 views');
            expect(menu!.head!.faces.map((f) => f.name), where).toEqual(['mira', 'reed']);
        }
        // The file's own menu is the file's (#143) and still headed so.
        expect(p.rightClick(at.picture)!.items.map((i) => i.label)).toContain('Copy URL');
        await p.done();
    });

    it('on a long press as on a right-click', async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.own().length > 0);
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['reed'] });
        await waitUntil(() => p.own().every((r) => r.shadowRoot!.querySelector('.tick--read')));
        p.store.ui.closeMenu();
        const body = p.own()[0]!.shadowRoot!.querySelector('.body')!;
        body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'touch', pointerId: 7, clientX: 30, clientY: 40 }));
        await waitUntil(() => !!p.store.ui.state.menu);
        expect(p.store.ui.state.menu!.head?.label).toBe('1 view');
        body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, pointerType: 'touch', pointerId: 7 }));
        await p.done();
    });

    it("with the room's eyes switched off: the row is no eye, it still heads the menu", async () => {
        // Eyes off in the room's details before it opens, so nothing drawn
        // asks for the room's readers: the menu must (it did not, and opened
        // without the row).
        const p = await open(ROOM, (store) => readEyes(store).set(ACC, ROOM, false));
        await waitUntil(() => p.own().length > 0);
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['reed', 'mira', 'Kalev'] });
        await waitUntil(() => p.own().every((r) => r.shadowRoot!.querySelector('.tick--read')));
        expect(p.rows().some((r) => r.shadowRoot!.querySelector('.read-eye .read-count'))).toBe(false);
        p.rightClick(p.own()[0]!.shadowRoot!.querySelector('.body')!);
        // The readers are asked for as the menu opens, and the row comes into it.
        await waitUntil(() => !!p.store.ui.state.menu?.head);
        expect(p.store.ui.state.menu!.head!.label).toBe('3 views');
        expect(p.store.ui.state.menu!.items.length).toBeGreaterThan(1);
        await p.done();
    });

    it('a 1:1 chat with its eyes off: "1 view" heads our read message\'s menu', async () => {
        const PAVEL = 'pavel@another.im';
        const p = await open(PAVEL, (store) => readEyes(store).set(ACC, PAVEL, false));
        await waitUntil(() => p.own().some((r) => r.message?.remote_status === 'read'));
        const read = p.own().filter((r) => r.message?.remote_status === 'read').at(-1)!;
        p.rightClick(read.shadowRoot!.querySelector('.bubble')!);
        await waitUntil(() => !!p.store.ui.state.menu?.head);
        expect(p.store.ui.state.menu!.head!.label).toBe('1 view');
        await p.done();
    });
});

describe("someone else's room message: the row as its eye counts", () => {
    it('heads the menu with the count under the bubble; a message no one read has none', async () => {
        const p = await open(ROOM);
        const theirs = () => p.rows().filter((r) => r.message && !r.message.is_outgoing && r.message.content?.type === 'text' && !r.message.retracted);
        await waitUntil(() => theirs().length > 2);
        // Read up to a message in the middle: the ones before it carry an eye, those after none.
        const mid = theirs()[Math.floor(theirs().length / 2)]!.message!.timestamp;
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['reed', 'mira', 'Kalev'], timestamp: mid });
        const count = (r: AimMessageRow) => r.shadowRoot!.querySelector('.read-eye .read-count')?.textContent ?? '';
        await waitUntil(() => theirs().some((r) => count(r) !== ''));
        const seen = theirs().find((r) => count(r) !== '')!;
        const n = Number(count(seen));
        const menu = p.rightClick(seen.shadowRoot!.querySelector('.body')!)!;
        expect(menu.head?.label).toBe(n === 1 ? '1 view' : `${n} views`);
        expect(menu.head!.faces).toHaveLength(Math.min(n, 3));
        menu.head!.run({ x: 1, y: 2 }, () => {});
        expect(p.store.ui.state.menu!.title).toBe(n === 1 ? 'Read by 1 person' : `Read by ${n} people`);
        const unseen = theirs().find((r) => r.message!.timestamp > mid && count(r) === '')!;
        expect(unseen).toBeTruthy();
        expect(p.rightClick(unseen.shadowRoot!.querySelector('.body')!)!.head).toBeUndefined();
        await p.done();
    });
});

describe("a room's readers across a connect", () => {
    it('an ask from before a connect, refused after it, does not leave the room with no readers: it is asked again', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'ready');
        await flush();
        const r = readers(store);
        expect(r.list(ACC, ROOM)).toEqual([]);
        expect(transport.calls('message', 'readers')).toHaveLength(1);
        // The account connects while that ask is out; the stale ask is then refused.
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.fail('message', 'readers', 'not yet');
        await flush();
        expect(r.known(ACC, ROOM)).toBe(false);
        // The next draw asks afresh, and its answer stands.
        r.list(ACC, ROOM);
        expect(transport.calls('message', 'readers')).toHaveLength(2);
        transport.answer('message', 'readers', [{ reader: 'occ:reed', nick: 'reed', real_jid: '', timestamp: 5, read_at: 0 }]);
        await flush();
        expect(r.list(ACC, ROOM).map((x) => x.nick)).toEqual(['reed']);
        void begun;
    });
});
