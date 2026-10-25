// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MOCK_KALEV, MOCK_KALEV_REFUSED } from '../src/protocol/mock/omemo.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { keyOwners } from '../src/state/omemo.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A room's private message from a refused key (the user, 2026-10-25, of
 * the bubble left undecided where the 1:1 chat draws it red: "fix it?").
 * libtacky reads a private message from room/nick with the occupant's real
 * JID's sessions, so its `sender_fp` is a key of that contact's trust list,
 * while the chat is room/nick, which has no list; `omemo find_key` names the
 * contact, and the chat view follows that contact's list as a 1:1 chat
 * follows its own. The mock's Kalev writes from the tacky room, his real
 * JID kalev@another.im, with one key the user refused.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const PM = `${ROOM}/Kalev`;

const settle = () => new Promise((r) => setTimeout(r, 20));

function omemoRow(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        from_jid: PM,
        nick: 'Kalev',
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'omemo',
        omemo_profiles: ['v2'],
        content: { type: 'text', body: `m ${ts}` },
        ...over,
    } as Message;
}

/** The mock backend and a store over it, and a way to deliver an `omemo` event. */
async function boot() {
    const transport = new MockTransport({ autoScript: false });
    let inject: (f: InboundFrame) => void = () => undefined;
    const start = transport.start.bind(transport);
    transport.start = (fn) => {
        inject = fn;
        return start(fn);
    };
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const event = (name: string, args: Record<string, JsonValue>) => inject(['event', 'omemo', name, args]);
    return { backend, store, event };
}

/** The mock with `chat` open, the given rows in its feed, every find_key asked counted. */
async function open(chat: string, rows: Message[]) {
    const { backend, store, event } = await boot();
    await store.openChat(chat);
    const asked: string[] = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        if (m === 'omemo' && n === 'find_key') asked.push(String(a?.fingerprint ?? ''));
        return request(m, n, a);
    });
    const view = document.createElement('aim-chat-view') as AimChatView;
    view.store = store;
    view.acc = ACC;
    view.chat = store.state.chats.find((c) => c.jid === chat) ?? null;
    view.messages = rows;
    document.body.appendChild(view);
    const redraw = async () => {
        await settle();
        await view.updateComplete;
        await Promise.all([...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].map((r) => r.updateComplete));
    };
    // The owner's answer, then that contact's list.
    await redraw();
    await redraw();
    const row = (ts: number) => view.shadowRoot!.querySelector<AimMessageRow>(`aim-message-row[data-ts="${ts}"]`)!;
    const look = (ts: number) => {
        const r = row(ts);
        return {
            trust: r.senderTrust,
            red: r.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--danger'),
            shield: r.shadowRoot!.querySelector('.meta svg.shield')?.getAttribute('data-trust') ?? '',
        };
    };
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, row, look, asked, event, redraw, done };
}

describe("a room's private message from a refused key", () => {
    it('is red, from the real contact\'s list that find_key names, and follows that list both ways', async () => {
        expect(MOCK_KALEV).toBe('kalev@another.im');
        const { store, look, asked, redraw, done } = await open(PM, [omemoRow(1, { sender_fp: MOCK_KALEV_REFUSED, untrusted_sender: true })]);
        expect(look(1)).toEqual({ trust: 'untrusted', red: true, shield: 'refused' });
        // Asked once, however often the row is drawn.
        await redraw();
        expect(asked).toEqual([MOCK_KALEV_REFUSED]);
        // Taken back on the Encryption page of kalev@another.im: the row, its flag as it was served, turns.
        store.api.omemoTrust(ACC, MOCK_KALEV, 662001, 'undecided');
        await redraw();
        expect(look(1)).toEqual({ trust: 'undecided', red: false, shield: 'unchecked' });
        store.api.omemoTrust(ACC, MOCK_KALEV, 662001, 'trusted');
        await redraw();
        expect(look(1)).toEqual({ trust: 'verified', red: false, shield: 'verified' });
        expect(asked).toHaveLength(1);
        await done();
    });

    it("offers Trust and Refuse on the shield of an undecided key, acting on the contact's list", async () => {
        const { store, row, look, redraw, done } = await open(PM, [omemoRow(2, { sender_fp: MOCK_KALEV_REFUSED })]);
        store.api.omemoTrust(ACC, MOCK_KALEV, 662001, 'undecided');
        await redraw();
        const b = row(2).shadowRoot!.querySelector<HTMLButtonElement>('.meta button.omemo')!;
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
        await redraw();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Trust this key', 'Refuse this key', 'Encryption information…']);
        const sent = vi.spyOn(store.api, 'omemoTrust');
        items[1]!.run();
        expect(sent).toHaveBeenCalledWith(ACC, MOCK_KALEV, 662001, 'untrusted');
        await redraw();
        expect(look(2)).toEqual({ trust: 'untrusted', red: true, shield: 'refused' });
        await done();
    });

    it('stays undecided, never refused, for a key no one is named for, and asks again once a list changes', async () => {
        const unknown = '05' + '7e'.repeat(31);
        const { look, asked, event, redraw, done } = await open(PM, [omemoRow(3, { sender_fp: unknown, untrusted_sender: true })]);
        expect(look(3)).toEqual({ trust: '', red: false, shield: 'unchecked' });
        await redraw();
        expect(asked).toEqual([unknown]);
        event('TrustList', { acc: ACC, jid: 'someone@example.org', trustList: [] });
        await redraw();
        expect(asked).toEqual([unknown, unknown]);
        await done();
    });
});

