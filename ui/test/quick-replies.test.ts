// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import { drafts } from '../src/state/drafts.js';
import { ownOffer, respondingRow } from '../src/state/quick-responses.js';
import {
    QUICK_MAX,
    actionsOf,
    addLabel,
    cleanLabel,
    pressedLine,
    quickChat,
    quickReplies,
    quickSendArgs,
} from '../src/state/quick-replies.js';
import { Store } from '../src/state/store.js';
import { openAttachMenu } from '../src/views/attach-menu.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/quick-reply-sheet.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimQuickReplySheet } from '../src/views/quick-reply-sheet.js';
import { waitUntil } from './timing.js';

/*
 * XEP-0439's sending side (state/quick-replies.ts, views/quick-reply-sheet.ts):
 * the attach menu's Quick replies, the sheet adding chips and buttons to the
 * composer's words, `message send` with `responses`/`actions`, our own row
 * drawing them disabled, and a reader's press (`message <ActionSelected>`)
 * as one line under it; and the reading side's rule that chips go once we
 * answered, whoever offered them.
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

function msg(over: Partial<Message>): Message {
    return {
        timestamp: 1000,
        from_jid: PAVEL,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

const YES_NO = [
    { id: 'a1', label: 'Yes' },
    { id: 'a2', label: 'No' },
];
const WORDS = {
    one: (name: string, label: string) => `${name} pressed ${label}`,
    many: (list: string) => `Pressed: ${list}`,
};

async function rig() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, acc: store.state.activeAccount, frames };
}

describe('labels, ids and the send arguments', () => {
    it('cleans a label and keeps each once, at most eight', () => {
        expect(cleanLabel('  Yes\n please\u0007 ')).toBe('Yes please');
        expect([...cleanLabel('x'.repeat(100))]).toHaveLength(64);
        expect(addLabel(['Yes'], ' yes ')).toEqual(['Yes']);
        expect(addLabel(['Yes'], '')).toEqual(['Yes']);
        expect(addLabel(['Yes'], 'No')).toEqual(['Yes', 'No']);
        const full = Array.from({ length: QUICK_MAX }, (_, i) => `o${i}`);
        expect(addLabel(full, 'one more')).toEqual(full);
    });

    it('makes the actions\' ids and the message send arguments', () => {
        expect(actionsOf(['Yes', 'No'])).toEqual(YES_NO);
        expect(quickSendArgs(ACC, PAVEL, 'Lunch?', ['Yes', 'No'], [])).toEqual({ acc: ACC, chat: PAVEL, body: 'Lunch?', responses: ['Yes', 'No'] });
        expect(quickSendArgs(ACC, PAVEL, 'Merge?', [], ['Yes', 'No'], 'r9')).toEqual({ acc: ACC, chat: PAVEL, body: 'Merge?', reply_to_id: 'r9', actions: YES_NO });
    });

    it('offers buttons to a plain chat, not a room, a secret or a Matrix chat', () => {
        const chat = { jid: PAVEL } as ChatEntry;
        expect(quickChat(chat)).toBe(true);
        expect(quickChat({ ...chat, groupchat: true })).toBe(false);
        expect(quickChat({ ...chat, kind: 'mtproto' } as ChatEntry)).toBe(false);
        expect(quickChat({ ...chat, matrix: { encrypted: true, trust: 'unverified' } } as ChatEntry)).toBe(false);
        expect(quickChat({ ...chat, jid: 'bob%matrix.org@matrix.another.im', matrix: { encrypted: false, trust: 'none', gateway: true } } as ChatEntry)).toBe(false);
        expect(quickChat({ ...chat, matrix: { encrypted: false, trust: 'none' } } as ChatEntry)).toBe(true);
    });
});

describe('the attach menu', () => {
    it('has Quick replies last, opening the sheet, and none once sending them is off', async () => {
        const { store, backend, acc } = await rig();
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        quickReplies(store).canSend = false;
        openAttachMenu(store, acc, chat, { x: 0, y: 0 }, () => undefined);
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Quick replies');
        quickReplies(store).canSend = true;
        openAttachMenu(store, acc, chat, { x: 0, y: 0 }, () => undefined);
        const item = store.ui.state.menu!.items.find((i) => i.label === 'Quick replies')!;
        expect(store.ui.state.menu!.items.at(-1)).toBe(item);
        item.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'quick-reply', props: { acc, jid: PAVEL } });
        await backend.stop();
    });
});

describe('the sheet', () => {
    async function sheet() {
        const r = await rig();
        await r.store.openChat(PAVEL);
        drafts(r.store).setText(r.acc, PAVEL, 'Lunch at noon?');
        const el = document.createElement('aim-quick-reply-sheet') as AimQuickReplySheet;
        el.store = r.store;
        el.acc = r.acc;
        el.jid = PAVEL;
        document.body.appendChild(el);
        await el.updateComplete;
        const $ = <T extends Element>(sel: string) => el.shadowRoot!.querySelector<T>(sel)!;
        const add = async (part: 'responses' | 'actions', label: string) => {
            const input = $<HTMLInputElement>(`.${part} input.new`);
            input.value = label;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
            $<HTMLButtonElement>(`.${part} button.add`).click();
            await el.updateComplete;
        };
        return { ...r, el, $, add };
    }

    it('shows the composer\'s words and sends them with the chips and buttons, emptying the draft', async () => {
        const { backend, store, acc, el, $, add, frames } = await sheet();
        expect($<HTMLTextAreaElement>('textarea').value).toBe('Lunch at noon?');
        const send = $<HTMLButtonElement>('button.send');
        expect(send.disabled).toBe(true);
        await add('responses', 'Yes');
        await add('responses', 'Later');
        await add('actions', 'Book a table');
        expect([...el.shadowRoot!.querySelectorAll('.responses .item .label')].map((l) => l.textContent)).toEqual(['Yes', 'Later']);
        expect([...el.shadowRoot!.querySelectorAll('.actions .item .label')].map((l) => l.textContent)).toEqual(['Book a table']);
        // A chip taken off again.
        el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.responses .item button.remove')[1]!.click();
        await el.updateComplete;
        expect(send.disabled).toBe(false);
        const closed = vi.fn();
        el.addEventListener('close', closed);
        send.click();
        await waitUntil(() => closed.mock.calls.length > 0);
        expect(frames('message', 'send').at(-1)).toEqual({
            acc,
            chat: PAVEL,
            body: 'Lunch at noon?',
            responses: ['Yes'],
            actions: [{ id: 'a1', label: 'Book a table' }],
        });
        expect(drafts(store).get(acc, PAVEL).text).toBe('');
        // The mock keeps them on our row, as libtacky 1.3.0 does.
        await waitUntil(() => store.state.messages.some((m) => m.is_outgoing && m.actions?.length));
        const row = store.state.messages.find((m) => m.is_outgoing && m.actions?.length)!;
        expect(row.responses).toEqual([{ value: 'Yes', label: 'Yes' }]);
        await backend.stop();
    });

    it('asks before sending while not connected, as every other send does', async () => {
        const { backend, store, acc, el, $, add, frames } = await sheet();
        await add('responses', 'Yes');
        store.state.connState = { ...store.state.connState, [acc]: 'connecting' };
        const ask = vi.spyOn(store.ui, 'confirmOption').mockResolvedValueOnce(null);
        $<HTMLButtonElement>('button.send').click();
        await waitUntil(() => ask.mock.calls.length === 1);
        await el.updateComplete;
        expect(ask.mock.calls[0]![0]).toMatchObject({ title: 'Not connected' });
        expect(frames('message', 'send')).toEqual([]);
        expect($<HTMLButtonElement>('button.send').disabled).toBe(false);
        // Send anyway: it goes.
        ask.mockResolvedValueOnce({ checked: false });
        const closed = vi.fn();
        el.addEventListener('close', closed);
        $<HTMLButtonElement>('button.send').click();
        await waitUntil(() => closed.mock.calls.length > 0);
        expect(frames('message', 'send')).toHaveLength(1);
        await backend.stop();
    });

    it('writes typed words into the draft and sends nothing without words', async () => {
        const { backend, store, acc, el, $, add, frames } = await sheet();
        const ta = $<HTMLTextAreaElement>('textarea');
        ta.value = '';
        ta.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(drafts(store).get(acc, PAVEL).text).toBe('');
        await add('actions', 'Go');
        expect($<HTMLButtonElement>('button.send').disabled).toBe(true);
        ta.value = 'Ready?';
        ta.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(drafts(store).get(acc, PAVEL).text).toBe('Ready?');
        expect($<HTMLButtonElement>('button.send').disabled).toBe(false);
        expect(frames('message', 'send')).toHaveLength(0);
        await backend.stop();
    });

    it('sends a label typed and not added yet with the rest', async () => {
        const { backend, el, $, frames } = await sheet();
        const input = $<HTMLInputElement>('.responses input.new');
        input.value = 'Sure';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect($<HTMLButtonElement>('button.send').disabled).toBe(false);
        $<HTMLButtonElement>('button.send').click();
        await waitUntil(() => frames('message', 'send').length > 0);
        expect(frames('message', 'send')[0]).toMatchObject({ body: 'Lunch at noon?', responses: ['Sure'] });
        await backend.stop();
    });

    it('stops adding at eight', async () => {
        const { backend, el, $, add } = await sheet();
        for (let i = 0; i < QUICK_MAX + 2; i++) await add('actions', `B${i}`);
        expect(el.shadowRoot!.querySelectorAll('.actions .item')).toHaveLength(QUICK_MAX);
        expect($<HTMLInputElement>('.actions input.new').disabled).toBe(true);
        await backend.stop();
    });

    it('says a refusal in its words and stays open', async () => {
        const { backend, store, el, $, add } = await sheet();
        vi.spyOn(store.api.wire.message, 'send').mockRejectedValue(new Error('no buttons here'));
        await add('responses', 'Yes');
        $<HTMLButtonElement>('button.send').click();
        await waitUntil(() => !!el.shadowRoot!.querySelector('.error'));
        expect($('.error').textContent).toContain('no buttons here');
        expect(drafts(store).get(store.state.activeAccount, PAVEL).text).toBe('Lunch at noon?');
        await backend.stop();
    });
});

describe('our own row', () => {
    async function draw(m: Message, pressed = ''): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.avatarAcc = ACC;
        el.pressed = pressed;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('draws its buttons and chips disabled, with who pressed under them', async () => {
        const m = msg({ is_outgoing: true, from_jid: ACC, actions: YES_NO, responses: [{ value: 'Later', label: 'Later' }] });
        expect(ownOffer(m).actions).toEqual(YES_NO);
        expect(ownOffer({ ...m, retracted: true }).actions).toEqual([]);
        const el = await draw(m, 'Pavel pressed Yes');
        const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick-actions.own button')];
        expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Yes', 'No', 'Later']);
        expect(buttons.every((b) => b.disabled)).toBe(true);
        const asked = vi.fn();
        el.addEventListener('quick-action', asked);
        buttons[0]!.click();
        expect(asked).not.toHaveBeenCalled();
        expect(el.shadowRoot!.querySelector('.quick-pressed')!.textContent).toBe('Pavel pressed Yes');
    });

    it('says who pressed: the peer in a 1:1 chat, each button\'s count in a room', () => {
        const m = { actions: YES_NO };
        expect(pressedLine(new Map(), m, false, 'Pavel', WORDS)).toBe('');
        expect(pressedLine(new Map([[PAVEL, 'a2']]), m, false, 'Pavel', WORDS)).toBe('Pavel pressed No');
        // A press naming no button of the row is not shown.
        expect(pressedLine(new Map([[PAVEL, 'zz']]), m, false, 'Pavel', WORDS)).toBe('');
        const room = new Map([
            [`${ROOM}/a`, 'a2'],
            [`${ROOM}/b`, 'a1'],
            [`${ROOM}/c`, 'a2'],
        ]);
        expect(pressedLine(room, m, true, '', WORDS)).toBe('Pressed: Yes 1 · No 2');
    });

    it('hears message <ActionSelected>: one press per sender, the latest', async () => {
        const { backend, store, acc } = await rig();
        await store.openChat(PAVEL);
        const q = quickReplies(store);
        const told = vi.fn();
        q.subscribe(told);
        await store.api.wire.message.send<number>(quickSendArgs(acc, PAVEL, 'Merge?', [], ['Yes', 'No']));
        await waitUntil(() => store.state.messages.some((m) => m.is_outgoing && m.actions?.length));
        const key = keyOf(store.state.messages.find((m) => m.is_outgoing && m.actions?.length));
        backend.notify('mock', 'actionSelected', { chat: PAVEL, id: 'a2' });
        await waitUntil(() => told.mock.calls.length > 0);
        expect([...q.presses(acc, PAVEL, key).entries()]).toEqual([[PAVEL, 'a2']]);
        backend.notify('mock', 'actionSelected', { chat: PAVEL, id: 'a1' });
        await waitUntil(() => told.mock.calls.length > 1);
        expect([...q.presses(acc, PAVEL, key).entries()]).toEqual([[PAVEL, 'a1']]);
        await backend.stop();
    });
});

describe('the chat page', () => {
    it('draws "Pavel pressed No" under our row once he pressed it', async () => {
        const { backend, store, acc } = await rig();
        await store.openChat(PAVEL);
        await store.api.wire.message.send<number>(quickSendArgs(acc, PAVEL, 'Merge?', [], ['Yes', 'No']));
        await waitUntil(() => store.state.messages.some((m) => m.is_outgoing && m.actions?.length));
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = acc;
        view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        view.messages = store.state.messages;
        document.body.appendChild(view);
        await view.updateComplete;
        backend.notify('mock', 'actionSelected', { chat: PAVEL, id: 'a2' });
        const own = () =>
            [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')].find((r) => r.message?.is_outgoing && r.message.actions?.length);
        await waitUntil(() => !!own()?.pressed);
        const name = view.chat!.name || PAVEL;
        expect(own()!.pressed).toBe(`${name} pressed No`);
        await own()!.updateComplete;
        expect(own()!.shadowRoot!.querySelector('.quick-pressed')!.textContent).toBe(`${name} pressed No`);
        await backend.stop();
    });
});

describe('which message\'s responses are live', () => {
    const SIZES = [
        { value: 'Small', label: 'Small' },
        { value: 'Large', label: 'Large' },
    ];

    it('makes a contact\'s live as a bot\'s, for the newest received message only', () => {
        const contact = msg({ timestamp: 2, from_jid: 'mira@example.org', responses: SIZES });
        expect(respondingRow([msg({ timestamp: 1 }), contact])?.responses).toEqual(SIZES);
        expect(respondingRow([contact, msg({ timestamp: 3, from_jid: 'mira@example.org', content: { type: 'text', body: 'or?' } })])).toBeNull();
    });

    it('takes them away once we answered, by a chip or by typing', () => {
        const offer = msg({ timestamp: 2, responses: SIZES });
        expect(respondingRow([offer, msg({ timestamp: 3, is_outgoing: true, content: { type: 'text', body: 'Small' } })])).toBeNull();
        expect(respondingRow([offer, msg({ timestamp: 3, is_outgoing: true, content: { type: 'text', body: 'Something else' } })])).toBeNull();
        // A row of ours with nothing in it (a call's line) is no answer.
        expect(respondingRow([offer, msg({ timestamp: 3, is_outgoing: true, content: { type: 'call' } })])?.responses).toEqual(SIZES);
        // A retracted answer gives them back.
        expect(respondingRow([offer, msg({ timestamp: 3, is_outgoing: true, retracted: true })])?.responses).toEqual(SIZES);
    });
});
