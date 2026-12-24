// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { isService, messagePreview, retractedWords } from '../src/protocol/model.js';
import { ephemeral, EPHEMERAL_CHOICES, timerJid } from '../src/state/ephemeral.js';
import { gateways } from '../src/state/gateways.js';
import { ChatHistory } from '../src/state/history.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { revisionLabel, revisionText } from '../src/views/sheets/message-history.js';
import { ephemeralChat, ephemeralSettable } from '../src/views/ephemeral-actions.js';
import { serviceActor, serviceText } from '../src/views/rows/service-row.js';
import '../src/views/ephemeral-actions.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Disappearing messages (XEP-0466, app 0.7.9): the chat's timer from the
 * header's menu, the header's mark, the notice row, a row's time left, and
 * a row going when libtacky says its time is up (`message <Expired>`).
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'pond@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: MIRA,
        server_id: `s-${ts}`,
        content: { type: 'text', body: `row ${ts}` },
        ...over,
    };
}

async function store() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('the chat timer', () => {
    it('is asked once per chat (the header asks), then offered in the header menu with the timer in force', async () => {
        const { transport, store: s } = await store();
        const c = chat({ jid: MIRA });
        // Building a menu sends nothing, and offers nothing until libtacky answered.
        expect(menuItems('chat-header', { acc: ACC, chat: c }, s).some((i) => i.label.startsWith('Disappearing messages'))).toBe(false);
        expect(transport.calls('ephemeral', 'get_timer')).toEqual([]);
        ephemeral(s).ensure(ACC, MIRA);
        ephemeral(s).ensure(ACC, MIRA);
        expect(transport.calls('ephemeral', 'get_timer')).toEqual([[{ acc: ACC, jid: MIRA }, expect.any(Number)]]);
        transport.answer('ephemeral', 'get_timer', 3600);
        await flush();
        const item = menuItems('chat-header', { acc: ACC, chat: c }, s).find((i) => i.label.startsWith('Disappearing messages'));
        expect(item?.label).toBe('Disappearing messages: 1 hour');
        expect(transport.calls('ephemeral', 'get_timer')).toHaveLength(1);
    });

    it.each([
        ['not implemented: ephemeral get_timer (XEP-0466; reserved in the API at 0.9.9-alpha6)', undefined],
        ['такого ще немає', { code: 'TACKY NOT_IMPLEMENTED' }],
    ] as const)('a libtacky without the module hides it for the account, and is not asked again (%s)', async (words, detail) => {
        const { transport, store: s } = await store();
        ephemeral(s).ensure(ACC, MIRA);
        transport.fail('ephemeral', 'get_timer', words, detail && { ...detail });
        await flush();
        expect(ephemeral(s).supported(ACC)).toBe(false);
        ephemeral(s).ensure(ACC, 'reed@example.net');
        expect(transport.calls('ephemeral', 'get_timer')).toHaveLength(1);
        expect(menuItems('chat-header', { acc: ACC, chat: chat({ jid: MIRA }) }, s).some((i) => i.label.startsWith('Disappearing'))).toBe(false);
    });

    it('is not offered in a room, a private message or a Telegram secret chat', () => {
        expect(ephemeralChat(chat({ jid: MIRA }))).toBe(true);
        expect(ephemeralChat(chat({ jid: ROOM, groupchat: true }))).toBe(false);
        expect(ephemeralChat(chat({ jid: `${ROOM}/reed` }))).toBe(false);
        expect(ephemeralChat(chat({ jid: '1+e2e-1@telegram.example.org', kind: 'mtproto' }))).toBe(false);
    });

    it('is not offered in an OTR secret chat, whose menu would set the ordinary chat\'s timer (audit 2026-11-02 U1-2)', async () => {
        const { transport, store: s } = await store();
        ephemeral(s).ensure(ACC, MIRA);
        transport.answer('ephemeral', 'get_timer', 3600);
        await flush();
        const secret = chat({ jid: `${MIRA}/phone`, kind: 'secret', peer: MIRA });
        expect(ephemeralChat(secret)).toBe(false);
        expect(ephemeralSettable(s, ACC, secret)).toBe(false);
        expect(menuItems('chat-header', { acc: ACC, chat: secret }, s).some((i) => i.label.startsWith('Disappearing'))).toBe(false);
        // The contact's ordinary chat keeps its entry.
        expect(menuItems('chat-header', { acc: ACC, chat: chat({ jid: MIRA }) }, s).some((i) => i.label.startsWith('Disappearing'))).toBe(true);
    });

    it('sets the timer for both sides, at once, and puts it back with a toast on a refusal', async () => {
        const { transport, store: s } = await store();
        const ctl = ephemeral(s);
        void ctl.set(ACC, MIRA, 86_400);
        expect(ctl.timer(ACC, MIRA)).toBe(86_400);
        expect(transport.calls('ephemeral', 'set_timer')[0]![0]).toEqual({ acc: ACC, jid: MIRA, seconds: 86_400 });
        transport.answer('ephemeral', 'set_timer', '');
        await flush();
        expect(ctl.timer(ACC, MIRA)).toBe(86_400);
        const off = ctl.set(ACC, MIRA, 0);
        transport.fail('ephemeral', 'set_timer', 'item-not-found');
        await off;
        expect(ctl.timer(ACC, MIRA)).toBe(86_400);
        expect(s.ui.state.toast).toMatch(/^Could not set the timer/);
    });

    it('a timer set while the read is out is not undone by its older answer', async () => {
        const { transport, store: s } = await store();
        const ctl = ephemeral(s);
        ctl.ensure(ACC, MIRA);
        void ctl.set(ACC, MIRA, 86_400);
        transport.answer('ephemeral', 'get_timer', 0);
        await flush();
        expect(ctl.timer(ACC, MIRA)).toBe(86_400);
        expect(ctl.supported(ACC)).toBe(true);
    });

    it('a <TimerChanged> while the read is out is not undone by its older answer', async () => {
        const { transport, store: s } = await store();
        const ctl = ephemeral(s);
        ctl.ensure(ACC, MIRA);
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: MIRA, seconds: 300, by: MIRA });
        transport.answer('ephemeral', 'get_timer', 3600);
        await flush();
        expect(ctl.timer(ACC, MIRA)).toBe(300);
    });

    it('follows <TimerChanged> from the peer or another device of ours', async () => {
        const { transport, store: s } = await store();
        ephemeral(s);
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: MIRA, seconds: 300, by: MIRA });
        await flush();
        expect(ephemeral(s).timer(ACC, MIRA)).toBe(300);
        expect(ephemeral(s).supported(ACC)).toBe(true);
    });

    it('offers off and six lengths, the one in force ticked', async () => {
        const { transport, store: s } = await store();
        ephemeral(s);
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: MIRA, seconds: 604_800, by: ACC });
        await flush();
        ephemeral(s).menu(ACC, MIRA, { x: 0, y: 0 });
        const spec = s.ui.state.menu!;
        expect(spec.items.map((i) => i.label)).toEqual(['Off', '5 minutes', '1 hour', '8 hours', '1 day', '1 week', '4 weeks']);
        expect(spec.items.filter((i) => i.checked).map((i) => i.label)).toEqual(['1 week']);
        expect(EPHEMERAL_CHOICES).toHaveLength(7);
        spec.items[0]!.run();
        expect(transport.calls('ephemeral', 'set_timer')[0]![0]).toEqual({ acc: ACC, jid: MIRA, seconds: 0 });
    });

    it('says this device keeps the messages while “Preserve complete history” is on, and every device when it is off', async () => {
        const { store: s } = await store();
        ephemeral(s).menu(ACC, MIRA, { x: 0, y: 0 });
        expect(s.ui.state.menu!.subtitle).toBe('Messages vanish this long after sending; with full history on, this device keeps a copy.');
        ephemeral(s).menu(ACC, `${ROOM}?join`, { x: 0, y: 0 });
        expect(s.ui.state.menu!.subtitle).toMatch(/a copy stays here\. Moderators only/);
        s.settings.set('preserve_history', '0');
        ephemeral(s).menu(ACC, MIRA, { x: 0, y: 0 });
        expect(s.ui.state.menu!.subtitle).toBe('Messages vanish on both sides this long after sending.');
        ephemeral(s).menu(ACC, `${ROOM}?join`, { x: 0, y: 0 });
        expect(s.ui.state.menu!.subtitle).toBe("Messages vanish from every member's device this long after sending. Moderators only.");
    });

    it.each(['telegram', 'matrix', 'smtp'])("a contact's behind a gateway (%s) are the same; what the gateway answers instead is listed, ticked and in the chat's menu", async (type) => {
        const { transport, store: s } = await store();
        gateways(s).apply(ACC, [
            { jid: 'telegram.example.org', name: 'Telegram', category: 'gateway', type, features: [], identities: [{ category: 'gateway', type, name: 'Net' }] },
        ] as never);
        const tg = '100200300@telegram.example.org';
        const MONTH = 2_678_400;
        const menu = () => {
            ephemeral(s).menu(ACC, tg, { x: 0, y: 0 });
            return s.ui.state.menu!.items;
        };
        const entry = () => menuItems('chat-header', { acc: ACC, chat: chat({ jid: tg }) }, s).find((i) => i.label.startsWith('Disappearing messages'))!.label;
        const all = ['Off', '5 minutes', '1 hour', '8 hours', '1 day', '1 week', '4 weeks'];
        expect(menu().map((i) => i.label)).toEqual(all);
        // Five minutes asked for; the network's shortest is a day, and the gateway says so.
        menu()[1]!.run();
        expect(ephemeral(s).timer(ACC, tg)).toBe(300);
        transport.answer('ephemeral', 'set_timer', '');
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: tg, seconds: 86_400, by: tg });
        await flush();
        expect(entry()).toBe('Disappearing messages: 1 day');
        expect(menu().filter((i) => i.checked).map((i) => i.label)).toEqual(['1 day']);
        // Four weeks asked for, its month answered: a length we do not offer by ourselves.
        menu()[6]!.run();
        transport.answer('ephemeral', 'set_timer', '');
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: tg, seconds: MONTH, by: tg });
        await flush();
        expect(entry()).toBe('Disappearing messages: 1 month');
        expect(menu().map((i) => i.label)).toEqual([...all, '1 month']);
        expect(menu().filter((i) => i.checked).map((i) => i.label)).toEqual(['1 month']);
        expect(serviceText(row(9, { jid: tg, content: { type: 'ephemeral_timer', seconds: MONTH, by: tg } }), 'Mari', false)).toBe(
            'Mari set messages to disappear after 1 month',
        );
    });
});