describe("a room message whose key the room's list does not hold", () => {
    it("takes its trust from the list find_key names (a member gone, or the room's list not told yet)", async () => {
        const { look, asked, done } = await open(ROOM, [
            omemoRow(4, { from_jid: `${ROOM}/Kalev`, sender_fp: MOCK_KALEV_REFUSED, untrusted_sender: true }),
            // A key the room's own list holds is read from it.
            omemoRow(5, { from_jid: `${ROOM}/Pavel`, nick: 'Pavel', sender_fp: '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f' }),
        ]);
        expect(look(4)).toEqual({ trust: 'untrusted', red: true, shield: 'refused' });
        expect(look(5)).toEqual({ trust: 'verified', red: false, shield: 'verified' });
        expect(asked).toContain(MOCK_KALEV_REFUSED);
        await done();
    });
});

describe('keyOwners', () => {
    it('names no one for a key two JIDs hold or when find_key fails, and asks about no one again once a list changes', async () => {
        const { backend, store, event } = await boot();
        const fp = 'aa'.repeat(32);
        const row = (jid: string) => ({ jid, device: 1, trust: 'untrusted', fingerprint: fp, active: true });
        const ask = vi
            .spyOn(store.api, 'omemoFindKey')
            .mockResolvedValueOnce([row('a@example.org'), row('b@example.org')] as never)
            .mockRejectedValueOnce(new Error('omemo.find_key: unknown method'))
            .mockResolvedValueOnce([row('a@example.org'), row('a@example.org')] as never);
        const owners = keyOwners(store, ACC);
        const told = vi.fn();
        owners.subscribe(told);
        expect(owners.owner(fp)).toBe('');
        await settle();
        // Two JIDs: no one, and not asked again while no list changes.
        expect(owners.owner(fp.toUpperCase())).toBe('');
        expect(ask).toHaveBeenCalledTimes(1);
        event('TrustList', { acc: ACC, jid: 'a@example.org', trustList: [] });
        expect(owners.owner(fp)).toBe('');
        await settle();
        expect(ask).toHaveBeenCalledTimes(2);
        // Each forgetting told, so a view asks again; an answer of no one is not.
        expect(told).toHaveBeenCalledTimes(1);
        // Another account's list is not this one's.
        event('TrustList', { acc: 'other@example.org', jid: 'a@example.org', trustList: [] });
        expect(owners.owner(fp)).toBe('');
        expect(ask).toHaveBeenCalledTimes(2);
        event('NewDevice', { acc: ACC, jid: 'a@example.org', device: 1 });
        expect(owners.owner(fp)).toBe('');
        await settle();
        // One JID, its two rows: named, told, and kept through a list change.
        expect(owners.owner(fp)).toBe('a@example.org');
        expect(told).toHaveBeenCalledTimes(3);
        event('TrustList', { acc: ACC, jid: 'a@example.org', trustList: [] });
        expect(owners.owner(fp)).toBe('a@example.org');
        expect(ask).toHaveBeenCalledTimes(3);
        expect(owners.owner('')).toBe('');
        await backend.stop();
    });
});
