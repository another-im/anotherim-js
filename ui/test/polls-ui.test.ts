// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { BackendError } from '../src/protocol/backend.js';
import { POLL_ROOM } from '../src/protocol/mock/content.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { fromLocalInput, localInput } from '../src/state/local-input.js';
import { gatewayOf } from '../src/state/gateway-chat.js';
import { menuItems } from '../src/views/menus.js';
import { pollMenuItems } from '../src/views/poll-menu.js';
import { POLL_EMOJIS, draftOptions, pollProblem, pollSendArgs, pollsAllowed, type AimPollSheet, type PollDraft } from '../src/views/sheets/poll-sheet.js';
import '../src/views/sheets/poll-sheet.js';
import '../src/views/chat-actions.js';
import { calls, overlaysFor, reply, rig, sheetEl, shadow, type, until } from './views2-cov-helpers.js';

/*
 * Polls in the app (urn:fluux:poll:0, Fluux Messenger as the reference): the
 * poll sheet's checks and the `polls send` it makes, the sheet driven as a
 * person does, where Poll is offered, the row menu's Close poll and Results,
 * and `polls <Updated>` redrawing the row in place.
 */

const PAVEL = 'pavel@another.im';
const ACC = 'ann@another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

const draft = (over: Partial<PollDraft> = {}): PollDraft => ({ question: 'Lunch?', description: '', options: ['Pizza', 'Ramen'], multiple: false, hide: false, deadline: '', ...over });

describe('the poll sheet\'s checks', () => {
    const now = new Date(2026, 10, 18, 12, 0).getTime() * 1000;

    it('says what is wrong in words, one thing at a time', () => {
        expect(pollProblem(draft(), now)).toBe('');
        expect(pollProblem(draft({ question: '  ' }), now)).toBe('Write a question.');
        expect(pollProblem(draft({ question: 'x'.repeat(301) }), now)).toBe('The question is too long: 300 characters at most.');
        expect(pollProblem(draft({ options: ['Pizza', '  ', ''] }), now)).toBe('Give at least two options.');
        expect(pollProblem(draft({ options: ['a', 'x'.repeat(101)] }), now)).toBe('An option is too long: 100 characters at most.');
        expect(pollProblem(draft({ options: Array.from({ length: 21 }, (_, i) => `o${i}`) }), now)).toBe('20 options at most.');
        expect(pollProblem(draft({ description: 'd'.repeat(1025) }), now)).toBe('The description is too long: 1024 characters at most.');
        expect(pollProblem(draft({ deadline: 'soon' }), now)).toBe('Pick a valid end time.');
        expect(pollProblem(draft({ deadline: '2026-11-18T11:59' }), now)).toBe('The end time has passed.');
        expect(pollProblem(draft({ deadline: '2026-11-18T12:30' }), now)).toBe('');
    });

    it('leaves empty option fields out', () => {
        expect(draftOptions({ options: [' Pizza ', '', 'Ramen', '   '] })).toEqual(['Pizza', 'Ramen']);
    });

    it('sends only what was set: no emojis up to nine options, its own past nine', () => {
        expect(pollSendArgs(ACC, PAVEL, draft())).toEqual({ acc: ACC, jid: PAVEL, question: 'Lunch?', options: ['Pizza', 'Ramen'] });
        const all = pollSendArgs(ACC, POLL_ROOM, draft({ question: ' Q ', description: ' Why ', multiple: true, hide: true, deadline: '2026-11-19T09:00', options: ['a', '', 'b'] }));
        expect(all).toEqual({
            acc: ACC,
            jid: POLL_ROOM,
            question: 'Q',
            options: ['a', 'b'],
            description: 'Why',
            allow_multiple: true,
            hide_results: true,
            deadline: fromLocalInput('2026-11-19T09:00'),
        });
        const long = pollSendArgs(ACC, PAVEL, draft({ options: Array.from({ length: 12 }, (_, i) => `o${i}`) }));
        expect(long.emojis).toEqual(POLL_EMOJIS.slice(0, 12));
        expect(long.emojis![9]).toBe('\u{1F51F}');
    });

    it('has twenty emojis, all different', () => {
        expect(POLL_EMOJIS).toHaveLength(20);
        expect(new Set(POLL_EMOJIS).size).toBe(20);
    });
});

