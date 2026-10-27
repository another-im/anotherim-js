// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { blocking } from '../src/state/blocking.js';
import { subscriptionRequests } from '../src/state/requests.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/quiet-actions.js';
import '../src/views/report-spam.js';
import '../src/views/request-bar.js';
import type { AimReportSheet } from '../src/views/report-spam.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * "Report spam…" (XEP-0377, app 0.7.9): the entries beside Block… in the
 * chat's menus, contact info's More and an incoming message's menu, the
 * sheet (why, words, block, the two opt-ins) and what goes to libtacky's
 * `blocking report`, and the contact request bar's Report.
 */

const ACC = 'ann@another.im';
const SPAMMER = 'win-big@spam.example';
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

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 5,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: SPAMMER,
        server_id: 'stanza-5',
        content: { type: 'text', body: 'Claim your prize' },
        ...over,
    };
}

/** A store whose server has XEP-0191 (or not). */
async function seeded(supported = true) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const b = blocking(store);
    b.ensure(ACC);
    await flush();
    transport.answer('blocking', 'supported', supported ? 1 : 0);
    await flush();
    if (supported) {
        transport.answer('blocking', 'list', []);
        await flush();
    }
    transport.sent = [];
    return { transport, store, b };
}

const labels = (items: { label: string }[]) => items.map((i) => i.label);

