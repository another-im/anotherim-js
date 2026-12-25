// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { readers, type ReaderRow } from '../src/state/readers.js';
import { READ_EYES_OFF, readEyes, roomReadCount, roomReadersFor } from '../src/state/read-eyes.js';
import { readerItems, readersOfRow, seenFaces, viewsHead } from '../src/views/room-views.js';
import { readAt } from '../src/views/format.js';
import { setLanguage } from '../src/i18n/index.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import '../src/views/avatar.js';
import '../src/views/overlays.js';
import '../src/views/message-row.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';
import { privacyChoices } from '../src/state/privacy-choices.js';
import { waitUntil } from './timing.js';

/*
 * A room's eyes (the user, 2026-11-18): under every message someone in the
 * room read, an eye and how many; a hover a few faces, a tap the list; a
 * room's details turn them off. The message menu's "N views" turns the
 * menu itself into the list, Back atop.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/reed`,
        nick: 'reed',
        is_outgoing: false,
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

function reader(nick: string, timestamp: number, over: Partial<ReaderRow> = {}): ReaderRow {
    return { reader: `occ:${nick}`, nick, real_jid: '', timestamp, read_at: 0, ...over };
}

afterEach(() => document.body.replaceChildren());

describe("a room row's count", () => {
    const list = [reader('reed', 3000), reader('mira', 2000), reader('kalev', 2000), reader('asx', 500)];

    it('counts the read points at or past it, the author left out', () => {
        // reed wrote it at 1000 and read past it: not counted.
        expect(roomReadCount(list, msg({ timestamp: 1000 }))).toBe(2);
        expect(roomReadersFor(list, msg({ timestamp: 1000 })).map((r) => r.nick)).toEqual(['mira', 'kalev']);
        // Someone else's: reed counts.
        expect(roomReadCount(list, msg({ timestamp: 1000, nick: 'tlasol', from_jid: `${ROOM}/tlasol` }))).toBe(3);
        // Ours: every reader (libtacky's list never holds us).
        expect(roomReadCount(list, msg({ timestamp: 2000, is_outgoing: true, from_jid: ACC, nick: '', remote_status: 'read' }))).toBe(3);
        expect(roomReadCount(list, msg({ timestamp: 400, is_outgoing: true, from_jid: ACC, nick: '', remote_status: 'read' }))).toBe(4);
        // Ours not marked read yet (its one check): no eye, whatever the points say.
        expect(roomReadCount(list, msg({ timestamp: 400, is_outgoing: true, from_jid: ACC, nick: '', remote_status: 'delivered' }))).toBe(0);
    });

    it('none past every read point, none for a reader-less room, a pending row or a notice', () => {
        expect(roomReadCount(list, msg({ timestamp: 3001 }))).toBe(0);
        expect(roomReadCount([], msg())).toBe(0);
        expect(roomReadCount(list, msg({ is_outgoing: true, server_status: 'sending' }))).toBe(0);
        expect(roomReadCount(list, msg({ from_jid: '', content: { type: 'omemo_session' } }))).toBe(0);
        expect(roomReadCount(list, msg({ content: { type: 'call' } }))).toBe(0);
    });

    it('the author by occupant id where the room gives one, even under a new nick', () => {
        const ids = [reader('reed-renamed', 3000, { reader: 'occ:abc' }), reader('mira', 2000)];
        expect(roomReadCount(ids, msg({ occupant_id: 'abc' }))).toBe(1);
        expect(roomReadersFor(ids, msg({ occupant_id: 'abc' })).map((r) => r.nick)).toEqual(['mira']);
    });
});

describe('the room eye on a row', () => {
    async function row(n: number, faces = 0): Promise<{ el: AimMessageRow; fired: Array<{ key: string }> }> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg();
        el.seenCount = n;
        el.seenBy = () => Array.from({ length: faces }, (_, i) => ({ acc: ACC, jid: `${ROOM}/p${i}`, name: `p${i}` }));
        const fired: Array<{ key: string }> = [];
        el.addEventListener('seen-readers', (e) => fired.push((e as CustomEvent<{ key: string }>).detail));
        document.body.appendChild(el);
        await el.updateComplete;
        return { el, fired };
    }

    it('an eye and the count, labelled for a screen reader; none at 0', async () => {
        const { el } = await row(3);
        const eye = el.shadowRoot!.querySelector<HTMLButtonElement>('.meta button.read-eye--seen')!;
        expect(eye).not.toBeNull();
        expect(eye.querySelector('svg[data-icon="eye"]')).not.toBeNull();
        expect(eye.querySelector('.read-count')!.textContent).toBe('3');
        expect(eye.getAttribute('aria-label')).toBe('Read by 3 people');
        const none = await row(0);
        expect(none.el.shadowRoot!.querySelector('.read-eye')).toBeNull();
    });

    it('a mouse over it shows up to five faces and "+N more"; leaving hides them', async () => {
        const { el } = await row(7, 7);
        const eye = el.shadowRoot!.querySelector<HTMLButtonElement>('button.read-eye--seen')!;
        eye.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        await el.updateComplete;
        // Beside an app's column it stays out from under the app's webview.
        document.documentElement.style.setProperty('--app-column', '320px');
        vi.spyOn(el.shadowRoot!.querySelector('.read-eye--seen')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(window.innerWidth - 340, 100, 20, 20));
        el.shadowRoot!.querySelector('.read-eye--seen')!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        await el.updateComplete;
        const beside = el.shadowRoot!.querySelector<HTMLElement>('.seen-pop')!;
        expect(parseFloat(beside.style.left) + parseFloat(beside.style.maxWidth)).toBeLessThanOrEqual(window.innerWidth - 320);
        document.documentElement.style.removeProperty('--app-column');
        const card = el.shadowRoot!.querySelector('.seen-pop')!;
        expect(card).not.toBeNull();
        expect(card.querySelectorAll('li aim-avatar')).toHaveLength(5);
        expect([...card.querySelectorAll('.seen-name')].map((x) => x.textContent)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
        expect(card.querySelector('.seen-more')!.textContent).toBe('+2 more');
        eye.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.seen-pop')).toBeNull();
    });

    it('a touch does not open the hover card; a tap or click asks for the list', async () => {
        const { el, fired } = await row(2, 2);
        const eye = el.shadowRoot!.querySelector<HTMLButtonElement>('button.read-eye--seen')!;
        eye.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.seen-pop')).toBeNull();
        eye.click();
        expect(fired).toHaveLength(1);
        expect(fired[0]!.key).toBeTruthy();
    });
});

describe('the per-room switch', () => {
    it('on by default, off per room, kept in the profile setting', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const eyes = readEyes(store);
        expect(eyes.shown(ACC, ROOM)).toBe(true);
        eyes.set(ACC, `${ROOM}?join`, false);
        expect(eyes.shown(ACC, ROOM)).toBe(false);
        expect(eyes.shown(ACC, 'other@conference.another.im')).toBe(true);
        expect(JSON.parse(store.settings.get(READ_EYES_OFF, '[]'))).toEqual([`${ACC} ${ROOM}`]);
        eyes.set(ACC, ROOM, true);
        expect(eyes.shown(ACC, ROOM)).toBe(true);
        expect(store.settings.get(READ_EYES_OFF, '')).toBe('');
    });
});

describe("a reader's time", () => {
    const now = new Date(2026, 10, 18, 15, 0).getTime();
    const us = (d: Date) => d.getTime() * 1000;

    it('a time today, Yesterday and a time, else a date and a time; none for 0', () => {
        expect(readAt(us(new Date(2026, 10, 18, 14, 5)), now)).toMatch(/14:05|0?2:05/);
        expect(readAt(us(new Date(2026, 10, 17, 14, 5)), now)).toMatch(/^Yesterday (14:05|0?2:05)/);
        const older = readAt(us(new Date(2026, 10, 2, 9, 30)), now);
        expect(older).toMatch(/2/);
        expect(older).toMatch(/0?9:30/);
        expect(older).not.toMatch(/Yesterday/);
        expect(readAt(0, now)).toBe('');
    });

    it('shown at the end of each reader in the list, absent without read_at', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const items = readerItems(store, ACC, ROOM, [reader('reed', 3000, { read_at: us(new Date(2026, 10, 18, 14, 5)) }), reader('mira', 2000)], now);
        expect(items[0]!.trail).toMatch(/14:05|0?2:05/);
        expect(items[1]!.trail).toBeUndefined();
        try {
            await setLanguage('ru');
            expect(readAt(us(new Date(2026, 10, 17, 14, 5)), now)).toMatch(/^Вчера /);
        } finally {
            await setLanguage('en');
        }
    });
});

/** The mock's world in a chat view, `jid` open, with the overlays. */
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
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.appendChild(overlays);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => r.message);
    const eyeOf = (r: AimMessageRow) => r.shadowRoot?.querySelector<HTMLButtonElement>('button.read-eye--seen') ?? null;
    const count = (r: AimMessageRow) => eyeOf(r)?.querySelector('.read-count')?.textContent ?? '';
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, backend, view, overlays, rows, eyeOf, count, done };
}

