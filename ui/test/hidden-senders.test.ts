// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry, Message, Occupant } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { fromHidden, hiddenIn, hiddenSenders, hideKeys, senderOf } from '../src/state/hidden-senders.js';
import { unreadMentions } from '../src/state/mention-jump.js';
import { syncStore } from '../src/state/sync.js';
import { voiceRequests } from '../src/state/voice-requests.js';
import { menuItems } from '../src/views/menus.js';
import { veiled } from '../src/views/hide-sender.js';
import '../src/views/chat-actions.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { WAIT } from './timing.js';

/*
 * "Hide messages from …" in a room (the owner, 2026-12-10): a local ignore,
 * on any room message of another for anyone but a visitor; the person's
 * messages, old and new, fold as a retracted one does, the fold's menu has
 * Show and Stop hiding; nothing of theirs rings or counts as a mention.
 */

const ROOM = 'tacky@conference.another.im';

function msg(over: Partial<Message> = {}): Message {
    return {
        id: 'm1',
        timestamp: 1000,
        from_jid: `${ROOM}/kalev`,
        nick: 'kalev',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'buy my coins' },
        ...over,
    };
}

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const acc = store.state.activeAccount;
    await syncStore(store).load(acc);
    const chat = { acc, jid: `${ROOM}?join`, groupchat: true } as ChatEntry;
    return { store, acc, chat };
}

const labels = (items: { label: string }[]) => items.map((i) => i.label);

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('who a room message is from', () => {
    it('is named by occupant id, real JID and nick, our own and a nameless row by nobody', () => {
        const here = [{ nick: 'kalev', jid: 'Kalev@Example.org/phone', occupant_id: 'occ-k' }] as Occupant[];
        expect(senderOf(msg({ occupant_id: 'occ-k' }), here)).toEqual({ occupantId: 'occ-k', jid: 'kalev@example.org', nick: 'kalev' });
        // By the occupant id where the row has one: whoever holds its nick now may be someone else.
        expect(senderOf(msg({ occupant_id: 'occ-x' }), here)).toEqual({ occupantId: 'occ-x', nick: 'kalev' });
        expect(senderOf(msg(), here)).toEqual({ jid: 'kalev@example.org', nick: 'kalev' });
        expect(senderOf(msg())).toEqual({ nick: 'kalev' });
        expect(senderOf(msg({ is_outgoing: true }))).toBeNull();
        expect(senderOf(msg({ from_jid: ROOM, nick: '' }))).toBeNull();
    });

    it('matches a key of the room alone, by nick only for a row with no occupant id', () => {
        const keys = new Set(hideKeys(ROOM, { occupantId: 'occ-k' }));
        expect([...keys]).toEqual([`hide/${ROOM}/occ:occ-k`]);
        expect(hiddenIn(keys, ROOM, { occupantId: 'occ-k', nick: 'someone' })).toBe(true);
        expect(hiddenIn(keys, 'other@conference.another.im', { occupantId: 'occ-k' })).toBe(false);
        const byNick = new Set(hideKeys(ROOM, { nick: 'kalev' }));
        expect(hiddenIn(byNick, ROOM, { nick: 'kalev' })).toBe(true);
        // The nick taken by another in a room that vouches for ids: not them.
        expect(hiddenIn(byNick, ROOM, { occupantId: 'occ-new', nick: 'kalev' })).toBe(false);
        const byJid = new Set(hideKeys(`${ROOM}?join`, { jid: 'kalev@example.org/x' }));
        expect(hiddenIn(byJid, ROOM, { jid: 'KALEV@example.org', nick: 'k2' })).toBe(true);
    });
});

