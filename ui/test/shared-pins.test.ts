// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import { CHATS, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { syncStore } from '../src/state/sync.js';
import { pins } from '../src/state/pins.js';
import { sharedPins } from '../src/state/shared-pins.js';
import { pinLineTarget, useSharedPinNotices, withPinLines } from '../src/state/pin-lines.js';
import { Store } from '../src/state/store.js';
import type { MenuItem } from '../src/state/ui.js';
import { menuItems } from '../src/views/menus.js';
import { pinEntries } from '../src/views/pin-entries.js';
import '../src/views/pinned-bar.js';
import type { AimPinnedBar } from '../src/views/pinned-bar.js';
import '../src/views/sheets/pinned-list.js';
import type { AimPinnedList } from '../src/views/sheets/pinned-list.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';
import { ownPinsRig } from './own-pins-rig.js';

/*
 * "Pin for everyone" (0.9, libtacky 1.2.3's https://ns.another.im/pin/0): the message
 * menu's entry where we may pin for everyone (a mutual contact, a room we
 * moderate), the own pin's "Pin for me" beside it, one strip over the chat
 * for both kinds with a counter that cycles, the list of every pin, and the
 * filled pin on a shared-pinned row.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const REED = 'reed@example.net';
const ROOM = 'tacky@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

/** A store on the mock: Pavel mutual, Reed not, ann the owner of `tacky`. */
async function mockStore() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, Record<string, unknown>]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((module: string, method: string, args: Record<string, unknown>) => {
        sent.push([`${module}.${method}`, args]);
        return request(module, method, args as never);
    }) as typeof backend.request);
    const chat = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
    const rows = async (jid: string) => (await store.api.messageGoto(ACC, jid, 1, { limit: 50, source: 'local' })).messages.filter((m) => m.content?.type === 'text');
    return { store, backend, sent, chat, rows };
}

/** A store on the fake transport, for events told by hand. */
async function fakeStore(chats: ChatEntry[] = CHATS) {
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
    transport.answer('roster', 'get', [
        { jid: PAVEL, name: 'Pavel', subscription: 'both', approved: true, groups: [] },
        { jid: REED, name: 'Reed', subscription: 'from', approved: false, groups: [] },
    ] as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    // Both lists made now, as the chat view makes them, so a told list is kept.
    pins(store);
    sharedPins(store);
    return { store, transport };
}

const row = (ts: number, body: string, over: Partial<Message> = {}) =>
    ({ id: `m${ts}`, timestamp: ts, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body }, ...over }) as unknown as Message;

/** A component's own style sheets as text, for a rule a test needs to be there. */
function cssOf(el: HTMLElement): string {
    const styles = (el.constructor as unknown as { styles?: unknown }).styles;
    return (Array.isArray(styles) ? styles : [styles]).map((x) => String((x as { cssText?: string } | undefined)?.cssText ?? '')).join('\n');
}

describe('who may pin for everyone', () => {
    it('a contact with a mutual subscription, a room we moderate; never a one-way contact, a PM, a secret chat or the self chat', async () => {
        const { store, chat } = await mockStore();
        const sp = sharedPins(store);
        expect(sp.canPin(ACC, chat(PAVEL))).toBe(true);
        expect(sp.canPin(ACC, { jid: REED, groupchat: false } as ChatEntry)).toBe(false);
        // A room: asked of tacky (my_role, my_affiliation), then known.
        expect(sp.canPin(ACC, chat(ROOM))).toBe(false);
        await vi.waitFor(() => expect(sp.canPin(ACC, chat(ROOM))).toBe(true));
        expect(sp.canPin(ACC, { jid: `${ROOM}/mira`, groupchat: false, pm: true } as ChatEntry)).toBe(false);
        expect(sp.canPin(ACC, { jid: `${PAVEL}/phone`, groupchat: false, kind: 'secret' } as ChatEntry)).toBe(false);
        expect(sp.canPin(ACC, { jid: `${PAVEL}/mtproto-1`, groupchat: false, kind: 'mtproto' } as ChatEntry)).toBe(false);
        expect(sp.canPin(ACC, { jid: ACC, groupchat: false } as ChatEntry)).toBe(false);
        expect(sp.canPin(ACC, null)).toBe(false);
    });

    it('not a room where we are neither moderator, admin nor owner, and follows a change of role', async () => {
        const { store, transport } = await fakeStore();
        const sp = sharedPins(store);
        const room = { jid: ROOM, groupchat: true } as ChatEntry;
        expect(sp.canPin(ACC, room)).toBe(false);
        transport.answer('muc', 'my_role', 'participant');
        transport.answer('muc', 'my_affiliation', 'member');
        await flush();
        expect(sp.canPin(ACC, room)).toBe(false);
        // Made an admin: the room's people changed, asked again.
        transport.event('muc', 'AffiliationChanged', { acc: ACC, jid: ROOM });
        transport.answer('muc', 'my_role', 'participant');
        transport.answer('muc', 'my_affiliation', 'admin');
        await flush();
        expect(sp.canPin(ACC, room)).toBe(true);
    });

    it('not a chat through a gateway, whose network would get the fallback words', async () => {
        const { store } = await mockStore();
        await vi.waitFor(() => expect(store.state.chats.some((c) => c.jid === TELEGRAM_PEER)).toBe(true));
        const { gatewayChats } = await import('../src/state/gateway-chat.js');
        await gatewayChats(store).gatewayOf(ACC, TELEGRAM_PEER);
        expect(sharedPins(store).canPin(ACC, { jid: TELEGRAM_PEER, groupchat: false } as ChatEntry)).toBe(false);
    });
});

