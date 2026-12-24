// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { HAT_EVERYONE, HAT_MODERATOR, MUX_DEFAULT_SUBSCRIPTIONS, shownLevel, withRule } from '../src/protocol/mux.js';
import { mux } from '../src/state/mux.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { CLEAR_NS } from '../src/state/requires.js';
import { muxNotifyEntry, type AimMuxDefaults, type AimMuxNotify } from '../src/views/mux-notify.js';
import '../src/views/mux.js';
import { fakeBackend, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * Default subscriptions in the app (mux-0 §8.2): our levels with their
 * origin, the room's rules, a channel's "Channel notifications" (the
 * room's default and from which hat, our own choice, Reset to default) and
 * the room's "Default notifications" -- against a fake backend and the
 * mock's MUX service.
 */

const ACC = 'ann@another.im';
const SUPPORT = 'https://ns.another.im/mux/hat/3f2a';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    return { transport, store };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

describe('rules and levels (protocol)', () => {
    it('puts a rule in place of one for its hat and category, else adds it last', () => {
        const a = { hat: SUPPORT, category: 'Tickets', level: 'all' as const };
        const b = { hat: HAT_EVERYONE, level: 'none' as const };
        expect(withRule([a, b], { ...a, level: 'mentions' })).toEqual([{ ...a, level: 'mentions' }, b]);
        expect(withRule([a], b)).toEqual([a, b]);
        // The same hat with another category is another rule.
        expect(withRule([a], { hat: SUPPORT, level: 'none' })).toHaveLength(2);
    });

    it('shows presence as all, an unknown level as none', () => {
        expect([shownLevel('presence'), shownLevel('mentions'), shownLevel('bogus'), shownLevel(undefined)]).toEqual(['all', 'mentions', 'none', 'none']);
    });
});

describe('the mux state', () => {
    it("reads our subscriptions once for a room we are in, and takes <SubscriptionsChanged>'s rows in place", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        transport.event('mux', 'Joined', { acc: ACC, room: 'd@m', nick: 'ann', occupant_id: 'o' });
        expect(m.subscriptions(ACC, 'd@m')).toBeNull();
        m.subscriptions(ACC, 'd@m');
        expect(transport.calls('mux', 'subscriptions')).toHaveLength(1);
        transport.answer('mux', 'subscriptions', [
            { channel: 'd@m', level: 'all', origin: 'default', hat: '' },
            { channel: 'D.t-1@m', level: 'none', origin: 'explicit', hat: '' },
        ]);
        await flush();
        expect(m.subscriptionOf(ACC, 'd@m', 'd.t-1@m')).toMatchObject({ level: 'none', origin: 'explicit' });
        transport.event('mux', 'SubscriptionsChanged', { acc: ACC, room: 'd@m', subscriptions: [{ channel: 'd.t-2@m', level: 'all', origin: 'default', hat: SUPPORT }] });
        expect(m.subscriptionOf(ACC, 'd@m', 'd.t-2@m')).toMatchObject({ level: 'all', hat: SUPPORT });
        expect(m.subscriptions(ACC, 'd@m')).toHaveLength(3);
        // A room we are not in is not asked.
        m.subscriptions(ACC, 'other@m');
        expect(transport.calls('mux', 'subscriptions')).toHaveLength(1);
    });

    it("sends the rules with the version read, and reads them again when the room refuses (someone else's change first)", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        transport.event('mux', 'Joined', { acc: ACC, room: 'd@m', nick: 'ann', occupant_id: 'o' });
        m.defaultRules(ACC, 'd@m');
        transport.answer('mux', 'default_subscriptions', { version: 'd-4', rules: [] });
        await flush();
        const done = m.setDefaultRules(ACC, 'd@m', [{ hat: SUPPORT, category: 'Tickets', level: 'all' }, { hat: HAT_EVERYONE, level: 'none' }]);
        expect(transport.calls('mux', 'set_default_subscriptions').at(-1)![0]).toEqual({
            acc: ACC,
            room: 'd@m',
            version: 'd-4',
            rules: [
                { hat: SUPPORT, level: 'all', category: 'Tickets' },
                { hat: HAT_EVERYONE, level: 'none' },
            ],
        });
        transport.answer('mux', 'set_default_subscriptions', { version: 'd-5', rules: [{ hat: SUPPORT, category: 'Tickets', level: 'all' }] });
        expect(await done).toBe('');
        expect(m.defaultRules(ACC, 'd@m')?.version).toBe('d-5');
        const refused = m.setDefaultRules(ACC, 'd@m', []);
        transport.fail('mux', 'set_default_subscriptions', 'The default notifications changed meanwhile; read them again');
        expect(await refused).toMatch(/changed meanwhile/);
        expect(transport.calls('mux', 'default_subscriptions')).toHaveLength(2);
    });
});