async function sheet(store: Store, props: Partial<AimReportSheet> = {}): Promise<AimReportSheet> {
    const el = document.createElement('aim-report-sheet') as AimReportSheet;
    el.store = store;
    el.acc = ACC;
    el.jid = SPAMMER;
    el.name = 'Win Big';
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function click(el: AimReportSheet, sel: string) {
    el.shadowRoot!.querySelector<HTMLElement>(sel)!.click();
    return el.updateComplete;
}

async function answerReport(transport: FakeTransport) {
    transport.answer('blocking', 'report', 'reported');
    await flush();
    await flush();
}

describe('where Report spam… is offered', () => {
    it('beside Block… in a contact’s row and header menus, contact info and an incoming message', async () => {
        const { store } = await seeded();
        const c = chat({ jid: SPAMMER });
        for (const menu of ['chat-row', 'chat-header'] as const) {
            const l = labels(menuItems(menu, { acc: ACC, chat: c }, store));
            expect(l.indexOf('Report spam…')).toBe(l.indexOf('Block…') + 1);
        }
        expect(labels(menuItems('contact-info', { acc: ACC, jid: SPAMMER, chat: c, kind: 'stranger', address: SPAMMER }, store))).toContain('Report spam…');
        expect(labels(menuItems('message', { acc: ACC, chat: c, message: msg() }, store))).toContain('Report spam…');
    });

    it('not for our own message, a room, ourselves, or where the server has no blocking', async () => {
        const { store } = await seeded();
        const c = chat({ jid: SPAMMER });
        expect(labels(menuItems('message', { acc: ACC, chat: c, message: msg({ is_outgoing: true }) }, store))).not.toContain('Report spam…');
        // A call row or a notice of ours never came over the wire: nothing to report.
        expect(labels(menuItems('message', { acc: ACC, chat: c, message: msg({ content: { type: 'call' } } as never) }, store))).not.toContain('Report spam…');
        expect(labels(menuItems('chat-header', { acc: ACC, chat: chat({ jid: ROOM, groupchat: true }) }, store))).not.toContain('Report spam…');
        expect(labels(menuItems('contact-info', { acc: ACC, jid: ACC, chat: null, kind: 'self', address: ACC }, store))).not.toContain('Report spam…');
        const none = await seeded(false);
        expect(labels(menuItems('chat-header', { acc: ACC, chat: c }, none.store))).not.toContain('Report spam…');
    });

    it('from a message, the sheet carries its stanza id', async () => {
        const { store } = await seeded();
        const c = chat({ jid: SPAMMER, name: 'Win Big' });
        menuItems('message', { acc: ACC, chat: c, message: msg() }, store)
            .find((i) => i.label === 'Report spam…')!
            .run();
        const open = store.ui.state.sheets.at(-1)!;
        expect(open.kind).toBe('report-spam');
        expect(open.props).toMatchObject({ acc: ACC, jid: SPAMMER, name: 'Win Big', ids: ['stanza-5'] });
    });
});

describe('the sheet', () => {
    it('sends spam with nothing passed on by default, and keeps them blocked', async () => {
        const { store, transport, b } = await seeded();
        const el = await sheet(store);
        expect(el.shadowRoot!.querySelector('[data-group="report-reason"] [aria-checked="true"]')!.getAttribute('data-value')).toBe('spam');
        expect(el.shadowRoot!.querySelector('.switch.report-block')!.getAttribute('aria-checked')).toBe('true');
        expect(el.shadowRoot!.querySelector('.switch.report-origin')!.getAttribute('aria-checked')).toBe('false');
        expect(el.shadowRoot!.querySelector('.switch.report-third-party')!.getAttribute('aria-checked')).toBe('false');
        await click(el, 'button.send-report');
        expect(transport.calls('blocking', 'report')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER, reason: 'spam' });
        // Blocked at once, as the report blocks.
        expect(b.isBlocked(ACC, SPAMMER)).toBe(true);
        await answerReport(transport);
        expect(transport.calls('blocking', 'unblock')).toHaveLength(0);
        expect(store.ui.state.toast).toBe('Reported and blocked');
    });

    it('sends abuse with the words, the messages and both opt-ins; block off unblocks once reported', async () => {
        const { store, transport, b } = await seeded();
        const el = await sheet(store, { ids: ['stanza-5', 'stanza-6'] });
        expect(el.shadowRoot!.querySelector('.card.report .desc')!.textContent).toContain('with 2 messages');
        await click(el, '[data-group="report-reason"] [data-value="abuse"]');
        const area = el.shadowRoot!.querySelector<HTMLTextAreaElement>('#report-text')!;
        area.value = '  Threats in the second one  ';
        area.dispatchEvent(new Event('input'));
        await click(el, '.switch.report-block');
        await click(el, '.switch.report-origin');
        await click(el, '.switch.report-third-party');
        await click(el, 'button.send-report');
        expect(transport.calls('blocking', 'report')[0]![0]).toEqual({
            acc: ACC,
            jid: SPAMMER,
            reason: 'abuse',
            text: 'Threats in the second one',
            ids: ['stanza-5', 'stanza-6'],
            report_origin: true,
            third_party: true,
        });
        await answerReport(transport);
        expect(transport.calls('blocking', 'unblock')[0]![0]).toEqual({ acc: ACC, jid: [SPAMMER] });
        expect(b.isBlocked(ACC, SPAMMER)).toBe(false);
        expect(store.ui.state.toast).toBe('Reported');
    });

    it('a refused report stays open with why, and unblocks the optimistic row', async () => {
        const { store, transport, b } = await seeded();
        const el = await sheet(store);
        await click(el, 'button.send-report');
        transport.fail('blocking', 'report', 'not-allowed');
        await flush();
        await el.updateComplete;
        expect(b.isBlocked(ACC, SPAMMER)).toBe(false);
        expect(el.shadowRoot!.querySelector('.note.error')!.textContent).toMatch(/^Could not send the report/);
    });
});

describe('a contact request', () => {
    it('has Report beside Decline, which reports, blocks and declines', async () => {
        const { store, transport } = await seeded();
        const reqs = subscriptionRequests(store);
        transport.event('roster', 'Subscribe', { acc: ACC, jid: SPAMMER, type: 'subscribe', nick: 'Win Big', status: 'add me' });
        await flush();
        expect(reqs.pending(ACC, SPAMMER)).toBe(true);
        const bar = document.createElement('aim-request-bar');
        bar.store = store;
        bar.acc = ACC;
        bar.jid = SPAMMER;
        document.body.appendChild(bar);
        await bar.updateComplete;
        const report = bar.shadowRoot!.querySelector<HTMLButtonElement>('button.report')!;
        expect(report.textContent!.trim()).toBe('Report');
        report.click();
        const open = store.ui.state.sheets.at(-1)!;
        expect(open.kind).toBe('report-spam');
        expect(open.props).toMatchObject({ jid: SPAMMER, request: true });
        const el = await sheet(store, { request: true });
        await click(el, 'button.send-report');
        await answerReport(transport);
        expect(reqs.pending(ACC, SPAMMER)).toBe(false);
        expect(transport.calls('roster', 'deny')[0]![0]).toEqual({ acc: ACC, jid: SPAMMER });
    });
});
