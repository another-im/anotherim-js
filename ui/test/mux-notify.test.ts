// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { HAT_EVERYONE, HAT_MODERATOR, MUX_DEFAULT_SUBSCRIPTIONS, shownLevel, withRule } from '../src/protocol/mux.js';
import { mux } from '../src/state/mux.js';
import { watchMuxMentions } from '../src/state/mux-mentions.js';
import { categoryMenuItems } from '../src/views/mux-channel-menus.js';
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

/*
 * In an encrypted channel the service sees no mention: at `mentions` it sends
 * nothing of it to a device that is away. "Mentions" is `all` there and
 * mentions only on the device, whose level the account's other devices follow.
 */
describe('Mentions in an encrypted channel', () => {
    const CH = 'd.sec@m';
    const LINE = 'With the app closed, mentions here do not ring.';
    type Levels = Array<Record<string, string>>;
    const sub = (level: string, origin = 'explicit', hat = '', channel = CH): Levels[number] => ({ channel, level, origin, hat });

    async function world(over: Partial<ChatEntry> | null, subs: Levels = [sub('none')]) {
        const { transport, store } = await setup();
        const m = mux(store);
        transport.event('mux', 'Joined', { acc: ACC, room: 'd@m', nick: 'ann', occupant_id: 'o' });
        store.state.activeAccount = ACC;
        if (over) store.state.chats = [row({ jid: `${CH}?join`, acc: ACC, mux_room: 'd@m', mux_kind: 'text', mux_encryption: 'omemo', notify: 'all', ...over })];
        void m.refreshRoom(ACC, 'd@m');
        transport.answer('mux', 'room', { jid: 'd@m', is_room: true, member: true, features: [MUX_DEFAULT_SUBSCRIPTIONS] });
        await flush();
        m.subscriptions(ACC, 'd@m');
        transport.answer('mux', 'subscriptions', subs as never);
        await flush();
        transport.sent = [];
        const levels = () => transport.calls('mux', 'set_subscription').map(([a]) => [a.channel, a.level]);
        const device = () => transport.calls('notify', 'set').map(([a]) => (a.muted === '1' ? 'mentions' : 'all'));
        const answer = async (...rows: Levels) => {
            transport.answer('mux', 'set_subscription', rows as never);
            await flush();
        };
        /** libtacky's row for the device's level just set (or one set on another device). */
        const rowSays = (notify: string, muted: boolean) => {
            store.state.chats = store.state.chats.map((c) => ({ ...c, notify, muted, muted_until: '' }) as ChatEntry);
        };
        return { transport, store, m, levels, device, answer, rowSays };
    }

    it('is `all` at the service and mentions only here, and the sheet shows Mentions as chosen, at once and after', async () => {
        const w = await world({});
        const el = await mount<AimMuxNotify>('aim-mux-notify', { store: w.store, acc: ACC, room: 'd@m', jid: CH });
        const root = el.shadowRoot!;
        const checked = () => root.querySelector('[role="radio"][aria-checked="true"]')!.getAttribute('data-value');
        root.querySelector<HTMLButtonElement>('[role="radio"][data-value="mentions"]')!.click();
        expect(w.levels()).toEqual([[CH, 'all']]);
        // Nothing here changes before the service took it.
        expect(w.device()).toEqual([]);
        await w.answer(sub('all'));
        await el.updateComplete;
        expect(w.device()).toEqual(['mentions']);
        expect(checked()).toBe('mentions');
        w.rowSays('mentions', true);
        el.requestUpdate();
        await el.updateComplete;
        expect(checked()).toBe('mentions');
        expect(root.querySelector('.source')!.textContent).toBe('Your choice');
        // What it does not do, with the way out beside it.
        expect(root.querySelector('.deaf .desc')!.textContent).toBe(LINE);
        root.querySelector<HTMLButtonElement>('.deaf button')!.click();
        await w.answer(sub('all'));
        await el.updateComplete;
        expect(w.device()).toEqual(['mentions', 'all']);
        expect(checked()).toBe('all');
        expect(root.querySelector('.deaf')).toBeNull();
    });

    it('a refusal, or a service with no levels, leaves the device as it was', async () => {
        const w = await world({}, []);
        const done = w.m.setSubscription(ACC, 'd@m', CH, 'mentions');
        w.transport.fail('mux', 'set_subscription', 'feature-not-implemented');
        expect(await done).toBe('Not supported');
        expect(w.device()).toEqual([]);
        expect(w.m.levelOf(ACC, 'd@m', CH)).toBe('none');
    });

    it('All takes mentions only away here, not Quiet nor Off; Nothing touches the service alone', async () => {
        for (const [over, level, device] of [
            [{ notify: 'mentions', muted: true }, 'all', ['all']],
            [{ notify: 'all', quiet: true }, 'all', []],
            [{ notify: 'none', muted: true, muted_until: 'never' }, 'all', []],
            [{ notify: 'mentions', muted: true }, 'none', []],
        ] as Array<[Partial<ChatEntry>, 'all' | 'none', string[]]>) {
            const w = await world(over);
            void w.m.setSubscription(ACC, 'd@m', CH, level);
            await w.answer(sub(level));
            expect([w.levels(), w.device()]).toEqual([[[CH, level]], device]);
        }
    });

    it('Reset to default has the device follow what the room’s rules say', async () => {
        for (const [over, back, device] of [
            [{ notify: 'mentions', muted: true }, sub('all', 'default', HAT_EVERYONE), ['all']],
            [{ notify: 'all' }, sub('mentions', 'default', HAT_EVERYONE), ['mentions']],
            [{ notify: 'all', quiet: true }, sub('mentions', 'default', HAT_EVERYONE), []],
            [{ notify: 'mentions', muted: true }, sub('none', 'default'), []],
        ] as Array<[Partial<ChatEntry>, Levels[number], string[]]>) {
            const w = await world(over);
            void w.m.setSubscription(ACC, 'd@m', CH, 'default');
            await w.answer(back);
            expect([w.levels(), w.device()]).toEqual([[[CH, 'default']], device]);
        }
    });

    it('a channel in the clear is as it was: `mentions` at the service, nothing here, no line', async () => {
        const w = await world({ mux_encryption: 'none', notify: 'mentions', muted: true });
        void w.m.setSubscription(ACC, 'd@m', CH, 'mentions');
        await w.answer(sub('mentions'));
        expect([w.levels(), w.device()]).toEqual([[[CH, 'mentions']], []]);
        const el = await mount<AimMuxNotify>('aim-mux-notify', { store: w.store, acc: ACC, room: 'd@m', jid: CH });
        expect(el.shadowRoot!.querySelector('.deaf')).toBeNull();
        // `all` in the clear shows as all, whatever the device alerts for.
        void w.m.setSubscription(ACC, 'd@m', CH, 'all');
        await w.answer(sub('all'));
        expect(w.m.levelOf(ACC, 'd@m', CH)).toBe('all');
        expect(w.device()).toEqual([]);
    });

    it('one that has not said whether it is encrypted is taken for encrypted, and nothing is claimed of it', async () => {
        const w = await world({ mux_encryption: 'unknown' });
        void w.m.setSubscription(ACC, 'd@m', CH, 'mentions');
        await w.answer(sub('all'));
        expect([w.levels(), w.device()]).toEqual([[[CH, 'all']], ['mentions']]);
        w.rowSays('mentions', true);
        const el = await mount<AimMuxNotify>('aim-mux-notify', { store: w.store, acc: ACC, room: 'd@m', jid: CH });
        expect(el.shadowRoot!.querySelector('[role="radio"][aria-checked="true"]')!.getAttribute('data-value')).toBe('mentions');
        expect(el.shadowRoot!.querySelector('.deaf')).toBeNull();
    });

    it('a second device shows Mentions once the account’s own level has come to it', async () => {
        const w = await world({ notify: 'all' }, [sub('all')]);
        expect(w.m.levelOf(ACC, 'd@m', CH)).toBe('all');
        w.rowSays('mentions', true);
        expect(w.m.levelOf(ACC, 'd@m', CH)).toBe('mentions');
        // The room's own `all` is not ours: shown as it is.
        const d = await world({ notify: 'mentions', muted: true }, [sub('all', 'default', HAT_EVERYONE)]);
        expect(d.m.levelOf(ACC, 'd@m', CH)).toBe('all');
    });

    it('a whole category goes the same way, each channel by its own encryption', async () => {
        const w = await world({});
        const CLEAR = 'd.open@m';
        w.store.state.chats.push(row({ jid: `${CLEAR}?join`, acc: ACC, mux_room: 'd@m', mux_kind: 'text', mux_encryption: 'none', notify: 'all' }));
        void w.m.refreshChannels(ACC, 'd@m');
        w.transport.answer('mux', 'channels', [
            { jid: CH, kind: 'text', category: 'Text', encryption: 'omemo' },
            { jid: CLEAR, kind: 'text', category: 'Text', encryption: 'none' },
        ]);
        await flush();
        const done = w.m.setCategoryLevel(ACC, 'd@m', 'Text', 'mentions');
        await w.answer(sub('none'), sub('mentions', 'explicit', '', CLEAR));
        await w.answer(sub('all'), sub('mentions', 'explicit', '', CLEAR));
        expect(await done).toBe('');
        expect(w.levels()).toEqual([[CLEAR, 'mentions'], [CH, 'all']]);
        expect(w.device()).toEqual(['mentions']);
        w.rowSays('mentions', true);
        const items = categoryMenuItems(w.store, ACC, 'd@m', 'Text');
        expect(items.filter((i) => i.checked).map((i) => i.label)).toEqual(['Mentions']);
    });

    it('mends a `mentions` chosen before, once a session: not a rule’s, a default, one in the clear, nor a Quiet or Off here', async () => {
        const names = ['old', 'ruled', 'plain', 'open', 'off'];
        const j = (n: string) => `d.${n}@m`;
        const w = await world(null);
        w.store.state.chats = names.map((n) =>
            row({
                jid: `${j(n)}?join`, acc: ACC, mux_room: 'd@m', mux_kind: 'text', mux_encryption: n === 'open' ? 'none' : 'omemo',
                ...(n === 'off' ? { notify: 'none', muted: true, muted_until: 'never' } : { notify: 'all' }),
            }),
        );
        watchMuxMentions(w.store);
        w.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        const asked = () => w.transport.calls('mux', 'subscriptions').length;
        expect(asked()).toBe(1);
        w.transport.answer('mux', 'subscriptions', [
            sub('mentions', 'explicit', '', j('old')),
            sub('mentions', 'default', HAT_EVERYONE, j('ruled')),
            sub('mentions', 'default', '', j('plain')),
            sub('mentions', 'explicit', '', j('open')),
            sub('mentions', 'explicit', '', j('off')),
        ]);
        await flush();
        await w.answer(sub('all', 'explicit', '', j('old')));
        await w.answer(sub('all', 'explicit', '', j('off')));
        expect(w.levels()).toEqual([[j('old'), 'all'], [j('off'), 'all']]);
        expect(w.transport.calls('notify', 'set').map(([a]) => a.chat)).toEqual([`${j('old')}?join`]);
        w.transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        w.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(asked()).toBe(1);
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