describe('a room\'s timer (the 2026-10-27 final audit, H2)', () => {
    const ROOM_CHAT = `${ROOM}?join`;
    const room = () => chat({ jid: ROOM, groupchat: true });
    const offered = (s: Store) => menuItems('chat-header', { acc: ACC, chat: room() }, s).find((i) => i.label.startsWith('Disappearing messages'));

    it('is asked by the room\'s chat id, with our role, and offered to a moderator, Off included', async () => {
        const { transport, store: s } = await store();
        ephemeral(s).ensure(ACC, timerJid(room()));
        expect(transport.calls('ephemeral', 'get_timer')[0]![0]).toEqual({ acc: ACC, jid: ROOM_CHAT });
        expect(transport.calls('muc', 'my_role')[0]![0]).toEqual({ acc: ACC, jid: ROOM });
        transport.answer('ephemeral', 'get_timer', 3600);
        transport.answer('muc', 'my_role', 'moderator');
        transport.answer('muc', 'my_affiliation', 'member');
        await flush();
        expect(ephemeral(s).moderates(ACC, ROOM_CHAT)).toBe(true);
        expect(offered(s)?.label).toBe('Disappearing messages: 1 hour');
        offered(s)!.run();
        const spec = s.ui.state.menu!;
        expect(spec.subtitle).toMatch(/Moderators only/);
        expect(spec.items[0]!.label).toBe('Off');
        spec.items[0]!.run();
        expect(transport.calls('ephemeral', 'set_timer')[0]![0]).toEqual({ acc: ACC, jid: ROOM_CHAT, seconds: 0 });
    });

    it('an owner or admin moderates too; a plain participant is offered nothing', async () => {
        const { transport, store: s } = await store();
        ephemeral(s).ensure(ACC, ROOM_CHAT);
        transport.answer('ephemeral', 'get_timer', 60);
        transport.answer('muc', 'my_role', 'participant');
        transport.answer('muc', 'my_affiliation', 'member');
        await flush();
        expect(ephemeral(s).moderates(ACC, ROOM_CHAT)).toBe(false);
        expect(offered(s)).toBeUndefined();
        const { transport: t2, store: s2 } = await store();
        ephemeral(s2).ensure(ACC, ROOM_CHAT);
        t2.answer('ephemeral', 'get_timer', 0);
        t2.answer('muc', 'my_role', 'participant');
        t2.answer('muc', 'my_affiliation', 'admin');
        await flush();
        expect(ephemeral(s2).moderates(ACC, ROOM_CHAT)).toBe(true);
    });

    it('follows our role as it changes during the session: made a moderator, then no longer (the delta audit of 2026-10-27, finding 11)', async () => {
        const { transport, store: s } = await store();
        ephemeral(s).ensure(ACC, ROOM_CHAT);
        transport.answer('ephemeral', 'get_timer', 0);
        transport.answer('muc', 'my_role', 'participant');
        transport.answer('muc', 'my_affiliation', 'member');
        await flush();
        expect(offered(s)).toBeUndefined();
        // the room's presence says our role changed: asked again, once for the burst
        vi.useFakeTimers();
        try {
            for (let i = 0; i < 50; i++) transport.event('muc', 'PeopleChanged', { acc: ACC, jid: ROOM });
            expect(transport.calls('muc', 'my_role')).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(300);
        } finally {
            vi.useRealTimers();
        }
        expect(transport.calls('muc', 'my_role')).toHaveLength(2);
        transport.answer('muc', 'my_role', 'moderator');
        transport.answer('muc', 'my_affiliation', 'member');
        await flush();
        expect(ephemeral(s).moderates(ACC, ROOM_CHAT)).toBe(true);
        expect(offered(s)).toBeDefined();
        // and taken again
        transport.event('muc', '<AffiliationChanged>', { acc: ACC, jid: ROOM, affiliation: 'none' });
        transport.answer('muc', 'my_role', 'participant');
        transport.answer('muc', 'my_affiliation', 'none');
        await flush();
        expect(ephemeral(s).moderates(ACC, ROOM_CHAT)).toBe(false);
        expect(offered(s)).toBeUndefined();
        // a room never asked about is not asked now
        transport.event('muc', 'PeopleChanged', { acc: ACC, jid: 'elsewhere@conference.another.im' });
        expect(transport.calls('muc', 'my_role')).toHaveLength(3);
    });

    it('a room, a PM and a 1:1 chat with the room\'s address are three timers', async () => {
        const { transport, store: s } = await store();
        ephemeral(s);
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: `${ROOM}/reed`, seconds: 300, by: `${ROOM}/reed` });
        transport.event('ephemeral', 'TimerChanged', { acc: ACC, jid: ROOM_CHAT, seconds: 3600, by: `${ROOM}/bob` });
        await flush();
        expect(ephemeral(s).timer(ACC, `${ROOM}/reed`)).toBe(300);
        expect(ephemeral(s).timer(ACC, `${ROOM}/carol`)).toBe(0);
        expect(ephemeral(s).timer(ACC, ROOM_CHAT)).toBe(3600);
        expect(ephemeral(s).timer(ACC, ROOM)).toBe(0);
        expect(timerJid(chat({ jid: `${ROOM}/reed` }))).toBe(`${ROOM}/reed`);
        expect(timerJid(chat({ jid: MIRA }))).toBe(MIRA);
    });

    it('the notice names the occupant who set it, not the room', () => {
        const m = row(12, { from_jid: '', content: { type: 'ephemeral_timer', seconds: 3600, by: `${ROOM}/bob` } });
        const name = (bare: string) => `contact:${bare}`;
        const r = { ...room(), name: 'Pond' };
        expect(serviceActor(m, r, name)).toBe('bob');
        expect(serviceText(m, serviceActor(m, r, name), false)).toBe('bob set messages to disappear after 1 hour');
        const byRoom = row(13, { from_jid: '', content: { type: 'ephemeral_timer', seconds: 0, by: ROOM } });
        expect(serviceActor(byRoom, r, name)).toBe('Pond');
        expect(serviceActor(row(14, { content: { type: 'ephemeral_timer', seconds: 60, by: MIRA } }), chat({ jid: MIRA }), name)).toBe('mira');
        expect(serviceActor(row(15, { content: { type: 'ephemeral_timer', seconds: 60, by: 'reed@example.net' } }), chat({ jid: MIRA }), name)).toBe('contact:reed@example.net');
    });
});