describe('the poll sheet', () => {
    async function open() {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('poll', { acc: r.acc, jid: PAVEL });
        const el = await sheetEl<AimPollSheet>(overlays, 'aim-poll-sheet');
        const root = await shadow(el);
        const redraw = () => (el as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        return { r, el, root, redraw };
    }

    it('starts with two options, adds up to twenty and removes down to two', async () => {
        const { r, root, redraw } = await open();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('New poll');
        expect(root.querySelectorAll('input.option')).toHaveLength(2);
        expect(root.querySelector('button.remove')).toBeNull();
        for (let i = 0; i < 18; i++) {
            root.querySelector<HTMLButtonElement>('button.add')!.click();
            await redraw();
        }
        expect(root.querySelectorAll('input.option')).toHaveLength(20);
        expect(root.querySelector('button.add')).toBeNull();
        expect([...root.querySelectorAll('.options .emoji')].map((e) => e.textContent)).toEqual([...POLL_EMOJIS]);
        for (let i = 0; i < 18; i++) {
            root.querySelector<HTMLButtonElement>('.options button.remove')!.click();
            await redraw();
        }
        expect(root.querySelectorAll('input.option')).toHaveLength(2);
        expect(root.querySelector('.options button.remove')).toBeNull();
        await r.stop();
    });

    it('Enter in an option goes to the next, and adds one after a filled last; it sends nothing', async () => {
        const { r, root, redraw } = await open();
        type(root.querySelectorAll('input.option')[0], 'Pizza');
        type(root.querySelectorAll('input.option')[1], 'Ramen');
        await redraw();
        root.querySelectorAll('input.option')[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await redraw();
        expect(root.querySelectorAll('input.option')).toHaveLength(3);
        expect(calls(r, 'polls', 'send')).toHaveLength(0);
        await r.stop();
    });

    it('says what is missing and sends nothing; filled, Send is polls send with the switches, and the sheet closes', async () => {
        const { r, root, redraw } = await open();
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await redraw();
        expect(root.querySelector('.error')!.textContent).toBe('Write a question.');
        type(root.querySelector('input.question'), 'Lunch?');
        await redraw();
        // Typing clears the line.
        expect(root.querySelector('.error')).toBeNull();
        type(root.querySelectorAll('input.option')[0], 'Pizza');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await redraw();
        expect(root.querySelector('.error')!.textContent).toBe('Give at least two options.');
        type(root.querySelectorAll('input.option')[1], 'Ramen');
        type(root.querySelector('input.description'), 'Today');
        root.querySelector<HTMLButtonElement>('button.switch.multiple')!.click();
        root.querySelector<HTMLButtonElement>('button.switch.hide')!.click();
        const end = localInput(Date.now() * 1000 + 3600_000_000);
        type(root.querySelector('input.deadline'), end);
        await redraw();
        expect(root.querySelector('button.switch.multiple')!.getAttribute('aria-checked')).toBe('true');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(calls(r, 'polls', 'send').map((c) => c.a)).toEqual([
            { acc: r.acc, jid: PAVEL, question: 'Lunch?', options: ['Pizza', 'Ramen'], description: 'Today', allow_multiple: true, hide_results: true, deadline: fromLocalInput(end) },
        ]);
        await r.stop();
    });

    it('keeps Send disabled while the poll cannot be sent, with no error before a try (issue #252 K64)', async () => {
        const { r, root, redraw } = await open();
        const send = () => root.querySelector<HTMLButtonElement>('button.send')!;
        expect(send().disabled).toBe(true);
        type(root.querySelector('input.question'), 'Lunch?');
        type(root.querySelectorAll('input.option')[0], 'Pizza');
        await redraw();
        expect(send().disabled).toBe(true);
        expect(root.querySelector('.error')).toBeNull();
        type(root.querySelectorAll('input.option')[1], 'Ramen');
        await redraw();
        expect(send().disabled).toBe(false);
        type(root.querySelector('input.question'), ' ');
        await redraw();
        expect(send().disabled).toBe(true);
        await r.stop();
    });

    it('a refusal is said in words and the sheet stays open', async () => {
        const { r, root, redraw } = await open();
        r.answer('polls', 'send', () => {
            throw new BackendError('polls', 'send', 'the room is closed');
        });
        type(root.querySelector('input.question'), 'Q');
        type(root.querySelectorAll('input.option')[0], 'a');
        type(root.querySelectorAll('input.option')[1], 'b');
        await redraw();
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => !!root.querySelector('.error'));
        expect(root.querySelector('.error')!.textContent).toBe('Could not send the poll: the room is closed');
        expect(r.store.ui.state.sheets.at(-1)!.kind).toBe('poll');
        await r.stop();
    });

    it('a cleared end sends none', async () => {
        const { r, root, redraw } = await open();
        type(root.querySelector('input.deadline'), localInput(Date.now() * 1000 + 3600_000_000));
        await redraw();
        root.querySelector<HTMLButtonElement>('button.clear-deadline')!.click();
        await redraw();
        expect(root.querySelector('button.clear-deadline')).toBeNull();
        expect((root.querySelector('input.deadline') as HTMLInputElement).value).toBe('');
        await r.stop();
    });
});

describe('where a poll may be started', () => {
    it('a 1:1 chat and a room, not a PM, a secret chat, a Matrix chat or a gateway\'s chat', async () => {
        const r = await rig();
        const pavel = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        const room = r.store.state.chats.find((c) => c.jid === POLL_ROOM)!;
        const tg = r.store.state.chats.find((c) => c.jid === TELEGRAM_PEER)!;
        expect(pollsAllowed(r.store, r.acc, pavel)).toBe(true);
        expect(pollsAllowed(r.store, r.acc, room)).toBe(true);
        expect(pollsAllowed(r.store, r.acc, { ...room, jid: `${POLL_ROOM}/reed`, groupchat: false, pm: true })).toBe(false);
        expect(pollsAllowed(r.store, r.acc, { ...pavel, kind: 'secret' })).toBe(false);
        expect(pollsAllowed(r.store, r.acc, { ...pavel, kind: 'mtproto' })).toBe(false);
        expect(pollsAllowed(r.store, r.acc, { ...pavel, matrix: { encrypted: true, trust: 'unverified' } })).toBe(false);
        // megolm/0: a row of an XMPP contact whose chat is not Megolm takes polls as any.
        expect(pollsAllowed(r.store, r.acc, { ...pavel, matrix: { encrypted: false, trust: 'none' } })).toBe(true);
        // Once the server's gateways are known (the attach menu opens long after).
        expect(await gatewayOf(r.store, r.acc, TELEGRAM_PEER)).not.toBeNull();
        expect(pollsAllowed(r.store, r.acc, tg)).toBe(false);
        await r.stop();
    });
});

describe('a poll\'s row menu', () => {
    const row = (over: Record<string, unknown> = {}, own = false): Message =>
        ({
            timestamp: 9,
            is_outgoing: own,
            content: { type: 'poll', poll: { id: 'P', question: 'Q', options: [], allow_multiple: false, hide_results: false, closed: false, results: false, total: 0, my_choices: [], votes: {}, ...over } },
        }) as unknown as Message;

    it('Close poll for its creator; Results for another\'s in a room; nothing once it is over', () => {
        expect(pollMenuItems(row({}, true), true).map((i) => i.label)).toEqual(['Close poll']);
        expect(pollMenuItems(row({}, true), false).map((i) => i.label)).toEqual(['Close poll']);
        expect(pollMenuItems(row(), true).map((i) => i.label)).toEqual(['Results']);
        expect(pollMenuItems(row(), false)).toEqual([]);
        expect(pollMenuItems(row({ closed: true }, true), true)).toEqual([]);
        expect(pollMenuItems(row({ closes: 'P', id: '' }), true)).toEqual([]);
        expect(pollMenuItems(row({ id: '' }, true), true)).toEqual([]);
        expect(pollMenuItems(row({ deadline: 1 }), true)).toEqual([]);
        expect(pollMenuItems({ ...row({}, true), retracted: true }, true)).toEqual([]);
    });

    it('Results asks the creator (polls results); Close poll asks first, then polls close', async () => {
        const r = await rig();
        r.backend.notify('mock', 'polls', { jid: POLL_ROOM });
        await r.store.openChat(POLL_ROOM);
        await until(() => r.store.state.messages.filter((m) => m.content?.type === 'poll').length >= 4);
        const room = r.store.state.chats.find((c) => c.jid === POLL_ROOM)!;
        const reeds = r.store.state.messages.find((m) => m.content?.poll?.question === 'Release on Friday?')!;
        const items = menuItems('message', { acc: r.acc, chat: room, message: reeds }, r.store);
        expect(items.map((i) => i.label)).toContain('Results');
        expect(items.map((i) => i.label)).not.toContain('Close poll');
        items.find((i) => i.label === 'Results')!.run();
        await until(() => calls(r, 'polls', 'results').length === 1);
        expect(calls(r, 'polls', 'results')[0]!.a).toEqual({ acc: r.acc, jid: POLL_ROOM, id: reeds.content!.poll!.id });

        const ts = await r.store.api.wire.polls.send({ acc: r.acc, jid: POLL_ROOM, question: 'Ours?', options: ['a', 'b'] });
        await until(() => r.store.state.messages.some((m) => m.timestamp === ts));
        const ours = r.store.state.messages.find((m) => m.timestamp === ts)!;
        const mine = menuItems('message', { acc: r.acc, chat: room, message: ours }, r.store);
        expect(mine.map((i) => i.label)).toContain('Close poll');
        expect(mine.map((i) => i.label)).not.toContain('Results');
        mine.find((i) => i.label === 'Close poll')!.run();
        await until(() => r.store.ui.state.dialog?.type === 'confirm');
        reply(r.store, true);
        await until(() => calls(r, 'polls', 'close').length === 1);
        await until(() => r.store.state.messages.find((m) => m.timestamp === ts)?.content?.poll?.closed === true);
        expect(r.store.state.messages.some((m) => m.content?.poll?.closes === ours.content!.poll!.id)).toBe(true);
        await r.stop();
    });
});

describe('polls <Updated>', () => {
    it('redraws the row in place with the whole poll, voters by nick in a room', async () => {
        const r = await rig();
        r.backend.notify('mock', 'polls', { jid: POLL_ROOM });
        await r.store.openChat(POLL_ROOM);
        await until(() => r.store.state.messages.some((m) => m.content?.poll?.question === 'Release on Friday?'));
        const before = r.store.state.messages.find((m) => m.content?.poll?.question === 'Release on Friday?')!;
        expect(before.content!.poll!.options.map((o) => o.count)).toEqual([2, 0, 1]);
        r.backend.notify('mock', 'poll_vote', { jid: POLL_ROOM, id: before.content!.poll!.id, voter: 'lena', choices: [1] });
        await until(() => r.store.state.messages.find((m) => m.timestamp === before.timestamp)!.content!.poll!.total === 4);
        const after = r.store.state.messages.find((m) => m.timestamp === before.timestamp)!;
        expect(after.content!.poll!.options.map((o) => o.count)).toEqual([2, 1, 1]);
        expect(after.content!.poll!.options[1]!.voters).toEqual(['lena']);
        // The row stays where it was.
        expect(r.store.state.messages.indexOf(after)).toBe(r.store.state.messages.findIndex((m) => m.timestamp === before.timestamp));
        await r.stop();
    });

    it('a vote of ours in a room counts under our nick and comes back as ours', async () => {
        const r = await rig();
        r.backend.notify('mock', 'polls', { jid: POLL_ROOM });
        await r.store.openChat(POLL_ROOM);
        await until(() => r.store.state.messages.some((m) => m.content?.poll?.question === 'New room name?'));
        const p = r.store.state.messages.find((m) => m.content?.poll?.question === 'New room name?')!;
        await r.store.api.wire.polls.vote({ acc: r.acc, jid: POLL_ROOM, id: p.content!.poll!.id, choices: [0] });
        await until(() => (r.store.state.messages.find((m) => m.timestamp === p.timestamp)!.content!.poll!.my_choices ?? []).length === 1);
        const got = r.store.state.messages.find((m) => m.timestamp === p.timestamp)!.content!.poll!;
        expect(got.options[0]!.voters).toContain('ann');
        expect(got.total).toBe(4);
        await r.stop();
    });
});
