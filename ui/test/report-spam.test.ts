// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { blocking } from '../src/state/blocking.js';
import { subscriptionRequests } from '../src/state/requests.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { confirmBlock, isReportable, isStranger, reportIds } from '../src/views/quiet-actions.js';
import '../src/views/features.js';
import '../src/views/request-bar.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * Spam reports the XMPP way (XEP-0377, app 0.7.9; the user, 2026-10-27:
 * "keep only the XMPP-native, Conversations-style form"): no "Report
 * spam…" entry anywhere, but Block… and a contact request's Decline carry
 * Conversations' "Report this XMPP address for spamming" box, off, on a
 * server that announces urn:xmpp:reporting:1: Block… for anyone not yet
 * blocked, contact or not, as Conversations has it (the user, 2026-10-27),
 * never a room or a Telegram secret chat; Decline for a stranger. Ticked,
 * it is `blocking report` with reason spam and their latest messages' ids,
 * nothing else; unticked, a plain `blocking block`.
 */

const ACC = 'ann@another.im';
const SPAMMER = 'win-big@spam.example';
const FRIEND = 'mira@example.org';
const ROOM = 'pond@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        source: 'free',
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

function msg(n: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: n,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: SPAMMER,
        server_id: `stanza-${n}`,
        content: { type: 'text', body: 'Claim your prize' },
        ...over,
    };
}

/** A store whose server has XEP-0191, and XEP-0377 among its features (or not). */
async function seeded(reporting = true) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const b = blocking(store);
    b.ensure(ACC);
    await flush();
    transport.answer('blocking', 'supported', 1);
    await flush();
    transport.answer('blocking', 'list', []);
    await flush();
    transport.answer('caps', 'server_features', reporting ? ['urn:xmpp:blocking', 'urn:xmpp:reporting:1'] : ['urn:xmpp:blocking']);
    await flush();
    transport.sent = [];
    return { transport, store, b };
}

/** The store's state with these chats, roster and open chat. */
function world(store: Store, o: { chats?: ChatEntry[]; roster?: string[]; open?: string; messages?: Message[] }) {
    const real = Object.getOwnPropertyDescriptor(Store.prototype, 'state')!.get!;
    vi.spyOn(store, 'state', 'get').mockImplementation(() => ({
        ...real.call(store),
        activeAccount: ACC,
        chats: (o.chats ?? []).map((c) => ({ ...c, acc: ACC })),
        roster: (o.roster ?? []).map((jid) => ({ jid, name: '', subscription: 'both', groups: [] })) as never,
        openChat: o.open ?? '',
        messages: o.messages ?? [],
    }));
}

const labels = (items: { label: string }[]) => items.map((i) => i.label);

/** The confirm on screen: its box, if it has one. */
function dialog(store: Store) {
    const d = store.ui.state.dialog;
    if (!d || d.type !== 'confirm') throw new Error('no confirm');
    return d;
}

async function answerReport(transport: FakeTransport) {
    transport.answer('blocking', 'report', 'blocked');
    await flush();
    await flush();
}

describe('no separate Report spam… entry', () => {
    it('in a chat’s menus, contact info or a message’s menu', async () => {
        const { store } = await seeded();
        const c = chat({ jid: SPAMMER });
        world(store, { chats: [c] });
        for (const menu of ['chat-row', 'chat-header'] as const) {
            const l = labels(menuItems(menu, { acc: ACC, chat: c }, store));
            expect(l).toContain('Block…');
            expect(l.some((x) => /report/i.test(x))).toBe(false);
        }
        expect(labels(menuItems('contact-info', { acc: ACC, jid: SPAMMER, chat: c, kind: 'stranger', address: SPAMMER }, store)).some((x) => /report/i.test(x))).toBe(false);
        expect(labels(menuItems('message', { acc: ACC, chat: c, message: msg(5) }, store)).some((x) => /report/i.test(x))).toBe(false);
    });
});

describe('who is a stranger', () => {
    it('someone not in the roster, never a contact, a room or ourselves', async () => {
        const { store } = await seeded();
        world(store, { chats: [chat({ jid: SPAMMER }), chat({ jid: FRIEND, source: 'roster' }), chat({ jid: ROOM, groupchat: true, source: 'bookmarks' })], roster: [FRIEND, 'bo@example.org'] });
        expect(isStranger(store, ACC, SPAMMER)).toBe(true);
        expect(isStranger(store, ACC, 'new@example.net')).toBe(true);
        expect(isStranger(store, ACC, FRIEND)).toBe(false);
        expect(isStranger(store, ACC, 'bo@example.org')).toBe(false);
        expect(isStranger(store, ACC, ROOM)).toBe(false);
        expect(isStranger(store, ACC, ACC)).toBe(false);
    });

    it('the ids that go: their own received messages in the open chat, the latest ten', async () => {
        const { store } = await seeded();
        const messages = [
            ...Array.from({ length: 12 }, (_, i) => msg(i + 1)),
            msg(20, { is_outgoing: true }),
            msg(21, { content: { type: 'call' } } as never),
            msg(22, { server_id: undefined }),
            msg(23, { retracted: true }),
        ];
        world(store, { chats: [chat({ jid: SPAMMER })], open: SPAMMER, messages });
        expect(reportIds(store, ACC, SPAMMER)).toEqual(Array.from({ length: 10 }, (_, i) => `stanza-${i + 3}`));
        // Not open: none.
        expect(reportIds(store, ACC, 'other@spam.example')).toEqual([]);
    });
});