describe('the hidden list', () => {
    it('hides by occupant id in the sync store, folds every row of theirs, Show unfolds one, Stop hiding all', async () => {
        const { store, acc } = await opened();
        const hidden = hiddenSenders(store);
        const told = vi.fn();
        hidden.subscribe(told);
        const one = msg({ id: 'a', occupant_id: 'occ-k' });
        const two = msg({ id: 'b', occupant_id: 'occ-k', from_jid: `${ROOM}/kalev2`, nick: 'kalev2' });
        const other = msg({ id: 'c', occupant_id: 'occ-r', from_jid: `${ROOM}/reed`, nick: 'reed' });
        await hidden.hide(acc, ROOM, senderOf(one)!);
        expect(syncStore(store).json(acc, `hide/${ROOM}/occ:occ-k`)).toMatchObject({ nick: 'kalev' });
        await vi.waitFor(() => expect(told).toHaveBeenCalled(), WAIT);
        expect(hidden.veils(acc, ROOM, one)).toBe(true);
        // A nick change does not unhide them.
        expect(hidden.veils(acc, ROOM, two)).toBe(true);
        expect(hidden.veils(acc, ROOM, other)).toBe(false);
        expect(hidden.veils(acc, 'other@conference.another.im', one)).toBe(false);
        // A retracted row stays the tombstone it is.
        expect(hidden.veils(acc, ROOM, { ...one, retracted: true })).toBe(false);
        hidden.show(acc, ROOM, one);
        expect(hidden.veils(acc, ROOM, one)).toBe(false);
        expect(hidden.veils(acc, ROOM, two)).toBe(true);
        await hidden.unhide(acc, ROOM, senderOf(two)!);
        expect(syncStore(store).entries(acc, 'hide/')).toEqual([]);
        expect(hidden.veils(acc, ROOM, two)).toBe(false);
    });

    it('keeps them hidden when the server gives the room new occupant ids, by the JID the room shows; unhide takes both keys', async () => {
        const { store, acc } = await opened();
        const hidden = hiddenSenders(store);
        const old = [{ nick: 'kalev', jid: 'kalev@example.org/phone', occupant_id: 'occ-k' }] as Occupant[];
        const now = [{ nick: 'kalev', jid: 'kalev@example.org/phone', occupant_id: 'occ-new' }, { nick: 'reed', jid: 'reed@example.org/x', occupant_id: 'occ-r' }] as Occupant[];
        const renewed = msg({ id: 'n', occupant_id: 'occ-new' });
        await hidden.hide(acc, ROOM, senderOf(msg({ occupant_id: 'occ-k' }), old)!);
        expect(hidden.veils(acc, ROOM, renewed, now)).toBe(true);
        expect(hidden.veils(acc, ROOM, msg({ id: 'r', occupant_id: 'occ-r', nick: 'reed' }), now)).toBe(false);
        // Stopped on a row of either id, and on one whose JID is not shown (they left).
        await hidden.unhide(acc, ROOM, senderOf(renewed, now)!);
        expect(syncStore(store).entries(acc, 'hide/')).toEqual([]);
        await hidden.hide(acc, ROOM, senderOf(msg({ occupant_id: 'occ-k' }), old)!);
        await hidden.unhide(acc, ROOM, senderOf(msg({ occupant_id: 'occ-k' }))!);
        expect(syncStore(store).entries(acc, 'hide/')).toEqual([]);
    });

    it('adds the JID to one hidden by the id alone while they are in the room; a room that shows no JID guesses nothing', async () => {
        const { store, acc } = await opened();
        const hidden = hiddenSenders(store);
        await hidden.hide(acc, ROOM, senderOf(msg({ occupant_id: 'occ-k' }))!);
        const before = syncStore(store).entries(acc, 'hide/').map(([k]) => k);
        expect(before).toEqual([`hide/${ROOM}/occ:occ-k`]);
        hidden.learn(acc, ROOM, [{ nick: 'kalev', occupant_id: 'occ-k' }, { nick: 'reed', jid: 'reed@example.org', occupant_id: 'occ-r' }] as Occupant[]);
        expect(syncStore(store).entries(acc, 'hide/').map(([k]) => k)).toEqual(before);
        // The same nick under a new id, no JID: someone else, as far as anyone knows.
        expect(hidden.veils(acc, ROOM, msg({ id: 'n', occupant_id: 'occ-new' }), [{ nick: 'kalev', occupant_id: 'occ-new' }] as Occupant[])).toBe(false);
        hidden.learn(acc, `${ROOM}?join`, [{ nick: 'kalev', jid: 'Kalev@example.org/phone', occupant_id: 'occ-k' }] as Occupant[]);
        expect(syncStore(store).json(acc, `hide/${ROOM}/jid:kalev@example.org`)).toMatchObject({ nick: 'kalev', occ: 'occ-k' });
    });

    it('hides by nick where the room gives no occupant id and no JID', async () => {
        const { store, acc } = await opened();
        const hidden = hiddenSenders(store);
        await hidden.hide(acc, ROOM, senderOf(msg())!);
        expect(syncStore(store).get(acc, `hide/${ROOM}/nick:kalev`)).toBeDefined();
        expect(hidden.veils(acc, ROOM, msg({ id: 'z' }))).toBe(true);
    });
});