describe('the shared pins kept here', () => {
    it('are a room\'s under its chat row though tacky tells them under room?join, oldest first as told', async () => {
        const { store, transport } = await fakeStore();
        const sp = sharedPins(store);
        let told = 0;
        sp.subscribe(() => told++);
        transport.event('chats', 'SharedPins', {
            acc: ACC,
            jid: `${ROOM}?join`,
            pins: [
                { id: 's1', by: 'pavel', own: false, at: 10, timestamp: 100, message_id: 'm100' },
                { id: 's2', by: 'ann', own: true, at: 20, timestamp: 200, message_id: 'm200' },
            ],
        });
        expect(told).toBe(1);
        expect(sp.list(ACC, ROOM).map((p) => [p.id, p.by, p.own])).toEqual([
            ['s1', 'pavel', false],
            ['s2', 'ann', true],
        ]);
        expect(sp.isPinned(ACC, ROOM, 'm200')).toBe(true);
        // A 1:1 chat keeps its own JID.
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [{ id: 'x', by: PAVEL, own: false, at: 1, timestamp: 5, message_id: 'm5' }] });
        expect(sp.list(ACC, PAVEL).map((p) => p.id)).toEqual(['x']);
    });

    it('are read from tacky under room?join on first use, and pinned and unpinned there', async () => {
        const { store, sent, chat, rows } = await mockStore();
        const sp = sharedPins(store);
        await vi.waitFor(() => expect(sp.canPin(ACC, chat(ROOM))).toBe(true));
        expect(sp.list(ACC, ROOM)).toEqual([]);
        await flush();
        expect(sent.filter(([m]) => m === 'chats.shared_pins').map(([, a]) => a.jid)).toEqual([`${ROOM}?join`]);
        const [a, b] = await rows(ROOM);
        await sp.pin(ACC, ROOM, keyOf(a!));
        await sp.pin(ACC, ROOM, keyOf(b!));
        expect(sent.filter(([m]) => m === 'chats.pin_shared').map(([, x]) => [x.jid, x.id])).toEqual([
            [`${ROOM}?join`, a!.id],
            [`${ROOM}?join`, b!.id],
        ]);
        expect(sp.list(ACC, ROOM).map((p) => p.message_id)).toEqual([a!.id, b!.id]);
        expect(sp.list(ACC, ROOM).every((p) => p.own && p.by === 'ann')).toBe(true);
        await sp.unpin(ACC, ROOM, keyOf(a!));
        expect(sp.list(ACC, ROOM).map((p) => p.message_id)).toEqual([b!.id]);
        // The own pins are another list: untouched.
        expect(pins(store).list(ACC, ROOM)).toEqual([]);
    });

    it('are refused by tacky where we may not pin, and the list stays', async () => {
        const { store } = await mockStore();
        const sp = sharedPins(store);
        await expect(sp.pin(ACC, REED, 'm1')).rejects.toThrow();
        expect(sp.list(ACC, REED)).toEqual([]);
    });
});