describe('channel notifications', () => {
    it("is offered for a MUX text channel of a room we are in and a voice channel's chat (mux-voice-0 §12), not for a feed nor a plain room", async () => {
        const { transport, store } = await setup();
        mux(store);
        transport.event('mux', 'Joined', { acc: ACC, room: 'd@m', nick: 'ann', occupant_id: 'o' });
        const text = row({ jid: 'd.t-1@m', mux_room: 'd@m', mux_kind: 'text' });
        expect(muxNotifyEntry(ACC, text, store)).toMatchObject({ icon: 'notifications' });
        expect(muxNotifyEntry(ACC, row({ jid: 'd.v@m', mux_room: 'd@m', mux_kind: 'voice' }), store)).toMatchObject({ icon: 'notifications' });
        expect(muxNotifyEntry(ACC, row({ jid: 'd.f@m', mux_room: 'd@m', mux_kind: 'feed' }), store)).toBe(false);
        expect(muxNotifyEntry(ACC, row({ jid: 'tcl@conference.x' }), store)).toBe(false);
        expect(muxNotifyEntry(ACC, row({ jid: 'x.a@m', mux_room: 'x@m' }), store)).toBe(false);
        // A channel with requirements: its client subscribes it at all or none, and the room's rules skip it.
        expect(muxNotifyEntry(ACC, row({ jid: 'd.sec@m', mux_room: 'd@m', mux_kind: 'text', requires: ['https://ns.another.im/future/9'] }), store)).toBe(false);
        // The mark of one made without encryption is no such requirement: the rules reach it as any text channel (mux-0 6.3).
        expect(muxNotifyEntry(ACC, row({ jid: 'd.open@m', mux_room: 'd@m', mux_kind: 'text', mux_encryption: 'none', requires: [CLEAR_NS] }), store)).toMatchObject({ icon: 'notifications' });
    });

    it("says a default and its hat, sends our own level, and offers Reset to default once the level is ours", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        transport.event('mux', 'Joined', { acc: ACC, room: 'd@m', nick: 'ann', occupant_id: 'o' });
        // The room takes default rules, and its hats name Support.
        void m.refreshRoom(ACC, 'd@m');
        transport.answer('mux', 'room', { jid: 'd@m', is_room: true, member: true, features: [MUX_DEFAULT_SUBSCRIPTIONS] });
        await flush();
        const el = await mount<AimMuxNotify>('aim-mux-notify', { store, acc: ACC, room: 'd@m', jid: 'd.t-1@m' });
        transport.answer('mux', 'subscriptions', [{ channel: 'd.t-1@m', level: 'all', origin: 'default', hat: HAT_MODERATOR }]);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.source')!.textContent).toBe('Default for Moderators');
        expect(root.querySelector('[role="radio"][aria-checked="true"]')!.getAttribute('data-value')).toBe('all');
        expect(root.querySelector('.reset')).toBeNull();
        root.querySelector<HTMLButtonElement>('[role="radio"][data-value="none"]')!.click();
        expect(transport.calls('mux', 'set_subscription').at(-1)![0]).toEqual({ acc: ACC, room: 'd@m', channel: 'd.t-1@m', level: 'none' });
        transport.answer('mux', 'set_subscription', [{ channel: 'd.t-1@m', level: 'none', origin: 'explicit', hat: '' }]);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.source')!.textContent).toBe('Your choice');
        root.querySelector<HTMLButtonElement>('.reset')!.click();
        expect(transport.calls('mux', 'set_subscription').at(-1)![0]).toMatchObject({ level: 'default' });
    });
});

describe("the room's default notifications against the mock", () => {
    async function world() {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        return { transport, backend, store };
    }

    it('lists the rules, adds one (who, where, how much) and removes it; the room tells our moved rows', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const m = mux(store);
        await m.refreshRoom(ACC, MUX_ROOM);
        await waitUntil(() => m.member(ACC, MUX_ROOM) && m.hasDefaults(ACC, MUX_ROOM));
        const el = await mount<AimMuxDefaults>('aim-mux-defaults', { store, acc: ACC, room: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => !root.querySelector<HTMLButtonElement>('.add-rule')!.disabled);
        expect(root.querySelectorAll('.rule')).toHaveLength(0);
        // Moderators in Text: mentions.
        const pick = (cls: string, value: string) => {
            const s = root.querySelector<HTMLSelectElement>(`select.${cls}`)!;
            s.value = value;
            s.dispatchEvent(new Event('change'));
        };
        pick('hat', HAT_MODERATOR);
        pick('category', 'Text');
        pick('new-level', 'mentions');
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.add-rule')!.click();
        await waitUntil(() => root.querySelectorAll('.rule').length === 1);
        expect(root.querySelector('.rule .who')!.textContent).toBe('Moderators · Text');
        // The owner wears the moderator hat: dev, in Text, moves to mentions, told by the room.
        await waitUntil(() => m.subscriptionOf(ACC, MUX_ROOM, 'another.dev@mux.another.im')?.level === 'mentions');
        expect(m.subscriptionOf(ACC, MUX_ROOM, 'another.dev@mux.another.im')).toMatchObject({ origin: 'default', hat: HAT_MODERATOR });
        root.querySelector<HTMLButtonElement>('.rule .remove')!.click();
        await waitUntil(() => root.querySelectorAll('.rule').length === 0);
        expect(m.defaultRules(ACC, MUX_ROOM)?.rules).toEqual([]);
    });
});