describe('the menus', () => {
    it("offers Hide messages from <nick> on another's room message, not on ours, a PM's or a visitor's", async () => {
        const { store, acc, chat } = await opened();
        const m = msg({ occupant_id: 'occ-k' });
        expect(labels(menuItems('message', { acc, chat, message: m }, store))).toContain('Hide messages from kalev');
        expect(labels(menuItems('message', { acc, chat, message: { ...m, is_outgoing: true } }, store))).not.toContain('Hide messages from kalev');
        const pm = { acc, jid: `${ROOM}/kalev`, groupchat: false, pm: true } as ChatEntry;
        expect(labels(menuItems('message', { acc, chat: pm, message: m }, store)).some((l) => l.startsWith('Hide messages'))).toBe(false);
        vi.spyOn(voiceRequests(store), 'isVisitor').mockReturnValue(true);
        expect(labels(menuItems('message', { acc, chat, message: m }, store)).some((l) => l.startsWith('Hide messages'))).toBe(false);
    });

    it('picked, folds the row; the fold has Show and Stop hiding; one shown has Stop hiding', async () => {
        const { store, acc, chat } = await opened();
        const m = msg({ occupant_id: 'occ-k' });
        menuItems('message', { acc, chat, message: m }, store)
            .find((i) => i.label === 'Hide messages from kalev')!
            .run!();
        await vi.waitFor(() => expect(veiled(store, acc, chat, m)).toBe(true), WAIT);
        const fold = menuItems('hidden-message', { acc, chat, message: m }, store);
        expect(labels(fold)).toEqual(['Show', 'Stop hiding']);
        fold[0]!.run!();
        expect(veiled(store, acc, chat, m)).toBe(false);
        const shown = menuItems('message', { acc, chat, message: m }, store);
        expect(labels(shown)).toContain('Stop hiding');
        expect(labels(shown)).not.toContain('Hide messages from kalev');
        // Hide folds the one shown again; the sender stays hidden.
        expect(labels(shown)).toContain('Hide');
        shown.find((i) => i.label === 'Hide')!.run!();
        expect(veiled(store, acc, chat, m)).toBe(true);
        expect(labels(menuItems('hidden-message', { acc, chat, message: m }, store))).toEqual(['Show', 'Stop hiding']);
        menuItems('hidden-message', { acc, chat, message: m }, store)[0]!.run!();
        expect(veiled(store, acc, chat, m)).toBe(false);
        shown.find((i) => i.label === 'Stop hiding')!.run!();
        await vi.waitFor(() => expect(hiddenSenders(store).hides(acc, ROOM, { occupantId: 'occ-k' })).toBe(false), WAIT);
        expect(labels(menuItems('message', { acc, chat, message: m }, store))).toContain('Hide messages from kalev');
    });
});