describe('the message menu', () => {
    /**
     * The pin entries as the reader meets them (#148): where there is a
     * choice, one "Pin…" whose pick draws the choice in the menu's place,
     * Back first; the labels of both, else the plain entry's.
     */
    const pinMenu = (store: Store, chat: ChatEntry, m: Message): MenuItem[] => {
        const entry = menuItems('message', { acc: ACC, chat, message: m }, store).find((i) => i.icon === 'pushPin')!;
        if (!entry.more) return [entry];
        store.ui.menu({ x: 10, y: 20, items: [entry] });
        entry.run();
        const choice = store.ui.state.menu!;
        expect(choice).toMatchObject({ x: 10, y: 20 });
        expect(choice.items[0]).toMatchObject({ label: 'Back', back: true });
        store.ui.closeMenu();
        return [entry, ...choice.items.slice(1)];
    };
    const labels = (store: Store, chat: ChatEntry, m: Message) => pinMenu(store, chat, m).map((i) => i.label);
    const pick = (store: Store, chat: ChatEntry, m: Message, label: string) => pinMenu(store, chat, m).find((i) => i.label === label)!;

    it('offers one "Pin…" that opens "Pin for me" and "Pin for both" in a 1:1 chat where we may, and "Pin" alone elsewhere', async () => {
        const { store, chat, rows } = await mockStore();
        const [m] = await rows(PAVEL);
        const l = labels(store, chat(PAVEL), m!);
        expect(l).toEqual(['Pin…', 'Pin for me', 'Pin for both']);
        expect(l).not.toContain('Pin');
        expect(l).not.toContain('Pin for everyone');
        const reed = labels(store, { jid: REED, groupchat: false } as ChatEntry, m!);
        expect(reed).toEqual(['Pin']);
        expect(reed).not.toContain('Pin for both');
        expect(reed).not.toContain('Pin for me');
    });

    it('reads one "Unpin" on a pinned message, which takes the pin away the way it was made (issue #175)', async () => {
        const { store, chat, rows, sent } = await mockStore();
        const [m, n] = await rows(PAVEL);
        const k = keyOf(m!);
        // Pinned for both: "Unpin" alone, no submenu; it unpins for both.
        pick(store, chat(PAVEL), m!, 'Pin for both').run();
        await vi.waitFor(() => expect(sharedPins(store).isPinned(ACC, PAVEL, k)).toBe(true));
        expect(sent.some(([x, a]) => x === 'chats.pin_shared' && a.jid === PAVEL)).toBe(true);
        let entry = pinMenu(store, chat(PAVEL), m!);
        expect(entry.map((i) => i.label)).toEqual(['Unpin']);
        expect(entry[0]!.more).toBeFalsy();
        // Pinned for both: asked first; Cancel keeps it.
        entry[0]!.run();
        await vi.waitFor(() => expect(store.ui.state.dialog).toMatchObject({ type: 'confirm', title: 'Unpin for both?', confirm: 'Unpin' }));
        const dialog = () => store.ui.state.dialog as Extract<NonNullable<typeof store.ui.state.dialog>, { type: 'confirm' }>;
        dialog().resolve(false);
        await flush();
        expect(sharedPins(store).isPinned(ACC, PAVEL, k)).toBe(true);
        expect(sent.some(([x]) => x === 'chats.unpin_shared')).toBe(false);
        entry[0]!.run();
        await vi.waitFor(() => expect(store.ui.state.dialog).not.toBeNull());
        dialog().resolve(true);
        await vi.waitFor(() => expect(sharedPins(store).isPinned(ACC, PAVEL, k)).toBe(false));
        expect(sent.some(([x]) => x === 'chats.unpin_shared')).toBe(true);
        expect(labels(store, chat(PAVEL), m!)).toEqual(['Pin…', 'Pin for me', 'Pin for both']);
        // Pinned for me: "Unpin" unpins for me, the shared verbs untouched.
        pick(store, chat(PAVEL), m!, 'Pin for me').run();
        await vi.waitFor(() => expect(pins(store).isPinned(ACC, PAVEL, k)).toBe(true));
        const shared = sent.filter(([x]) => x.startsWith('chats.') && x.endsWith('_shared')).length;
        entry = pinMenu(store, chat(PAVEL), m!);
        expect(entry.map((i) => i.label)).toEqual(['Unpin']);
        // Only ours: no question.
        entry[0]!.run();
        expect(store.ui.state.dialog).toBeNull();
        await vi.waitFor(() => expect(pins(store).isPinned(ACC, PAVEL, k)).toBe(false));
        expect(sent.filter(([x]) => x.startsWith('chats.') && x.endsWith('_shared')).length).toBe(shared);
        // Pinned both ways: the one "Unpin" takes both.
        const kn = keyOf(n!);
        await pins(store).pin(ACC, PAVEL, n!);
        await sharedPins(store).pin(ACC, PAVEL, kn);
        entry = pinMenu(store, chat(PAVEL), n!);
        expect(entry.map((i) => i.label)).toEqual(['Unpin']);
        entry[0]!.run();
        await vi.waitFor(() => expect(store.ui.state.dialog).not.toBeNull());
        dialog().resolve(true);
        await vi.waitFor(() => expect(pins(store).isPinned(ACC, PAVEL, kn) || sharedPins(store).isPinned(ACC, PAVEL, kn)).toBe(false));
    });

    it('where we may not unpin the shared pin, "Unpin" takes only our own, and with none of ours stays "Pin"', async () => {
        const { store, transport } = await fakeStore();
        const reed = { jid: REED, groupchat: false } as ChatEntry;
        const m = row(100, 'hello', { from_jid: REED });
        // Reed (one-way) pinned it for both: not ours to take away.
        transport.event('chats', 'SharedPins', { acc: ACC, jid: REED, pins: [{ id: 's1', by: REED, own: false, at: 10, timestamp: 100, message_id: 'm100' }] });
        expect(labels(store, reed, m)).toEqual(['Pin']);
        // Pinned for me too: "Unpin" unpins for me only (the store read, libtacky's move done: written).
        ownPinsRig(transport).remote(ACC, REED, [{ id: 'o1', at: 20, timestamp: 100, message_id: 'm100' }]);
        await syncStore(store).load(ACC, true);
        await flush();
        const entry = pinMenu(store, reed, m);
        expect(entry.map((i) => i.label)).toEqual(['Unpin']);
        entry[0]!.run();
        await flush();
        expect(transport.calls('sync', 'set').map(([a]) => [a.key, a.value])).toEqual([[`msgpin/${REED}/o1`, '{"off":true}']]);
        expect(transport.calls('chats', 'unpin_shared')).toEqual([]);
    });

    it('in a room we moderate offers "Pin for everyone" beside "Pin for me"', async () => {
        const { store, chat, rows } = await mockStore();
        const [m] = await rows(ROOM);
        sharedPins(store).canPin(ACC, chat(ROOM));
        await vi.waitFor(() => expect(sharedPins(store).canPin(ACC, chat(ROOM))).toBe(true));
        const l = labels(store, chat(ROOM), m!);
        expect(l).toEqual(['Pin…', 'Pin for me', 'Pin for everyone']);
        expect(l).not.toContain('Pin for both');
        // Pinned for everyone, its "Unpin" asks "Unpin for everyone?" first.
        pick(store, chat(ROOM), m!, 'Pin for everyone').run();
        await vi.waitFor(() => expect(sharedPins(store).isPinned(ACC, ROOM, keyOf(m!))).toBe(true));
        pinMenu(store, chat(ROOM), m!)[0]!.run();
        await vi.waitFor(() => expect(store.ui.state.dialog).toMatchObject({ type: 'confirm', title: 'Unpin for everyone?', confirm: 'Unpin' }));
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await vi.waitFor(() => expect(sharedPins(store).isPinned(ACC, ROOM, keyOf(m!))).toBe(false));
    });

    it('says so when tacky refuses', async () => {
        const { store, rows } = await mockStore();
        const [m] = await rows(PAVEL);
        // A stale row of ours says Reed is mutual; tacky knows better.
        store.state.roster.push({ jid: REED, subscription: 'both', approved: true, groups: [] });
        pick(store, { jid: REED, groupchat: false } as ChatEntry, { ...m!, id: 'm-none' }, 'Pin for both').run();
        await vi.waitFor(() => expect(store.ui.state.toast).toBe('The message could not be pinned.'));
    });
});