describe('the notice row', () => {
    const notice = (seconds: number, by: string, outgoing = false) =>
        row(10, { is_outgoing: outgoing, content: { type: 'ephemeral_timer', seconds, by } });

    it('is a service line in our words', () => {
        expect(isService(notice(86_400, MIRA))).toBe(true);
        expect(serviceText(notice(86_400, MIRA), 'Mira', false)).toBe('Mira set messages to disappear after 1 day');
        expect(serviceText(notice(300, ACC, true), '', true)).toBe('You set messages to disappear after 5 minutes');
        expect(serviceText(notice(0, MIRA), 'Mira', false)).toBe('Mira turned off disappearing messages');
        expect(serviceText(notice(0, 'me', true), '', false)).toBe('You turned off disappearing messages');
        // libtacky 1.1.9 says `own` when another device of ours set it.
        expect(serviceText(row(11, { content: { type: 'ephemeral_timer', seconds: 3600, by: ACC, own: true } }), 'ann', false)).toBe(
            'You set messages to disappear after 1 hour',
        );
    });
});

describe('a disappearing row', () => {
    it('a received one before it is read shows the chat timer it came with', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row(1, { ttl: 86_400 });
        document.body.appendChild(el);
        await el.updateComplete;
        const mark = el.shadowRoot!.querySelector('.meta .ttl')!;
        expect(mark.getAttribute('title')).toBe('Disappearing messages: 1 day');
        // Signal's pie, whole until the count starts; no words in the line.
        expect(mark.textContent!.trim()).toBe('');
        expect(mark.querySelector<SVGElement>('svg.ttl-pie')!.dataset.left).toBe('1.00');
    });

    it('shows its time left and no Telegram timer', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row(1, { expires_at: (Date.now() + 5 * 60_000) * 1000 });
        document.body.appendChild(el);
        await el.updateComplete;
        const mark = el.shadowRoot!.querySelector('.meta .ttl')!;
        expect(mark.getAttribute('title')).toMatch(/^Disappearing message · [45]:\d\d$/);
        expect(mark.textContent!.trim()).toBe('');
        // Its whole life unknown (no ttl): the pie stays whole.
        expect(mark.querySelector<SVGElement>('svg.ttl-pie')!.dataset.left).toBe('1.00');
    });

    it('reads “Message disappeared” when its end is a retraction (preserve_history on, libtacky 1.1.10), its history kept', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, MIRA, false);
        const at = (Date.now() + 1000) * 1000;
        transport.answer('message', 'history', [row(100), row(200, { ttl: 300, expires_at: at })] as unknown as JsonValue);
        await done;
        transport.event('message', 'Retracted', { acc: ACC, jid: MIRA, timestamp: 200 });
        transport.event('message', 'Retracted', { acc: ACC, jid: MIRA, timestamp: 100 });
        await flush();
        const [plain, gone] = history.state.messages;
        expect(gone).toMatchObject({ retracted: true, has_history: true, ttl: 300, expires_at: at });
        expect(retractedWords(gone!)).toBe('Message disappeared');
        expect(retractedWords(plain!)).toBe('Message retracted');
        expect(messagePreview(gone!, false)).toBe('Message disappeared');
        // A Telegram secret chat's self-destructed row: its timer alone.
        expect(retractedWords({ ttl: 30 })).toBe('Message disappeared');
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = gone!;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body.retracted')!.textContent).toBe('Message disappeared');
        expect(el.shadowRoot!.querySelector('.meta .ttl')).toBeNull();
        // Its edit history names its end as disappeared.
        expect(revisionText({ kind: 'retract', body: '', attachments: [] }, true)).toBe('Message disappeared');
        expect(revisionLabel({ kind: 'retract' }, false, true)).toBe('Disappeared');
        expect(revisionText({ kind: 'retract', body: '', attachments: [] })).toBe('Message retracted');
    });

    it('goes when libtacky says its time is up, named by its id', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, MIRA, false);
        transport.answer('message', 'history', [row(100), row(200), row(300, { server_id: '', own_id: 'mine-300', is_outgoing: true })] as unknown as JsonValue);
        await done;
        transport.event('message', 'Expired', { acc: ACC, jid: MIRA, id: 's-200' });
        await flush();
        expect(history.state.messages.map((m) => m.timestamp)).toEqual([100, 300]);
        transport.event('message', 'Expired', { acc: ACC, jid: MIRA, id: 'mine-300' });
        await flush();
        expect(history.state.messages.map((m) => m.timestamp)).toEqual([100]);
        // Named by its stamp, as libtacky's <Expired> names it.
        transport.event('message', 'New', { acc: ACC, jid: MIRA, message: row(400) as unknown as JsonValue });
        await flush();
        transport.event('message', 'Expired', { acc: ACC, jid: MIRA, timestamp: 400 });
        await flush();
        expect(history.state.messages.map((m) => m.timestamp)).toEqual([100]);
        // Another chat's expiry is not this window's.
        transport.event('message', 'Expired', { acc: ACC, jid: 'reed@example.net', id: 's-100' });
        await flush();
        expect(history.state.messages.map((m) => m.timestamp)).toEqual([100]);
    });
});