describe('leaving the chat', () => {
    it('folds again what Show unfolded, when another chat opens or the room closes', async () => {
        const { store, acc, chat } = await opened();
        const hidden = hiddenSenders(store);
        const m = msg({ occupant_id: 'occ-k' });
        await hidden.hide(acc, ROOM, senderOf(m)!);
        await store.openChat(chat.jid, acc);
        hidden.show(acc, ROOM, m);
        expect(veiled(store, acc, chat, m)).toBe(false);
        // A redraw of the same chat keeps it shown.
        await store.openChat(chat.jid, acc);
        expect(veiled(store, acc, chat, m)).toBe(false);
        const told = vi.fn();
        hidden.subscribe(told);
        await store.openChat('reed@another.im', acc);
        expect(veiled(store, acc, chat, m)).toBe(true);
        expect(told).toHaveBeenCalled();
        await store.openChat(chat.jid, acc);
        hidden.show(acc, ROOM, m);
        store.closeChat();
        expect(veiled(store, acc, chat, m)).toBe(true);
    });
});

describe('the folded row', () => {
    it('reads "Hidden message" under the nick, none of the words, and opens its menu', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ mentions_me: true, reply_to_ts: 5, reply_body: 'q', reply_author_jid: `${ROOM}/reed` });
        el.showNick = true;
        el.author = 'kalev';
        el.veiled = true;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('[data-testid="hidden-body"]')!.textContent).toBe('Hidden message');
        expect(root.textContent).not.toContain('buy my coins');
        expect(root.querySelector('.nick')!.textContent).toContain('kalev');
        // No mention tint, no quote.
        expect(root.querySelector('.bubble--mention')).toBeNull();
        expect(root.querySelector('.quote')).toBeNull();
        const got: unknown[] = [];
        el.addEventListener('message-menu', (e) => got.push((e as CustomEvent).detail));
        root.querySelector('[data-testid="message-bubble"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 3, clientY: 4 }));
        expect(got).toHaveLength(1);
        el.veiled = false;
        await el.updateComplete;
        expect(root.querySelector('[data-testid="hidden-body"]')).toBeNull();
        expect(root.textContent).toContain('buy my coins');
    });
});

describe('quiet and no mention', () => {
    it("a hidden sender's message rings nothing; a PM from them and another's do", async () => {
        const { store, acc } = await opened();
        await hiddenSenders(store).hide(acc, ROOM, { occupantId: 'occ-k', nick: 'kalev' });
        expect(fromHidden(store, acc, ROOM, msg({ occupant_id: 'occ-k' }))).toBe(true);
        expect(fromHidden(store, acc, `${ROOM}?join`, msg({ occupant_id: 'occ-k' }))).toBe(true);
        expect(fromHidden(store, acc, `${ROOM}/kalev`, msg({ occupant_id: 'occ-k' }))).toBe(false);
        expect(fromHidden(store, acc, ROOM, msg({ occupant_id: 'occ-r', nick: 'reed', from_jid: `${ROOM}/reed` }))).toBe(false);
    });

    it('leaves their mentions out of the unread mentions', async () => {
        const { store, acc } = await opened();
        await hiddenSenders(store).hide(acc, ROOM, { occupantId: 'occ-k', nick: 'kalev' });
        const theirs = msg({ id: 'k', timestamp: 10, occupant_id: 'occ-k', mentions_me: true });
        const reeds = msg({ id: 'r', timestamp: 20, occupant_id: 'occ-r', from_jid: `${ROOM}/reed`, nick: 'reed', mentions_me: true });
        vi.spyOn(store.api, 'messageGoto').mockResolvedValue({ messages: [theirs, reeds] } as never);
        const got = await unreadMentions(store, acc, { jid: `${ROOM}?join`, unread: 2, unread_mentions: 2 });
        expect(got.map((m) => m.id)).toEqual(['r']);
    });
});