describe('the pinned strip', () => {
    async function mount(store: Store, jid: string, messages: Message[]) {
        const bar = document.createElement('aim-pinned-bar') as AimPinnedBar;
        bar.store = store;
        bar.acc = ACC;
        bar.jid = jid;
        bar.messages = messages;
        document.body.append(bar);
        await bar.updateComplete;
        return bar;
    }
    const q = (bar: AimPinnedBar, sel: string) => bar.shadowRoot!.querySelector<HTMLElement>(sel);

    it('shows the newest pin with its sender, counts both kinds, and a tap goes to it and on to the older', async () => {
        const { store, transport } = await fakeStore();
        transport.event('chats', 'SharedPins', {
            acc: ACC,
            jid: PAVEL,
            pins: [
                { id: 's1', by: PAVEL, own: false, at: 10, timestamp: 100, message_id: 'm100' },
                { id: 's3', by: ACC, own: true, at: 30, timestamp: 300, message_id: 'm300' },
            ],
        });
        ownPinsRig(transport).remote(ACC, PAVEL, [{ id: 'o2', at: 20, timestamp: 200, message_id: 'm200' }]);
        await flush();
        const msgs = [row(100, 'Meet at nine', { from_jid: PAVEL }), row(200, 'Bring the map', { from_jid: PAVEL }), row(300, 'On my way', { is_outgoing: true })];
        const bar = await mount(store, PAVEL, msgs);
        expect(pinEntries(store, ACC, PAVEL).map((e) => [e.kind, e.key])).toEqual([
            ['shared', 'm300'],
            ['own', 'm200'],
            ['shared', 'm100'],
        ]);
        expect(q(bar, '.label')!.textContent).toBe('Pinned message 1 of 3');
        expect(q(bar, '.who')!.textContent).toBe('You');
        expect(q(bar, '.text')!.textContent).toBe('On my way');
        const goto = vi.spyOn(store.history, 'gotoTimestamp');
        q(bar, 'button.go')!.click();
        await bar.updateComplete;
        expect(goto).toHaveBeenLastCalledWith(300);
        // The own pin beside shared ones: "Pinned for me".
        expect(q(bar, '.label')!.textContent).toBe('Pinned for me 2 of 3');
        expect(q(bar, '.text')!.textContent).toBe('Bring the map');
        q(bar, 'button.go')!.click();
        await bar.updateComplete;
        expect(goto).toHaveBeenLastCalledWith(200);
        expect(q(bar, '.label')!.textContent).toBe('Pinned message 3 of 3');
        // No names told yet: the address's local part.
        expect(q(bar, '.who')!.textContent).toBe('pavel');
        q(bar, 'button.go')!.click();
        await bar.updateComplete;
        expect(goto).toHaveBeenLastCalledWith(100);
        expect(q(bar, '.label')!.textContent).toBe('Pinned message 1 of 3');
        // Several pins: the list button opens them all.
        q(bar, 'button.list')!.click();
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('pinned-list');
    });

    it('holds two pins for both and two for me at once, each marked by its kind', async () => {
        const { store, transport } = await fakeStore();
        transport.event('chats', 'SharedPins', {
            acc: ACC,
            jid: PAVEL,
            pins: [
                { id: 's1', by: PAVEL, own: false, at: 10, timestamp: 100, message_id: 'm100' },
                { id: 's3', by: ACC, own: true, at: 30, timestamp: 300, message_id: 'm300' },
            ],
        });
        ownPinsRig(transport).remote(ACC, PAVEL, [
            { id: 'o2', at: 20, timestamp: 200, message_id: 'm200' },
            { id: 'o4', at: 40, timestamp: 400, message_id: 'm400' },
        ]);
        await flush();
        const msgs = [100, 200, 300, 400].map((ts) => row(ts, `words ${ts}`, { from_jid: PAVEL }));
        const bar = await mount(store, PAVEL, msgs);
        expect(pinEntries(store, ACC, PAVEL).map((e) => [e.kind, e.key])).toEqual([
            ['own', 'm400'],
            ['shared', 'm300'],
            ['own', 'm200'],
            ['shared', 'm100'],
        ]);
        expect(q(bar, '.label')!.textContent).toBe('Pinned for me 1 of 4');
        expect(q(bar, 'button.go')!.dataset.kind).toBe('own');
        expect(q(bar, 'button.go')!.title).toBe('Pinned for me');
        q(bar, 'button.go')!.click();
        await bar.updateComplete;
        expect(q(bar, '.label')!.textContent).toBe('Pinned message 2 of 4');
        expect(q(bar, 'button.go')!.dataset.kind).toBe('shared');
        expect(q(bar, 'button.go')!.title).toBe('Pinned for both');
        // The shared glyph is filled, the own one an outline.
        expect(cssOf(bar)).toMatch(/\.go\[data-kind='shared'\] \.glyph svg\s*\{\s*fill: currentColor;/);
    });

    it('lists a message pinned both ways once, says a file by its kind, and hides with no pins', async () => {
        const { store, transport } = await fakeStore();
        const photo = row(100, '', { content: { type: 'media', body: '', attachments: [{ url: 'https://x/p.jpg', type: 'image', name: 'p.jpg', mime: 'image/jpeg', size: 1 }] } as never, from_jid: PAVEL });
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [{ id: 's1', by: PAVEL, own: false, at: 10, timestamp: 100, message_id: 'm100' }] });
        ownPinsRig(transport).remote(ACC, PAVEL, [{ id: 'o1', at: 20, timestamp: 100, message_id: 'm100' }]);
        await flush();
        const bar = await mount(store, PAVEL, [photo]);
        expect(pinEntries(store, ACC, PAVEL).map((e) => e.kind)).toEqual(['shared']);
        expect(q(bar, '.label')!.textContent).toBe('Pinned message');
        expect(q(bar, '.text')!.textContent).toBe('Photo');
        expect(q(bar, 'button.list')).toBeNull();
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [] });
        ownPinsRig(transport).remote(ACC, PAVEL, []);
        await flush();
        await bar.updateComplete;
        expect(q(bar, '.bar')).toBeNull();
    });

    it('has a cross that asks first, whatever kind the pin shown is (issue #174; the user, 2026-11-30)', async () => {
        const { store, transport } = await fakeStore();
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [{ id: 's2', by: PAVEL, own: false, at: 10, timestamp: 100, message_id: 'm100' }] });
        ownPinsRig(transport).remote(ACC, PAVEL, [{ id: 'o2', at: 20, timestamp: 200, message_id: 'm200' }]);
        await flush();
        const bar = await mount(store, PAVEL, [row(100, 'hello', { from_jid: PAVEL }), row(200, 'there', { from_jid: PAVEL })]);
        expect(q(bar, 'button.go')).not.toBeNull();
        expect(q(bar, 'button.list')).not.toBeNull();
        // The newest is shown: ours, "for me" beside a shared one.
        const cross = q(bar, 'button.unpin')!;
        expect(cross.title).toBe('Unpin for me');
        const unpin = vi.spyOn(pins(store), 'unpin').mockResolvedValue(undefined as never);
        type Ask = { type: string; title: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        cross.click();
        await vi.waitFor(() => expect(ask()?.title).toBe('Unpin this message?'));
        ask()!.resolve(false);
        await flush();
        expect(unpin).not.toHaveBeenCalled();
        cross.click();
        await vi.waitFor(() => expect(ask()?.title).toBe('Unpin this message?'));
        ask()!.resolve(true);
        await vi.waitFor(() => expect(unpin).toHaveBeenCalledTimes(1));
    });
});

