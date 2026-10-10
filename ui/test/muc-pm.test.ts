// @vitest-environment happy-dom
/**
 * XEP-0045 private messages: the chat with one occupant of a room, whose
 * chat JID is `room@muc/nick`. The row's "nick · Room" and its mark, the
 * header's "Private message in {room}" with the way to the room, the
 * occupant's card from a sender's picture in a room (and nothing from one
 * in a 1:1), and the synthetic row before the first message. The occupant
 * list's own "Private message" is muc-room.test.ts's.
 */
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { blocking } from '../src/state/blocking.js';
import { isPm, pmEntry, pmRoomName, withPmRow } from '../src/state/muc-pm.js';
import { menuItems } from '../src/views/menus.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMucOccupant } from '../src/views/muc-occupant.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import '../src/views/muc-occupant.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const PM = `${ROOM}/Kalev`;

const settle = () => new Promise((r) => setTimeout(r, 20));

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

/** The mock, begun, with `jid` open. */
async function started(jid = '') {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    if (jid) await store.openChat(jid);
    return { backend, store };
}

/** The chat page on the mock, as the shell draws it (chat-view.test.ts's `page`). */
async function page(jid: string) {
    const { backend, store } = await started(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = withPmRow(s.chats, s.activeAccount, s.openChat).find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    await mount(view);
    await settle();
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll('aim-message-row')];
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, rows, done };
}

describe('a private message in the chat list', () => {
    it('reads "nick · Room" with the private message mark and no presence dot', async () => {
        const el = (await mount(document.createElement('aim-chat-list'))) as AimChatList;
        el.chats = CHATS;
        el.acc = ACC;
        await el.updateComplete;
        const li = [...el.shadowRoot!.querySelectorAll('li')].find((l) => l.querySelector('.name')?.textContent === 'Kalev · tacky')!;
        expect(li).toBeTruthy();
        expect(li.querySelector('.pm-glyph')!.getAttribute('title')).toBe('Private message');
        expect(li.querySelector('.pm-glyph [data-icon=chatBubble]')).not.toBeNull();
        expect(li.querySelector('.room-glyph:not(.pm-glyph)')).toBeNull();
        expect(li.querySelector('.dot')).toBeNull();
        // The occupant's picture, as the room's timeline asks for it.
        const avatar = li.querySelector('aim-avatar') as HTMLElement & { jid: string; nick: string; room: boolean };
        expect(avatar.jid).toBe(PM);
        expect(avatar.nick).toBe('Kalev');
        expect(avatar.room).toBe(false);
        el.remove();
    });

    it('falls back to the room address local part when the bookmark has no name', () => {
        const row = CHATS.find((c) => c.jid === PM)!;
        expect(pmRoomName(row)).toBe('tacky');
        expect(pmRoomName({ ...row, room_name: '', room: 'pond@conference.another.im?join' })).toBe('pond');
        expect(pmRoomName({ jid: 'pond@muc.example/x' })).toBe('pond');
    });

    it('offers neither Add to contacts nor Block on the row', async () => {
        const { backend, store } = await started();
        blocking(store).ensure(ACC);
        await settle();
        const row = store.state.chats.find((c) => c.jid === PM)!;
        const labels = menuItems('chat-row', { acc: ACC, chat: row }, store).map((i) => i.label);
        expect(labels).toContain('Copy address');
        // A free contact's row has both, for comparison.
        const free = { ...store.state.chats.find((c) => c.jid === PAVEL)!, source: 'free' };
        const theirs = menuItems('chat-row', { acc: ACC, chat: free }, store).map((i) => i.label);
        expect(theirs).toContain('Add to contacts');
        expect(theirs.some((l) => l.startsWith('Block'))).toBe(true);
        expect(labels).not.toContain('Add to contacts');
        expect(labels.some((l) => l.startsWith('Block'))).toBe(false);
        expect(labels).not.toContain('Start call');
        await backend.stop();
    });
});

describe('a private message before its first message', () => {
    it('is drawn from a synthetic row that names the room from its listed row', () => {
        const rows = CHATS.map((c) => ({ ...c, acc: ACC }));
        const jid = `${ROOM}/bot`;
        const out = withPmRow(rows, ACC, jid);
        expect(out[0]).toMatchObject({ jid, pm: true, nick: 'bot', room: ROOM, room_name: 'tacky', groupchat: false });
        expect(isPm(out[0]!)).toBe(true);
        // Not again while tacky has the row, and never for a room or a contact.
        expect(withPmRow(rows, ACC, PM)).toBe(rows);
        expect(withPmRow(rows, ACC, PAVEL)).toBe(rows);
        expect(withPmRow(rows, ACC, `${ROOM}?join`)).toBe(rows);
        expect(pmEntry(ACC, 'x@muc.example/y', []).room).toBe('x@muc.example?join');
    });
});