describe('Block…', () => {
    it('offers a stranger the box, off, in Conversations’ words', async () => {
        const { store } = await seeded();
        world(store, { chats: [chat({ jid: SPAMMER })] });
        void confirmBlock(store, ACC, SPAMMER, 'Win Big');
        await flush();
        const d = dialog(store);
        expect(d.title).toBe('Block Win Big?');
        expect(d.confirm).toBe('Block');
        expect(d.option).toMatchObject({ label: 'Report this XMPP address for spamming', on: false });
    });

    it('unticked, a plain block', async () => {
        const { store, transport } = await seeded();
        world(store, { chats: [chat({ jid: SPAMMER })], open: SPAMMER, messages: [msg(5)] });
        const done = confirmBlock(store, ACC, SPAMMER, 'Win Big');
        await flush();
        dialog(store).resolve(true);
        await done;
        expect(transport.calls('blocking', 'block')[0]![0]).toEqual({ acc: ACC, jid: [SPAMMER] });
        expect(transport.calls('blocking', 'report')).toHaveLength(0);
    });

    it('ticked, a spam report with their messages’ ids, no words and no opt-ins', async () => {
        const { store, transport, b } = await seeded();
        world(store, { chats: [chat({ jid: SPAMMER })], open: SPAMMER, messages: [msg(5), msg(6), msg(7, { is_outgoing: true })] });
        const done = confirmBlock(store, ACC, SPAMMER, 'Win Big');
        await flush();
        const d = dialog(store);
        d.option!.on = true;
        d.resolve(true);
        await flush();
        expect(transport.calls('blocking', 'report')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER, reason: 'spam', ids: ['stanza-5', 'stanza-6'] });
        expect(transport.calls('blocking', 'block')).toHaveLength(0);
        // The report blocks: the row reads blocked at once.
        expect(b.isBlocked(ACC, SPAMMER)).toBe(true);
        await answerReport(transport);
        await done;
        expect(store.ui.state.toast).toBe('Reported and blocked');
    });

    it('ticked from a chat that is not open: the report goes without ids', async () => {
        const { store, transport } = await seeded();
        world(store, { chats: [chat({ jid: SPAMMER })] });
        void confirmBlock(store, ACC, SPAMMER, 'Win Big');
        await flush();
        const d = dialog(store);
        d.option!.on = true;
        d.resolve(true);
        await flush();
        expect(transport.calls('blocking', 'report')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER, reason: 'spam' });
    });

    it('a refused report puts the row back and says why', async () => {
        const { store, transport, b } = await seeded();
        world(store, { chats: [chat({ jid: SPAMMER })] });
        const done = confirmBlock(store, ACC, SPAMMER, 'Win Big');
        await flush();
        const d = dialog(store);
        d.option!.on = true;
        d.resolve(true);
        await flush();
        transport.fail('blocking', 'report', 'not-allowed');
        await done;
        expect(b.isBlocked(ACC, SPAMMER)).toBe(false);
        expect(store.ui.state.toast).toMatch(/^Could not send the report/);
    });

    it('a contact gets the box too, as Conversations has it; ticked, a report', async () => {
        const { store, transport } = await seeded();
        world(store, { chats: [chat({ jid: FRIEND, source: 'roster' })], roster: [FRIEND], open: FRIEND, messages: [msg(5, { from_jid: FRIEND })] });
        void confirmBlock(store, ACC, FRIEND, 'Mira');
        await flush();
        const d = dialog(store);
        expect(d.option).toMatchObject({ label: 'Report this XMPP address for spamming', on: false });
        d.option!.on = true;
        d.resolve(true);
        await flush();
        expect(transport.calls('blocking', 'report')[0]![0]).toEqual({ acc: ACC, jid: FRIEND, reason: 'spam', ids: ['stanza-5'] });
    });

    it('who the box may report: anyone but ourselves, a room, a room occupant’s PM or a Telegram secret chat', async () => {
        const { store } = await seeded();
        const PM = `${ROOM}/troll`;
        world(store, {
            chats: [
                chat({ jid: SPAMMER }),
                chat({ jid: FRIEND, source: 'roster' }),
                chat({ jid: ROOM, groupchat: true, source: 'bookmarks' }),
                chat({ jid: PM, pm: true }),
                chat({ jid: 'tg-123@telegram.example.org', source: 'roster' }),
                chat({ jid: 'secret@telegram.example.org', kind: 'mtproto' }),
            ],
            roster: [FRIEND, 'tg-123@telegram.example.org'],
        });
        expect(isReportable(store, ACC, SPAMMER)).toBe(true);
        expect(isReportable(store, ACC, FRIEND)).toBe(true);
        expect(isReportable(store, ACC, 'new@example.net')).toBe(true);
        // A PM would block and report the whole room (Blocking keeps bare JIDs).
        expect(isReportable(store, ACC, PM)).toBe(false);
        expect(isReportable(store, ACC, 'tg-123@telegram.example.org')).toBe(true);
        expect(isReportable(store, ACC, ROOM)).toBe(false);
        expect(isReportable(store, ACC, 'secret@telegram.example.org')).toBe(false);
        expect(isReportable(store, ACC, ACC)).toBe(false);
        expect(isReportable(store, ACC, 'another.im')).toBe(false);
    });

    it('no box for someone already blocked, nor where the server announces no XEP-0377', async () => {
        const { store, b } = await seeded();
        world(store, { chats: [chat({ jid: FRIEND, source: 'roster' })], roster: [FRIEND] });
        b.block(ACC, FRIEND);
        void confirmBlock(store, ACC, FRIEND, 'Mira');
        await flush();
        expect(dialog(store).option).toBeUndefined();
        store.ui.state.dialog && dialog(store).resolve(false);

        const bare = await seeded(false);
        world(bare.store, { chats: [chat({ jid: FRIEND, source: 'roster' })], roster: [FRIEND] });
        void confirmBlock(bare.store, ACC, FRIEND, 'Mira');
        await flush();
        // Asked again (a no is not kept), and still no.
        bare.transport.answer('caps', 'server_features', ['urn:xmpp:blocking']);
        await flush();
        expect(dialog(bare.store).option).toBeUndefined();
    });
});