/*
 * #145: the strip follows the reader's place. It showed the pin it was
 * tapped to last whatever the feed did, so back at the bottom after two
 * taps it still showed an older pin, and the newest was reached only by
 * tapping through them all.
 */
describe('the pinned strip following the scroll (#145)', () => {
    const q = (bar: AimPinnedBar, sel: string) => bar.shadowRoot!.querySelector<HTMLElement>(sel);
    for (const [where, jid] of [
        ['a 1:1 chat', PAVEL],
        ['a room', ROOM],
    ] as const) {
        it(`in ${where} shows the newest pin at or above the place, the newest at the end, and steps older on a tap`, async () => {
            const { store, transport } = await fakeStore();
            // Pinned out of the feed's order: the oldest message pinned last.
            transport.event('chats', 'SharedPins', {
                acc: ACC,
                jid,
                pins: [
                    { id: 's1', by: ACC, own: true, at: 30, timestamp: 100, message_id: 'm100' },
                    { id: 's3', by: ACC, own: true, at: 20, timestamp: 300, message_id: 'm300' },
                ],
            });
            ownPinsRig(transport).remote(ACC, jid, [{ id: 'o2', at: 10, timestamp: 200, message_id: 'm200' }]);
            await flush();
            const msgs = [100, 200, 300, 400].map((ts) => row(ts, `words ${ts}`, { from_jid: jid === ROOM ? `${jid}/bob` : jid }));
            const bar = document.createElement('aim-pinned-bar') as AimPinnedBar;
            bar.store = store;
            bar.acc = ACC;
            bar.jid = jid;
            bar.messages = msgs;
            document.body.append(bar);
            await bar.updateComplete;
            const text = async () => {
                await bar.updateComplete;
                return q(bar, '.text')!.textContent;
            };
            // At the end: the newest pinned message, counted first.
            expect(await text()).toBe('words 300');
            expect(q(bar, '.label')!.textContent).toMatch(/ 1 of 3$/);
            // The hand moves before the taps: stamps far older than any tap.
            let hand = 0;
            // Up the feed by hand: the newest pin at or above the newest row on screen.
            bar.follow(250, ++hand);
            expect(await text()).toBe('words 200');
            expect(q(bar, '.label')!.textContent).toMatch(/ 2 of 3$/);
            bar.follow(200, ++hand);
            expect(await text()).toBe('words 200');
            bar.follow(150, ++hand);
            expect(await text()).toBe('words 100');
            // Above every pin: the oldest.
            bar.follow(50, ++hand);
            expect(await text()).toBe('words 100');
            bar.follow(Infinity, ++hand);
            expect(await text()).toBe('words 300');
            // The issue's steps: two taps, to the newest pin and on to the second.
            const goto = vi.spyOn(store.history, 'gotoTimestamp');
            q(bar, 'button.go')!.click();
            expect(goto).toHaveBeenLastCalledWith(300);
            expect(await text()).toBe('words 200');
            // The jump of ours moves the place: the strip stays on the one before.
            bar.follow(320, hand);
            expect(await text()).toBe('words 200');
            q(bar, 'button.go')!.click();
            expect(goto).toHaveBeenLastCalledWith(200);
            expect(await text()).toBe('words 100');
            bar.follow(220, hand);
            expect(await text()).toBe('words 100');
            // Scrolled to the bottom by hand: the newest pin again.
            bar.follow(Infinity, performance.now() + 1);
            expect(await text()).toBe('words 300');
            expect(q(bar, '.label')!.textContent).toMatch(/ 1 of 3$/);
        });
    }
});