describe('in the chat view', () => {
    it('an eye on every room row someone read, theirs and ours, the count following the read points', async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.rows().length > 3);
        expect(p.rows().some((r) => p.eyeOf(r))).toBe(false);
        const all = p.rows().map((r) => r.message!);
        const mid = all[Math.floor(all.length / 2)]!;
        // kalev read up to the middle, then lena too.
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['kalev'], timestamp: mid.timestamp });
        await waitUntil(() => p.rows().some((r) => p.eyeOf(r)));
        const upTo = () => p.rows().filter((r) => r.message!.timestamp <= mid.timestamp && r.message!.nick !== 'kalev' && r.message!.content?.type === 'text');
        const past = () => p.rows().filter((r) => r.message!.timestamp > mid.timestamp);
        await waitUntil(() => upTo().every((r) => p.count(r) === '1'));
        expect(past().every((r) => !p.eyeOf(r))).toBe(true);
        // Incoming rows carry it too, not only ours.
        expect(upTo().some((r) => !r.message!.is_outgoing)).toBe(true);
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['lena'], timestamp: mid.timestamp });
        await waitUntil(() => upTo().every((r) => p.count(r) === (r.message!.nick === 'lena' ? '1' : '2')));
        expect(p.eyeOf(upTo()[0]!)!.getAttribute('aria-label')).toMatch(/^Read by [12] (person|people)$/);
        await p.done();
    });

    it("a reader's move redraws only the rows whose count changed", async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.rows().length > 3);
        const all = p.rows().map((r) => r.message!);
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['kalev', 'lena'], timestamp: all[0]!.timestamp });
        await waitUntil(() => !!p.eyeOf(p.rows()[0]!));
        await p.view.updateComplete;
        const drawn = new Set<AimMessageRow>();
        const offs = p.rows().map((r) => {
            const was = r.requestUpdate.bind(r);
            r.requestUpdate = ((...a: Parameters<AimMessageRow['requestUpdate']>) => {
                if (a[0] === 'seenCount') drawn.add(r);
                return was(...a);
            }) as AimMessageRow['requestUpdate'];
            return () => (r.requestUpdate = was);
        });
        // lena reads on to the newest: every row past the first moves by one, the first not.
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['lena'], timestamp: all[all.length - 1]!.timestamp });
        await waitUntil(() => drawn.size > 0);
        await p.view.updateComplete;
        expect(drawn.has(p.rows()[0]!)).toBe(false);
        expect(drawn.size).toBeLessThan(p.rows().length);
        offs.forEach((f) => f());
        await p.done();
    });

    it("off in the room's details: no eye; on again: back", async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.rows().length > 0);
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['kalev'] });
        await waitUntil(() => p.rows().some((r) => p.eyeOf(r)));
        readEyes(p.store).set(ACC, ROOM, false);
        await waitUntil(() => !p.rows().some((r) => p.eyeOf(r)));
        // TK's pair and views stay.
        expect(p.rows().some((r) => r.shadowRoot!.querySelector('.tick--read'))).toBe(true);
        readEyes(p.store).set(ACC, ROOM, true);
        await waitUntil(() => p.rows().some((r) => p.eyeOf(r)));
        await p.done();
    });

    it("a tap on the eye opens the readers' list at it, with when they read", async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.rows().length > 0);
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['kalev', 'lena'] });
        await waitUntil(() => p.rows().some((r) => p.eyeOf(r)));
        const r = p.rows().find((x) => p.count(x) === '2')!;
        p.eyeOf(r)!.click();
        const menu = p.store.ui.state.menu!;
        expect(menu.title).toBe('Read by 2 people');
        expect(menu.items.map((i) => i.label).sort()).toEqual(['kalev', 'lena']);
        expect(menu.items.every((i) => !!i.trail)).toBe(true);
        await p.overlays.updateComplete;
        expect(p.overlays.shadowRoot!.querySelectorAll('.menu button.item .trail')).toHaveLength(2);
        await p.done();
    });

    it("the menu's views line turns the menu into the list in place; Back and Escape return", async () => {
        const p = await open(ROOM);
        await waitUntil(() => p.rows().some((r) => r.message!.is_outgoing));
        p.backend.notify('mock', 'readers', { jid: ROOM, nicks: ['kalev'] });
        const own = () => p.rows().filter((r) => r.message!.is_outgoing);
        await waitUntil(() => own().every((r) => r.shadowRoot!.querySelector('.tick--read')));
        own()[0]!.shadowRoot!.querySelector('.bubble')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 50, clientY: 60 }));
        const first = p.store.ui.state.menu!;
        await p.overlays.updateComplete;
        const root = p.overlays.shadowRoot!;
        const frame = root.querySelector('.menu')!;
        root.querySelector<HTMLButtonElement>('.menu button.views')!.click();
        await p.overlays.updateComplete;
        expect(root.querySelectorAll('.menu')).toHaveLength(1);
        expect(root.querySelector('.menu')).toBe(frame);
        const list = p.store.ui.state.menu!;
        expect(list.items[0]!.back).toBe(true);
        expect(list.items.slice(1).map((i) => i.label)).toEqual(['kalev']);
        // Back: the message's menu again.
        root.querySelector<HTMLButtonElement>('.menu button.item')!.click();
        await p.overlays.updateComplete;
        expect(p.store.ui.state.menu!.head!.label).toBe(first.head!.label);
        expect(p.store.ui.state.menu!.items.map((i) => i.label)).toEqual(first.items.map((i) => i.label));
        // Escape on the list goes back too, not out.
        root.querySelector<HTMLButtonElement>('.menu button.views')!.click();
        await p.overlays.updateComplete;
        root.querySelector('.menu-scrim')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        expect(p.store.ui.state.menu!.head!.label).toBe(first.head!.label);
        expect(p.store.ui.state.menu!.items.map((i) => i.label)).toEqual(first.items.map((i) => i.label));
        await p.done();
    });

    it('a 1:1 chat: "1" on every read row of ours; the hover the peer, the tap the list with when they read', async () => {
        const PEER = 'pavel@another.im';
        const p = await open(PEER);
        const read = () => p.rows().filter((r) => r.message!.is_outgoing && r.message!.remote_status === 'read');
        await waitUntil(() => read().length > 0 && read().every((r) => p.count(r) === "1"));
        expect(p.rows().filter((r) => p.eyeOf(r))).toHaveLength(read().length);
        // libtacky 1.2.22's peer row (the mock's) is in: its read time shows.
        await waitUntil(() => readers(p.store).list(ACC, PEER).length === 1);
        await p.view.updateComplete;
        const r = read()[read().length - 1]!;
        const eye = p.eyeOf(r)!;
        eye.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        await r.updateComplete;
        const card = r.shadowRoot!.querySelector('.seen-pop')!;
        expect(card.querySelectorAll('li')).toHaveLength(1);
        const name = p.store.state.chats.find((c) => c.jid === PEER)!.name || PEER;
        expect(card.querySelector('.seen-name')!.textContent).toBe(name);
        expect(card.querySelector('.seen-more')).toBeNull();
        eye.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
        eye.click();
        const menu = p.store.ui.state.menu!;
        expect(menu.title).toBe('Read by 1 person');
        expect(menu.items).toHaveLength(1);
        expect(menu.items[0]!.label).toBe(name);
        expect(menu.items[0]!.avatar!.jid).toBe(PEER);
        expect(menu.items[0]!.trail).toBeTruthy();
        // Off in the chat's details: no eye.
        readEyes(p.store).set(ACC, PEER, false);
        await waitUntil(() => !p.rows().some((x) => p.eyeOf(x)));
        await p.done();
    });

    it('a 1:1 chat before libtacky 1.2.22: the peer told by the row, with no time', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        await privacyChoices(store).refresh(ACC);
        const chat = { jid: 'pavel@another.im', groupchat: false, name: 'Pavel' };
        const row = msg({ is_outgoing: true, from_jid: ACC, nick: '', remote_status: 'read', timestamp: 5000 });
        // The first ask goes out; an older libtacky refuses it.
        expect(readersOfRow(store, ACC, chat, row).map((r) => [r.name, r.real_jid, r.read_at])).toEqual([['Pavel', 'pavel@another.im', 0]]);
        transport.fail('message', 'readers', 'not a room');
        await flush();
        readersOfRow(store, ACC, chat, row);
        // Refused once, not asked again on every draw.
        expect(transport.calls('message', 'readers')).toHaveLength(1);
        expect(readerItems(store, ACC, chat.jid, readersOfRow(store, ACC, chat, row))[0]!.trail).toBeUndefined();
        expect(readersOfRow(store, ACC, chat, { ...row, remote_status: 'delivered' })).toEqual([]);
        expect(readersOfRow(store, ACC, chat, { ...row, is_outgoing: false })).toEqual([]);
    });

    it("a 1:1 chat's reader is the peer's own face, not `peer/name`: libtacky's row carries the name as its nick (RV1)", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        await privacyChoices(store).refresh(ACC);
        const chat = { jid: 'asxpi@another.im', groupchat: false, name: 'asxpi' };
        const row = msg({ is_outgoing: true, from_jid: ACC, nick: '', remote_status: 'read', timestamp: 5000 });
        // libtacky's PeerReaderRow: nick the roster name (else the localpart), real_jid the bare JID.
        readersOfRow(store, ACC, chat, row);
        transport.answer('message', 'readers', [{ reader: 'jid:asxpi@another.im', nick: 'asxpi', real_jid: 'asxpi@another.im', timestamp: 5000, read_at: 6000 }]);
        await flush();
        const list = readersOfRow(store, ACC, chat, row);
        expect(list.map((r) => [r.nick, r.real_jid, r.read_at])).toEqual([['', 'asxpi@another.im', 6000]]);
        // The views line's faces, the eye's hover card and the list: the bare JID, whose picture the header shows.
        expect(seenFaces(ACC, chat.jid, list)).toEqual([{ acc: ACC, jid: 'asxpi@another.im', name: 'asxpi' }]);
        expect(viewsHead(store, ACC, chat, row)!.faces.map((f) => f.jid)).toEqual(['asxpi@another.im']);
        const item = readerItems(store, ACC, chat.jid, list)[0]!;
        expect(item.avatar).toEqual({ acc: ACC, jid: 'asxpi@another.im', name: 'asxpi' });
        // The tap: the peer's card, not a room member's.
        const opened: unknown[] = [];
        store.ui.open = ((...a: unknown[]) => void opened.push(a)) as typeof store.ui.open;
        item.run!();
        expect(opened).toEqual([['contact-info', { acc: ACC, jid: 'asxpi@another.im' }]]);
        // A told move (`message <Readers>`) is the same.
        transport.event('message', 'Readers', { acc: ACC, jid: chat.jid, reader: 'jid:asxpi@another.im', nick: 'asxpi', real_jid: 'asxpi@another.im', timestamp: 7000, read_at: 8000 });
        await flush();
        expect(seenFaces(ACC, chat.jid, readersOfRow(store, ACC, chat, { ...row, timestamp: 7000 })).map((f) => f.jid)).toEqual(['asxpi@another.im']);
    });
});