describe('a contact request', () => {
    async function bar(store: Store, transport: FakeTransport) {
        subscriptionRequests(store);
        transport.event('roster', 'Subscribe', { acc: ACC, jid: SPAMMER, type: 'subscribe', nick: 'Win Big', status: 'add me' });
        await flush();
        const el = document.createElement('aim-request-bar');
        el.store = store;
        el.acc = ACC;
        el.jid = SPAMMER;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('has Decline and Accept, no Report', async () => {
        const { store, transport } = await seeded();
        world(store, {});
        const el = await bar(store, transport);
        const r = el.shadowRoot!;
        expect(r.querySelector('button.report')).toBeNull();
        expect([...r.querySelectorAll('.buttons .btn')].map((x) => x.textContent!.trim())).toEqual(['Decline', 'Accept']);
    });

    it('a stranger’s Decline asks with the box, off; unticked it only declines', async () => {
        const { store, transport } = await seeded();
        world(store, {});
        const el = await bar(store, transport);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.decline')!.click();
        await flush();
        const d = dialog(store);
        expect(d.title).toBe('Decline Win Big?');
        expect(d.option).toMatchObject({ label: 'Report this XMPP address for spamming', on: false });
        d.resolve(true);
        await flush();
        expect(transport.calls('roster', 'deny')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER });
        expect(transport.calls('blocking', 'report')).toHaveLength(0);
        expect(subscriptionRequests(store).pending(ACC, SPAMMER)).toBe(false);
    });

    it('ticked, reports (which blocks), then declines', async () => {
        const { store, transport } = await seeded();
        world(store, {});
        const el = await bar(store, transport);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.decline')!.click();
        await flush();
        const d = dialog(store);
        d.option!.on = true;
        d.resolve(true);
        await flush();
        expect(transport.calls('blocking', 'report')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER, reason: 'spam' });
        await answerReport(transport);
        expect(transport.calls('roster', 'deny')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER });
    });

    it('cancel keeps the request', async () => {
        const { store, transport } = await seeded();
        world(store, {});
        const el = await bar(store, transport);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.decline')!.click();
        await flush();
        dialog(store).resolve(false);
        await flush();
        expect(transport.calls('roster', 'deny')).toHaveLength(0);
        expect(subscriptionRequests(store).pending(ACC, SPAMMER)).toBe(true);
    });

    it('without XEP-0377, Decline declines at once', async () => {
        const { store, transport } = await seeded(false);
        world(store, {});
        const el = await bar(store, transport);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.decline')!.click();
        await flush();
        transport.answer('caps', 'server_features', []);
        await flush();
        await flush();
        expect(store.ui.state.dialog).toBeNull();
        expect(transport.calls('roster', 'deny')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER });
    });
});