describe('the list of every pin', () => {
    it('lists them newest first with their kind, goes to one and closes, and unpins where we may', async () => {
        const { store, transport } = await fakeStore();
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [{ id: 's1', by: PAVEL, own: false, at: 10, timestamp: 100, message_id: 'm100' }] });
        ownPinsRig(transport).remote(ACC, PAVEL, [{ id: 'o2', at: 20, timestamp: 200, message_id: 'm200' }]);
        await flush();
        const list = document.createElement('aim-pinned-list') as AimPinnedList;
        list.store = store;
        list.acc = ACC;
        list.jid = PAVEL;
        document.body.append(list);
        await list.updateComplete;
        // Not loaded anywhere: each row read from the store, one row at its stamp.
        const gotos = transport.calls('message', 'goto').map(([a]) => a.date);
        expect(gotos.sort()).toEqual([100, 200]);
        const answer = (ts: number, body: string) =>
            transport.deliver(['result', transport.calls('message', 'goto').find(([a]) => a.date === ts)![1]!, { messages: [row(ts, body, { from_jid: PAVEL })] as unknown as JsonValue, anchor: ts, bounded_before: false, bounded_after: false }] as never);
        answer(100, 'Meet at nine');
        answer(200, 'Bring the map');
        await flush();
        await list.updateComplete;
        const items = () => [...list.shadowRoot!.querySelectorAll('li')];
        expect(items().map((li) => li.dataset.kind)).toEqual(['own', 'shared']);
        expect(items().map((li) => li.querySelector('.kind')!.textContent!.trim())).toEqual(['Pinned for me', 'Pinned for both']);
        expect(items().map((li) => li.querySelector('.text')!.textContent)).toEqual(['Bring the map', 'Meet at nine']);
        expect(items().map((li) => li.querySelector('.who')!.textContent)).toEqual(['pavel', 'pavel']);
        const goto = vi.spyOn(store.history, 'gotoTimestamp');
        const close = vi.spyOn(store.ui, 'closeKind');
        items()[1]!.querySelector<HTMLButtonElement>('button.go')!.click();
        expect(goto).toHaveBeenCalledWith(100);
        expect(close).toHaveBeenCalledWith('pinned-list');
        // The shared one's cross unpins for both.
        expect(items()[1]!.querySelector<HTMLButtonElement>('button.unpin')!.title).toBe('Unpin for both');
        expect(items()[0]!.querySelector<HTMLButtonElement>('button.unpin')!.title).toBe('Unpin for me');
        items()[1]!.querySelector<HTMLButtonElement>('button.unpin')!.click();
        // Asked first: "Unpin for both?".
        expect(store.ui.state.dialog).toMatchObject({ type: 'confirm', title: 'Unpin for both?' });
        expect(transport.calls('chats', 'unpin_shared')).toEqual([]);
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await flush();
        expect(transport.calls('chats', 'unpin_shared').map(([a]) => a.id)).toEqual(['m100']);
        transport.answer('chats', 'unpin_shared', []);
        await flush();
        await list.updateComplete;
        expect(items().map((li) => li.dataset.kind)).toEqual(['own']);
        // A long press (a right click) offers the unpin too.
        items()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Unpin']);
    });
});