describe('the header of a private message', () => {
    it('is the nick over "Private message in {room}", the room a link to its chat', async () => {
        const { store, view, done } = await page(PM);
        const root = view.shadowRoot!;
        expect(root.querySelector('.who-button .name')!.textContent).toBe('Kalev');
        expect(root.querySelector('.pm-line')!.textContent).toBe('Private message in tacky');
        // No presence line or devices popover, no calls, no OMEMO line or padlock.
        expect(root.querySelector('.presence-pop')).toBeNull();
        expect(root.querySelector('.tools [title="Call"]')).toBeNull();
        expect(root.querySelector('.plain-notice')).toBeNull();
        const composer = root.querySelector('aim-composer') as HTMLElement & { lock: unknown };
        expect(composer.lock).toBeNull();
        root.querySelector<HTMLElement>('.room-link')!.click();
        await settle();
        expect(store.state.openChat).toBe(ROOM);
        // The link is not a tap on the header: no page opened for it.
        expect(store.ui.state.sheets).toHaveLength(0);
        await done();
    });

    it('opens the occupant card from the name, and keeps 1:1 entries off its menu', async () => {
        const { store, view, done } = await page(PM);
        blocking(store).ensure(ACC);
        await settle();
        view.shadowRoot!.querySelector<HTMLButtonElement>('.who-button')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-occupant', props: { acc: ACC, jid: ROOM, nick: 'Kalev' } });
        const row = store.state.chats.find((c) => c.jid === PM)!;
        const labels = menuItems('chat-header', { acc: ACC, chat: row as ChatEntry }, store).map((i) => i.label);
        expect(labels).toContain('Details…');
        expect(labels.some((l) => l.startsWith('Block'))).toBe(false);
        await done();
    });
});

describe('a sender picture', () => {
    it('opens the occupant card in a room', async () => {
        const { store, rows, done } = await page(ROOM);
        const row = rows().find((r) => r.shadowRoot!.querySelector('.gutter .face'))!;
        expect(row).toBeTruthy();
        const nick = (row.message!.from_jid ?? '').split('/')[1];
        row.shadowRoot!.querySelector<HTMLButtonElement>('.gutter .face')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-occupant', props: { acc: ACC, jid: ROOM, nick } });
        await done();
    });

    it('does nothing in a 1:1', async () => {
        const { store, rows, done } = await page(PAVEL);
        expect(rows().some((r) => r.shadowRoot!.querySelector('.gutter aim-avatar'))).toBe(true);
        expect(rows().some((r) => r.shadowRoot!.querySelector('.gutter .face'))).toBe(false);
        expect(store.ui.state.sheets).toHaveLength(0);
        await done();
    });
});

describe('<aim-muc-occupant>', () => {
    async function card(nick: string, occupantId = '') {
        const { backend, store } = await started(ROOM);
        const el = document.createElement('aim-muc-occupant') as AimMucOccupant;
        el.store = store;
        el.acc = ACC;
        el.jid = ROOM;
        el.nick = nick;
        el.occupantId = occupantId;
        await mount(el);
        await settle();
        await el.updateComplete;
        const done = async () => {
            await backend.stop();
            el.remove();
        };
        return { store, el, root: el.shadowRoot!, done };
    }

    it('shows what the occupant list knows, with the real JID to copy, and a private message', async () => {
        const { store, root, done } = await card('mira');
        expect(root.querySelector('.top .nick')!.textContent).toBe('mira');
        expect(root.querySelector('.role')!.textContent).toBe('Participant');
        expect(root.querySelector('.affiliation')!.textContent).toBe('Member');
        expect(root.querySelector('.presence')!.textContent!.trim()).toBe('Away · “At the pond”');
        expect(root.querySelector('.real-jid')!.textContent).toBe('mira@example.org');
        expect(root.querySelector('.absent')).toBeNull();
        store.ui.open('muc-occupant', { acc: ACC, jid: ROOM, nick: 'mira' });
        root.querySelector<HTMLButtonElement>('.pm')!.click();
        await settle();
        expect(store.state.openChat).toBe(`${ROOM}/mira`);
        expect(store.ui.state.sheets).toHaveLength(0);
        await done();
    });

    it('leaves out a real JID the room withholds, and the private message to oneself', async () => {
        const kalev = await card('Kalev');
        expect(kalev.root.querySelector('.real-jid')).toBeNull();
        expect(kalev.root.querySelector('.pm')).not.toBeNull();
        await kalev.done();
        const me = await card('ann');
        expect(me.root.querySelector('.role')!.textContent).toBe('Moderator');
        expect(me.root.querySelector('.pm')).toBeNull();
        await me.done();
    });

    it('says someone who left is not in the room now, and still offers a private message', async () => {
        const { root, done } = await card('gone', 'occ-1');
        expect(root.querySelector('.top .nick')!.textContent).toBe('gone');
        expect(root.querySelector('.absent')!.textContent).toBe('Not in the room now.');
        expect(root.querySelector('.occupant-id')!.textContent).toBe('occ-1');
        expect(root.querySelector('.pm')).not.toBeNull();
        await done();
    });
});