describe('a shared-pinned row', () => {
    it("carries a filled pin, apart from the own pin's outline, and one pin when both", async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row(100, 'hello');
        document.body.append(el);
        el.pinned = true;
        await el.updateComplete;
        const own = el.shadowRoot!.querySelector<HTMLElement>('.meta .pinned:not(.shared)')!;
        expect(own.title).toBe('Pinned for me');
        // The own pin is the outline: no fill rule reaches it, the shared one's does.
        expect(cssOf(el)).toMatch(/\.meta \.pinned\.shared svg\s*\{\s*fill: currentColor;/);
        expect(cssOf(el)).not.toMatch(/\.meta \.pinned svg\s*\{[^}]*fill/);
        el.sharedPinned = 'both';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.meta .pinned')).toHaveLength(1);
        expect(el.shadowRoot!.querySelector<HTMLElement>('.meta .pinned.shared')!.title).toBe('Pinned for both');
        el.sharedPinned = 'everyone';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLElement>('.meta .pinned.shared')!.title).toBe('Pinned for everyone');
        el.sharedPinned = '';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.meta .pinned.shared')).toBeNull();
        expect(el.shadowRoot!.querySelector('.meta .pinned')).not.toBeNull();
    });
});

describe('a line in the chat for a pin for everyone (issue #176)', () => {
    it('stands where it was pinned, names who pinned what, ours as "You", and goes to the pinned message', async () => {
        const { store, transport } = await fakeStore();
        const room = store.state.chats.find((c) => c.jid === ROOM)!;
        const msgs = [
            { id: 'm100', timestamp: 100_000_000, is_outgoing: false, from_jid: `${ROOM}/pavel`, content: { type: 'text', body: 'Tea at five\nsecond line' } },
            { id: 'm300', timestamp: 300_000_000, is_outgoing: false, from_jid: `${ROOM}/pavel`, content: { type: 'text', body: 'later' } },
        ] as Message[];
        transport.event('chats', 'SharedPins', {
            acc: ACC,
            jid: `${ROOM}?join`,
            pins: [
                { id: 's1', by: 'pavel', own: false, at: 200, timestamp: 100_000_000, message_id: 'm100' },
                { id: 's0', by: 'pavel', own: false, at: 50, timestamp: 1, message_id: 'gone' },
            ],
        });
        const list = withPinLines(store, ACC, room, msgs);
        // The pin set before the rows on screen waits for the history above them.
        expect(list.map((m) => m.id)).toEqual(['m100', 'sharedpin:s1', 'm300']);
        expect(list[1]).toMatchObject({ content: { type: 'service', kind: 'pin', actor: 'pavel' }, reply_to_id: 's1', reply_body: 'Tea at five\nsecond line' });
        expect(pinLineTarget(store, ACC, ROOM, 'sharedpin:s1')).toBe(100_000_000);
        expect(pinLineTarget(store, ACC, ROOM, 'm100')).toBe(0);
        // Pin for me draws nothing: no shared pins, the rows as they were.
        const pavel = store.state.chats.find((c) => c.jid === PAVEL)!;
        expect(withPinLines(store, ACC, pavel, msgs)).toBe(msgs);
    });

    it('is told as a notice when someone else pins live, never for ours, what history brings, or a muted chat', async () => {
        const { store, transport } = await fakeStore();
        const told: Array<[string, string, string]> = [];
        useSharedPinNotices(store, (_acc, jid, title, body) => told.push([jid, title, body]), () => false);
        const now = Math.floor(Date.now() / 1000);
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [{ id: 'old', by: PAVEL, own: false, at: now - 3600, timestamp: 5, message_id: 'm5' }] });
        transport.event('chats', 'SharedPins', {
            acc: ACC,
            jid: PAVEL,
            pins: [
                { id: 'old', by: PAVEL, own: false, at: now - 3600, timestamp: 5, message_id: 'm5' },
                { id: 'mine', by: ACC, own: true, at: now, timestamp: 6, message_id: 'm6' },
                { id: 'new', by: PAVEL, own: false, at: now, timestamp: 7, message_id: 'm7' },
            ],
        });
        expect(told).toEqual([[PAVEL, 'Pavel', 'Pavel pinned a message']]);
        // The same list told again says nothing more.
        transport.event('chats', 'SharedPins', { acc: ACC, jid: PAVEL, pins: [{ id: 'new', by: PAVEL, own: false, at: now, timestamp: 7, message_id: 'm7' }] });
        expect(told).toHaveLength(1);
    });
});

describe('a pin for everyone the room refuses', () => {
    const pin = (id: string, over: Record<string, unknown> = {}) => ({ id, message_id: `m-${id}`, timestamp: 5, at: 1, by: 'ann', own: true, ...over });
    const rig = async (jid = ROOM) => {
        const { store, transport } = await fakeStore();
        const toast = vi.spyOn(store.ui, 'toast');
        const left = (pins: unknown[]) => transport.event('chats', 'SharedPins', { acc: ACC, jid: `${jid}?join`.replace(`${PAVEL}?join`, PAVEL), pins: pins as unknown as JsonValue });
        const make = async () => {
            const done = sharedPins(store).pin(ACC, jid, 'm-new' as never);
            await flush();
            transport.answer('chats', 'pin_shared', [pin('old', { own: false }), pin('new')] as never);
            await done;
        };
        return { store, transport, toast, left, make };
    };

    const said = () => new Promise((r) => setTimeout(r, 400));

    it('says so when it is gone right after it was made, once', async () => {
        const r = await rig();
        await r.make();
        r.left([pin('old', { own: false }), pin('new')]);
        expect(r.toast).not.toHaveBeenCalled();
        r.left([pin('old', { own: false })]);
        r.left([]);
        await said();
        expect(r.toast.mock.calls.map(([t]) => t)).toEqual(['The room did not take the pin.']);
    });

    it('says so where a channel was asked for the right first: nothing goes before its answer, nor after a no', async () => {
        const lobby = 'mux@conference.another.im';
        for (const kept of [false, true]) {
            const r = await rig();
            r.store.state.chats = r.store.state.chats.map((c) => (c.jid.startsWith(ROOM) ? { ...c, mux_room: lobby } : c));
            let answer: (withheld: boolean) => void = () => undefined;
            const asked = vi.fn((..._: string[]) => new Promise<boolean>((done) => (answer = done)));
            const peek = r.store.peekFeature.bind(r.store);
            vi.spyOn(r.store, 'peekFeature').mockImplementation(((k: string) => (k === 'mux' ? { withholdsNow: asked, withholds: () => kept } : peek(k))) as never);
            const pinned = sharedPins(r.store).pin(ACC, ROOM, 'm-new' as never).then(() => 'sent', (e: Error) => e.message);
            await flush();
            expect(asked.mock.calls).toEqual([[ACC, lobby, ROOM, 'pin']]);
            expect(r.transport.calls('chats', 'pin_shared')).toHaveLength(0);
            answer(kept);
            await flush();
            expect(r.transport.calls('chats', 'pin_shared')).toHaveLength(kept ? 0 : 1);
            if (!kept) r.transport.answer('chats', 'pin_shared', [pin('old', { own: false }), pin('new')] as never);
            expect(await pinned).toBe(kept ? 'You may not pin messages here.' : 'sent');
            r.left([pin('old', { own: false })]);
            await said();
            expect(r.toast.mock.calls.map(([t]) => t)).toEqual(kept ? [] : ['The room did not take the pin.']);
        }
    });

    it('says nothing of one gone later, unpinned here, gone with its message or the connection, another device’s, or a contact’s chat', async () => {
        const later = await rig();
        await later.make();
        const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2_500);
        later.left([]);
        now.mockRestore();
        const unpinned = await rig();
        await unpinned.make();
        // The event comes before the answer, as libtacky tells them.
        const done = sharedPins(unpinned.store).unpin(ACC, ROOM, 'm-new' as never);
        await flush();
        unpinned.left([]);
        unpinned.transport.answer('chats', 'unpin_shared', [] as never);
        await done;
        const deleted = await rig();
        await deleted.make();
        deleted.transport.event('message', 'Retracted', { acc: ACC, jid: `${ROOM}?join`, id: 'm-new' });
        deleted.left([]);
        const offline = await rig();
        await offline.make();
        offline.transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        offline.left([]);
        const elsewhere = await rig();
        elsewhere.left([pin('new')]);
        elsewhere.left([]);
        const contact = await rig(PAVEL);
        await contact.make();
        contact.left([]);
        await said();
        for (const r of [later, unpinned, deleted, offline, elsewhere, contact]) expect(r.toast).not.toHaveBeenCalled();
    });
});
