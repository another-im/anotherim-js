// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { Message } from '../src/protocol/model.js';
import { forgetLocal, QUICK_PRESSED_KEY } from '../src/state/local-keys.js';
import { actionText, answerSender, chosenAction, keyboardRows, linkButtonUrl, pressAction, QuickPending, quickPending, QuickPressed, quickPressed, respondingRow, rowActions, rowResponses, selectAction, shownValue } from '../src/state/quick-responses.js';
import { RETRY_NOTICE, RETRY_REFUSED } from '../src/protocol/mock/content.js';
import { Store } from '../src/state/store.js';
import { webapps } from '../src/state/webapps.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { waitUntil } from './timing.js';

/*
 * XEP-0439 Quick Responses (libtacky 1.1.7, tackygram 0.3.8's bot
 * keyboards): actions as buttons under any received message, pressed with
 * `message select_action` (an encrypted row's label sent as a message);
 * responses as buttons in the bubble too, pressable on the chat's newest
 * received message only, each sent as a plain message; nothing over the
 * composer.
 */

afterEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    vi.restoreAllMocks();
});

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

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

const KEYBOARD = [
    { id: '55:WWVz', label: 'Yes' },
    { id: '55:Tm8', label: 'No' },
];
const SIZES = [
    { value: 'Small', label: 'Small' },
    { value: 'Large', label: 'Large one' },
];

describe('what a chip shows besides its label', () => {
    it('the value it sends when it says something else, nothing when they match', () => {
        expect(shownValue({ value: 'Small', label: 'Small' })).toBe('');
        expect(shownValue({ value: 'yes ', label: 'Yes' })).toBe('');
        expect(shownValue({ value: 'Large', label: 'Large one' })).toBe('Large');
        expect(shownValue({ value: 'I agree to transfer 500 EUR', label: '👍' })).toBe('I agree to transfer 500 EUR');
        expect(shownValue({ value: 'ok', label: '' })).toBe('');
    });
});

describe('which buttons and chips are offered', () => {
    it('draws a received message\'s actions, none on our own or a retracted one', () => {
        expect(rowActions(msg({ actions: KEYBOARD }))).toEqual(KEYBOARD);
        expect(rowActions(msg({ actions: KEYBOARD, is_outgoing: true }))).toEqual([]);
        expect(rowActions(msg({ actions: KEYBOARD, retracted: true }))).toEqual([]);
        expect(rowActions(msg({}))).toEqual([]);
        // In a room a plain row's are drawn (libtacky 1.4.0 presses them with a private message to the occupant).
        expect(rowActions(msg({ actions: KEYBOARD }), true)).toEqual(KEYBOARD);
        // An encrypted row's are drawn: its press is an ordinary message (pressAction).
        expect(rowActions(msg({ actions: KEYBOARD, encryption: 'omemo' }))).toEqual(KEYBOARD);
        expect(rowActions(msg({ actions: KEYBOARD, encryption: 'omemo', retracted: true }))).toEqual([]);
        expect(rowActions(msg({ actions: KEYBOARD, encryption: 'omemo' }), true)).toEqual([]);
    });

    it('makes live the responses of the newest received message with something in it', () => {
        const older = msg({ timestamp: 1, responses: [{ value: 'Old', label: 'Old' }] });
        const newest = msg({ timestamp: 2, responses: SIZES });
        const ours = msg({ timestamp: 3, is_outgoing: true, content: { type: 'text', body: 'Small' } });
        expect(respondingRow([older, newest])).toBe(newest);
        // Our answer after it takes them away (XEP-0439: the most recent message's alone).
        expect(respondingRow([older, newest, ours])).toBeNull();
        // A later message without the keyboard takes it away.
        expect(respondingRow([newest, msg({ timestamp: 4, content: { type: 'text', body: 'Done' } })])).toBeNull();
        // A message with nothing to show is passed over.
        expect(respondingRow([newest, msg({ timestamp: 5, content: { type: 'text', body: '' } })])).toBe(newest);
        expect(respondingRow([newest], true)).toBeNull();
        // Rows paged back from the chat's end: the newest is not here to say.
        expect(respondingRow([newest], false, false)).toBeNull();
        expect(respondingRow([])).toBeNull();
    });

    it('draws a received message\'s responses, none on our own, a retracted one or in a room', () => {
        expect(rowResponses(msg({ responses: SIZES }))).toEqual(SIZES);
        expect(rowResponses(msg({ responses: SIZES, is_outgoing: true }))).toEqual([]);
        expect(rowResponses(msg({ responses: SIZES, retracted: true }))).toEqual([]);
        expect(rowResponses(msg({ responses: SIZES }), true)).toEqual([]);
        expect(rowResponses(msg({}))).toEqual([]);
    });
});

describe('the row', () => {
    async function draw(m: Message): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.avatarAcc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('draws one button per action, labelled from the wire, and asks for the press', async () => {
        const el = await draw(msg({ timestamp: 77, actions: KEYBOARD }));
        const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick-action')];
        expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Yes', 'No']);
        const asked: unknown[] = [];
        el.addEventListener('quick-action', (e) => asked.push((e as CustomEvent).detail));
        buttons[1]!.click();
        expect(asked).toEqual([{ key: '@77', id: '55:Tm8' }]);
    });

    it('asks for no press while selecting rows', async () => {
        const el = await draw(msg({ actions: KEYBOARD }));
        el.selecting = true;
        await el.updateComplete;
        const asked: unknown[] = [];
        el.addEventListener('quick-action', (e) => asked.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.quick-action')?.click();
        expect(asked).toEqual([]);
    });

    it('draws an encrypted row\'s chosen action as one chip in place of the buttons, while the row offers it', async () => {
        const el = await draw(msg({ timestamp: 78, actions: KEYBOARD, encryption: 'omemo' }));
        el.chosen = '55:WWVz';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.quick-action')).toHaveLength(0);
        expect(el.shadowRoot!.querySelector('.quick-chosen')!.textContent!.trim()).toBe('✓ Yes');
        // Corrected with other buttons: they are drawn again.
        el.message = msg({ timestamp: 78, actions: [{ id: 'q2:a', label: 'Again' }], encryption: 'omemo' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.quick-chosen')).toBeNull();
        expect([...el.shadowRoot!.querySelectorAll('.quick-action')].map((b) => b.textContent!.trim())).toEqual(['Again']);
        // Corrected with none: no chip lingers.
        el.message = msg({ timestamp: 78, encryption: 'omemo' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.quick-actions')).toBeNull();
    });

    it('keeps a plain row\'s buttons pressable whatever was chosen (a bot\'s Refresh or Next)', async () => {
        const el = await draw(msg({ timestamp: 79, actions: KEYBOARD }));
        el.chosen = '55:WWVz';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.quick-chosen')).toBeNull();
        const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick-action')];
        expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Yes', 'No']);
        const asked: unknown[] = [];
        el.addEventListener('quick-action', (e) => asked.push((e as CustomEvent).detail));
        buttons[0]!.click();
        buttons[0]!.click();
        expect(asked).toEqual([
            { key: '@79', id: '55:WWVz' },
            { key: '@79', id: '55:WWVz' },
        ]);
    });

    it('draws nothing for a message without actions', async () => {
        const el = await draw(msg({}));
        expect(el.shadowRoot!.querySelector('.quick-actions')).toBeNull();
    });
});

describe('pressing an action', () => {
    it('sends message select_action, and a refusal is a toast', async () => {
        const calls: unknown[] = [];
        let refuse = false;
        const toasts: string[] = [];
        const store = {
            api: {
                wire: {
                    message: {
                        select_action: async (a: unknown) => {
                            calls.push(a);
                            if (refuse) throw new Error('select_action: no such message');
                            return '';
                        },
                    },
                },
            },
            ui: { toast: (text: string) => toasts.push(text) },
        } as unknown as Store;
        await selectAction(store, ACC, PAVEL, 'r77', '55:WWVz');
        expect(calls).toEqual([{ acc: ACC, chat: PAVEL, message_id: 'r77', id: '55:WWVz' }]);
        expect(toasts).toEqual([]);
        refuse = true;
        await selectAction(store, ACC, PAVEL, 'r77', '55:WWVz');
        expect(toasts).toHaveLength(1);
        expect(toasts[0]).toMatch(/^Could not send: /);
    });
});

describe('pressing an action of an encrypted row', () => {
    const PROMPT = [
        { id: 'p1:allow', label: 'Yes' },
        { id: 'p1:always', label: 'Always' },
        { id: 'p1:deny', label: '' },
    ];

    let refuse = false;
    afterEach(() => {
        refuse = false;
    });

    function fake(open: { acc: string; chat: string }, conn = 'connected') {
        const selects: unknown[] = [];
        const sends: string[] = [];
        const direct: unknown[][] = [];
        const toasts: string[] = [];
        const features = new Map<string, unknown>();
        const store = {
            state: { activeAccount: open.acc, openChat: open.chat, connState: { [ACC]: conn } },
            peekFeature: () => undefined,
            feature: (k: string, make: (s: unknown) => unknown) => {
                if (!features.has(k)) features.set(k, make(store));
                return features.get(k);
            },
            settings: { get: () => '', set: () => undefined },
            send: (body: string, replyTo = '') => sends.push(`${body} ${replyTo}`),
            api: {
                messageSend: async (...a: unknown[]) => {
                    direct.push(a);
                    return 1;
                },
                wire: {
                    message: {
                        select_action: async (a: unknown) => {
                            selects.push(a);
                            if (refuse) throw new Error('select_action: no such message');
                            return '';
                        },
                    },
                },
            },
            ui: { toast: (text: string) => toasts.push(text), confirmOption: async () => null },
        } as unknown as Store;
        return { store, selects, sends, direct, toasts };
    }

    it('sends the label, else the id, as a reply to the row, never select_action, and remembers it', async () => {
        const f = fake({ acc: ACC, chat: PAVEL });
        const m = msg({ id: 'r9', actions: PROMPT, encryption: 'omemo' });
        await pressAction(f.store, ACC, PAVEL, 'r9', m, 'p1:always');
        expect(quickPressed(f.store).chosen(ACC, PAVEL, 'r9')).toBe('p1:always');
        await pressAction(f.store, ACC, PAVEL, 'r9', m, 'p1:deny');
        expect(f.sends).toEqual(['Always r9', 'p1:deny r9']);
        expect(f.selects).toEqual([]);
        expect(quickPressed(f.store).chosen(ACC, PAVEL, 'r9')).toBe('p1:deny');
        expect(actionText(m, 'p1:allow')).toBe('Yes');
        expect(actionText(m, 'gone')).toBe('gone');
    });

    it('sends straight to a chat that is not the open one', async () => {
        const f = fake({ acc: ACC, chat: 'someone@another.im' });
        await pressAction(f.store, ACC, PAVEL, 'r9', msg({ actions: PROMPT, encryption: 'omemo' }), 'p1:allow');
        expect(f.sends).toEqual([]);
        expect(f.direct).toEqual([[ACC, PAVEL, 'Yes', { replyTo: 'r9' }]]);
    });

    it('sends nothing offline when the reader cancels the question', async () => {
        const f = fake({ acc: ACC, chat: PAVEL }, 'connecting');
        await pressAction(f.store, ACC, PAVEL, 'r9', msg({ actions: PROMPT, encryption: 'omemo' }), 'p1:allow');
        expect(f.sends).toEqual([]);
        expect(f.selects).toEqual([]);
        expect(quickPressed(f.store).chosen(ACC, PAVEL, 'r9')).toBe('');
    });

    it('a plain row (or one not loaded) still goes through select_action, and is not remembered', async () => {
        const f = fake({ acc: ACC, chat: PAVEL });
        await pressAction(f.store, ACC, PAVEL, 'r9', msg({ actions: PROMPT }), 'p1:allow');
        await pressAction(f.store, ACC, PAVEL, 'r9', undefined, 'p1:deny');
        expect(f.selects).toEqual([
            { acc: ACC, chat: PAVEL, message_id: 'r9', id: 'p1:allow' },
            { acc: ACC, chat: PAVEL, message_id: 'r9', id: 'p1:deny' },
        ]);
        expect(f.sends).toEqual([]);
        // Its buttons stay: a bot reuses them.
        expect(quickPressed(f.store).chosen(ACC, PAVEL, 'r9')).toBe('');
    });

    it('remembers no plain press that libtacky refused', async () => {
        const f = fake({ acc: ACC, chat: PAVEL });
        refuse = true;
        await pressAction(f.store, ACC, PAVEL, 'r9', msg({ actions: PROMPT }), 'p1:allow');
        expect(f.toasts).toHaveLength(1);
        expect(quickPressed(f.store).chosen(ACC, PAVEL, 'r9')).toBe('');
    });
});

describe('the pressed record', () => {
    it('survives a restart through localStorage, bounded, and goes with the account', () => {
        new QuickPressed().note(ACC, PAVEL, 'r1', 'a1');
        new QuickPressed().note('bob@another.im', PAVEL, 'r1', 'b1');
        const again = new QuickPressed();
        expect(again.chosen(ACC, PAVEL, 'r1')).toBe('a1');
        expect(again.chosen(ACC, PAVEL, 'r2')).toBe('');
        forgetLocal(ACC);
        const after = new QuickPressed();
        expect(after.chosen(ACC, PAVEL, 'r1')).toBe('');
        expect(after.chosen('bob@another.im', PAVEL, 'r1')).toBe('b1');
        forgetLocal();
        expect(localStorage.getItem(QUICK_PRESSED_KEY)).toBeNull();
    });

    it('keeps the newest 500 rows and works without storage', () => {
        const p = new QuickPressed();
        for (let i = 0; i < 510; i++) p.note(ACC, PAVEL, `r${i}`, 'a');
        const again = new QuickPressed();
        expect(again.chosen(ACC, PAVEL, 'r9')).toBe('');
        expect(again.chosen(ACC, PAVEL, 'r10')).toBe('a');
        const none = new QuickPressed(null);
        none.note(ACC, PAVEL, 'r1', 'a');
        expect(none.chosen(ACC, PAVEL, 'r1')).toBe('a');
    });

    it('names an action only while the row still offers it', () => {
        const sealed = { encryption: 'omemo' };
        expect(chosenAction(sealed, KEYBOARD, '55:Tm8')).toEqual(KEYBOARD[1]);
        expect(chosenAction(sealed, KEYBOARD, '')).toBeNull();
        expect(chosenAction(sealed, KEYBOARD, 'gone')).toBeNull();
        expect(chosenAction(sealed, [], '55:Tm8')).toBeNull();
        // A plain row never collapses to the chip.
        expect(chosenAction({}, KEYBOARD, '55:Tm8')).toBeNull();
        expect(chosenAction({ encryption: '' }, KEYBOARD, '55:Tm8')).toBeNull();
    });
});

describe('the chat page', () => {
    async function page(messages: Message[]) {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const sent: Array<[string, string, Args]> = [];
        const notify = backend.notify.bind(backend);
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
            sent.push([m, n, a ?? {}]);
            // The chat's own follow-ups (omemo prepare_chat on a timer) may
            // come after the test stopped the backend.
            try {
                notify(m, n, a);
            } catch {
                /* stopped */
            }
        });
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
            sent.push([m, n, a ?? {}]);
            return request(m, n, a).catch(() => '');
        }) as typeof backend.request);
        const view = document.createElement('aim-chat-view') as AimChatView;
        const s = store.state;
        view.store = store;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = messages;
        document.body.appendChild(view);
        await view.updateComplete;
        const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
        return { backend, store, view, frames };
    }

    const responsesOf = (row: AimMessageRow) => [...row.shadowRoot!.querySelectorAll<HTMLButtonElement>('.bubble .quick-actions .quick-response')];

    it('draws the newest message\'s responses in its bubble, none over the composer, and sends the one chosen', async () => {
        const { backend, view, frames } = await page([msg({ timestamp: 10, responses: SIZES })]);
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        expect(view.shadowRoot!.querySelector('.quick-responses, .quick-response')).toBeNull();
        const buttons = responsesOf(row);
        expect(buttons.map((c) => c.textContent!.trim().replace(/\s+/g, ' '))).toEqual(['Small', 'Large one Large']);
        expect(buttons.map((c) => c.querySelector('.quick-value')?.textContent ?? '')).toEqual(['', 'Large']);
        expect(buttons.every((b) => !b.disabled && b.classList.contains('quick-action'))).toBe(true);
        buttons[1]!.click();
        await waitUntil(() => frames('message', 'send').length > 0);
        expect(frames('message', 'send')[0]).toMatchObject({ acc: ACC, chat: PAVEL, body: 'Large' });
        expect(frames('message', 'select_action')).toEqual([]);
        await backend.stop();
    });

    it('draws an older message\'s responses dimmed and disabled, the newest one\'s live', async () => {
        const { backend, view, frames } = await page([
            msg({ id: 'r1', timestamp: 10, responses: [{ value: 'Order', label: 'Order' }], actions: KEYBOARD }),
            msg({ id: 'r2', timestamp: 11, responses: SIZES }),
        ]);
        const [older, newest] = [...view.shadowRoot!.querySelectorAll('aim-message-row')] as AimMessageRow[];
        await older!.updateComplete;
        await newest!.updateComplete;
        const old = responsesOf(older!);
        expect(old.map((b) => b.textContent!.trim())).toEqual(['Order']);
        expect(old.every((b) => b.disabled && b.classList.contains('stale'))).toBe(true);
        // Its actions stay pressable, as before.
        expect([...older!.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick-action:not(.quick-response)')].every((b) => !b.disabled)).toBe(true);
        expect(responsesOf(newest!).every((b) => !b.disabled && !b.classList.contains('stale'))).toBe(true);
        old[0]!.click();
        await new Promise((r) => setTimeout(r, 20));
        expect(frames('message', 'send')).toEqual([]);
        await backend.stop();
    });

    it('draws every response disabled once the newest received message offers none', async () => {
        const { backend, view } = await page([
            msg({ timestamp: 10, responses: SIZES }),
            msg({ timestamp: 11, content: { type: 'text', body: 'Thanks!' } }),
        ]);
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        expect(responsesOf(row).length).toBe(2);
        expect(responsesOf(row).every((b) => b.disabled)).toBe(true);
        expect(view.shadowRoot!.querySelector('.quick-responses')).toBeNull();
        await backend.stop();
    });

    it('presses a row\'s action through message select_action, and its buttons stay to be pressed again', async () => {
        const { backend, view, frames } = await page([msg({ id: 'r10', timestamp: 10, actions: KEYBOARD })]);
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        row.shadowRoot!.querySelector<HTMLButtonElement>('.quick-action')!.click();
        await waitUntil(() => frames('message', 'select_action').length > 0);
        expect(frames('message', 'select_action')[0]).toEqual({ acc: ACC, chat: PAVEL, message_id: 'r10', id: '55:WWVz' });
        await view.updateComplete;
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.quick-chosen')).toBeNull();
        row.shadowRoot!.querySelector<HTMLButtonElement>('.quick-action')!.click();
        await waitUntil(() => frames('message', 'select_action').length > 1);
        expect(frames('message', 'select_action')[1]).toEqual({ acc: ACC, chat: PAVEL, message_id: 'r10', id: '55:WWVz' });
        await backend.stop();
    });

    it('presses an encrypted row\'s action by sending its label', async () => {
        const { backend, view, frames } = await page([msg({ id: 'r11', timestamp: 11, actions: KEYBOARD, encryption: 'omemo' })]);
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        const buttons = [...row.shadowRoot!.querySelectorAll<HTMLButtonElement>('.quick-action')];
        expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Yes', 'No']);
        buttons[1]!.click();
        await waitUntil(() => frames('message', 'send').length > 0);
        expect(frames('message', 'send')[0]).toMatchObject({ acc: ACC, chat: PAVEL, body: 'No', reply_to_id: 'r11' });
        expect(frames('message', 'select_action')).toEqual([]);
        // The buttons give way to the choice.
        await waitUntil(() => !!row.shadowRoot!.querySelector('.quick-chosen'));
        expect(row.shadowRoot!.querySelector('.quick-chosen')!.textContent!.trim()).toBe('✓ No');
        expect(row.shadowRoot!.querySelectorAll('.quick-action')).toHaveLength(0);
        await backend.stop();
    });

    it('sends an encrypted row\'s response as an ordinary message too', async () => {
        const { backend, view, frames } = await page([msg({ timestamp: 12, responses: SIZES, encryption: 'omemo' })]);
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        responsesOf(row)[0]!.click();
        await waitUntil(() => frames('message', 'send').length > 0);
        expect(frames('message', 'send')[0]).toMatchObject({ acc: ACC, chat: PAVEL, body: 'Small' });
        await backend.stop();
    });

    // A gateway contact's web apps (docs/webapps.md): a button or response its message marks with `app` and `app_ref`.
    const SHOP = { value: 'Shop', label: 'Shop', app: true, app_ref: 'ref-shop' };
    const appRow = (row: AimMessageRow) => [...row.shadowRoot!.querySelectorAll<HTMLButtonElement>('.bubble .quick-actions .opens-app')];

    it('draws a web-app response in the bubble with its mark; a press opens the app and sends nothing', async () => {
        const { backend, store, view, frames } = await page([msg({ timestamp: 20, responses: [SHOP, SIZES[0]!] })]);
        const open = vi.spyOn(webapps(store), 'open').mockResolvedValue();
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        const [app, plain] = responsesOf(row);
        expect(app!.classList.contains('opens-app') && !!app!.querySelector('.app-mark')).toBe(true);
        expect(app!.title).toBe('Shop — Opens an app');
        expect(plain!.classList.contains('opens-app')).toBe(false);
        app!.click();
        await waitUntil(() => open.mock.calls.length > 0);
        expect(open.mock.calls[0]![0]).toMatchObject({ acc: ACC, chat: PAVEL, ref: 'ref-shop' });
        await new Promise((r) => setTimeout(r, 20));
        expect(frames('message', 'send')).toEqual([]);
        await backend.stop();
    });

    it("keeps an older row's web-app response pressable (it answers nothing) while its other responses are dimmed", async () => {
        const { backend, store, view, frames } = await page([
            msg({ id: 'a1', timestamp: 20, responses: [SHOP, SIZES[0]!] }),
            msg({ id: 'a2', timestamp: 21, responses: SIZES }),
        ]);
        const open = vi.spyOn(webapps(store), 'open').mockResolvedValue();
        const older = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await older.updateComplete;
        const [app, plain] = responsesOf(older);
        expect(app!.disabled || app!.classList.contains('stale')).toBe(false);
        expect(plain!.disabled && plain!.classList.contains('stale')).toBe(true);
        app!.click();
        await waitUntil(() => open.mock.calls.length > 0);
        expect(open.mock.calls[0]![0]).toMatchObject({ ref: 'ref-shop' });
        expect(frames('message', 'send')).toEqual([]);
        await backend.stop();
    });

    it('opens the app of a web-app action in the bubble, never message select_action', async () => {
        const { backend, store, view, frames } = await page([
            msg({ id: 'a3', timestamp: 22, actions: [{ id: '9:b3Blbg', label: 'Open shop', app: true, app_ref: 'ref-inline' }, KEYBOARD[0]!], responses: SIZES }),
        ]);
        const open = vi.spyOn(webapps(store), 'open').mockResolvedValue();
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        expect(appRow(row).map((b) => b.textContent!.trim())).toEqual(['Open shop']);
        appRow(row)[0]!.click();
        await waitUntil(() => open.mock.calls.length > 0);
        expect(open.mock.calls[0]![0]).toMatchObject({ acc: ACC, chat: PAVEL, ref: 'ref-inline' });
        await new Promise((r) => setTimeout(r, 20));
        expect(frames('message', 'select_action')).toEqual([]);
        expect(frames('message', 'send')).toEqual([]);
        await backend.stop();
    });

    it("draws no app mark on an encrypted row; its live response is sent as a message", async () => {
        const { backend, store, view, frames } = await page([msg({ timestamp: 23, responses: [SHOP], encryption: 'omemo' })]);
        const open = vi.spyOn(webapps(store), 'open').mockResolvedValue();
        const row = view.shadowRoot!.querySelector('aim-message-row') as AimMessageRow;
        await row.updateComplete;
        expect(appRow(row)).toEqual([]);
        responsesOf(row)[0]!.click();
        await waitUntil(() => frames('message', 'send').length > 0);
        expect(frames('message', 'send')[0]).toMatchObject({ body: 'Shop' });
        expect(open).not.toHaveBeenCalled();
        await backend.stop();
    });
});

describe('a press waiting for its answer (QuickPending)', () => {
    function bus() {
        const handlers = new Map<string, Array<(a: Record<string, unknown>) => void>>();
        const toasts: string[] = [];
        const store = {
            backend: { on: (m: string, n: string, fn: (a: Record<string, unknown>) => void) => void (handlers.get(`${m}.${n}`) ?? handlers.set(`${m}.${n}`, []).get(`${m}.${n}`)!).push(fn) },
            ui: { toast: (text: string) => toasts.push(text) },
        };
        const emit = (n: string, a: Record<string, unknown>) => (handlers.get(`message.${n}`) ?? []).forEach((fn) => fn(a));
        return { store, emit, toasts };
    }

    it('is pending until the sender corrects the row, a new message comes, or it refuses with words told', () => {
        const { store, emit, toasts } = bus();
        const p = new QuickPending(store as never, 60_000);
        p.start(ACC, PAVEL, 'r1', '7:media-photo');
        expect(p.pending(ACC, PAVEL, 'r1')).toBe('7:media-photo');
        expect(p.pending(ACC, PAVEL, 'r2')).toBe('');
        emit('Edited', { acc: ACC, jid: PAVEL, message: { id: 'r1', timestamp: 5 } });
        expect(p.pending(ACC, PAVEL, 'r1')).toBe('');
        p.start(ACC, PAVEL, 'r1', 'x');
        emit('New', { acc: ACC, jid: PAVEL, message: { is_outgoing: true } });
        expect(p.pending(ACC, PAVEL, 'r1')).toBe('x');
        emit('New', { acc: ACC, jid: PAVEL, message: { is_outgoing: false } });
        expect(p.pending(ACC, PAVEL, 'r1')).toBe('');
        p.start(ACC, PAVEL, 'r1', 'x');
        emit('ActionRefused', { acc: ACC, chat: PAVEL, message_id: 'r1', id: 'x', condition: 'item-not-found', text: 'Gone.' });
        expect(p.pending(ACC, PAVEL, 'r1')).toBe('');
        expect(toasts).toEqual(['Refused: Gone.']);
        // A refusal of a press not pending (another device's, or after the wait) says nothing.
        emit('ActionRefused', { acc: ACC, chat: PAVEL, message_id: 'r1', id: 'x', condition: 'item-not-found', text: '' });
        expect(toasts).toHaveLength(1);
    });

    it('gives up after its wait', () => {
        vi.useFakeTimers();
        try {
            const p = new QuickPending(null, 1000);
            p.start(ACC, PAVEL, 'r1', 'x');
            vi.advanceTimersByTime(999);
            expect(p.pending(ACC, PAVEL, 'r1')).toBe('x');
            vi.advanceTimersByTime(2);
            expect(p.pending(ACC, PAVEL, 'r1')).toBe('');
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('a gateway notice\'s Retry (the mock gateway)', () => {
    async function retryPage(fail: boolean) {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const toasts: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((text: string) => void toasts.push(text));
        const jid = 'mari@gateway.example';
        const id = await backend.request<string>('mock', 'retryNotice', { jid, fail });
        const rows = new Map<string, Message>();
        const keep = (a: Record<string, unknown>) => {
            const m = a.message as Message;
            if (m?.id) rows.set(m.id, m);
        };
        backend.on('message', 'New', keep);
        backend.on('message', 'Edited', keep);
        const notice = msg({ id, from_jid: jid, content: { type: 'text', body: RETRY_NOTICE }, actions: [{ id: '4242:media-photo', label: 'Retry' }] });
        rows.set(id, notice);
        return { backend, store, jid, id, rows, toasts };
    }

    it('offers Retry on the notice, waits with a spinner, and the correction makes it the file', async () => {
        const { backend, store, jid, id, rows } = await retryPage(false);
        const row = document.createElement('aim-message-row') as AimMessageRow;
        row.message = rows.get(id)!;
        document.body.appendChild(row);
        await row.updateComplete;
        const retry = row.shadowRoot!.querySelector<HTMLButtonElement>('.quick-actions .quick-action')!;
        expect(retry.textContent!.trim()).toBe('Retry');
        expect(await selectAction(store, ACC, jid, id, '4242:media-photo')).toBe(true);
        expect(quickPending(store).pending(ACC, jid, id)).toBe('4242:media-photo');
        row.pendingAction = quickPending(store).pending(ACC, jid, id);
        await row.updateComplete;
        const busy = row.shadowRoot!.querySelector<HTMLButtonElement>('.quick-action.busy')!;
        expect(!!busy.querySelector('.quick-spin') && busy.getAttribute('aria-busy') === 'true').toBe(true);
        await waitUntil(() => rows.get(id)!.content?.type === 'media');
        expect(quickPending(store).pending(ACC, jid, id)).toBe('');
        row.message = rows.get(id)!;
        row.pendingAction = '';
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.quick-actions')).toBeNull();
        await backend.stop();
    });

    it('a refused Retry is a toast with the sender\'s words, the notice as it was', async () => {
        const { backend, store, jid, id, rows, toasts } = await retryPage(true);
        await selectAction(store, ACC, jid, id, '4242:media-photo');
        await waitUntil(() => toasts.length > 0);
        expect(toasts).toEqual([`Refused: ${RETRY_REFUSED}`]);
        expect(quickPending(store).pending(ACC, jid, id)).toBe('');
        expect(rows.get(id)!.content?.type).toBe('text');
        await backend.stop();
    });
});

describe('a correction taking the buttons away', () => {
    it('leaves the drawn row without them (an Edited row with no actions or responses)', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const jid = '100200300@telegram.another.im';
        const id = await backend.request<string>('mock', 'retryNotice', { jid });
        await store.openChat(jid);
        await waitUntil(() => store.history.state.messages.some((m) => m.id === id && !!m.actions?.length));
        await store.api.wire.message.select_action({ acc: ACC, chat: jid, message_id: id, id: '4242:media-photo' });
        await waitUntil(() => store.history.state.messages.some((m) => m.id === id && m.content?.type === 'media'));
        expect(store.history.state.messages.find((m) => m.id === id)!.actions).toBeUndefined();
        await backend.stop();
    });
});

describe('a keyboard laid out in rows (keyboard/1)', () => {
    const KB = [
        { buttons: [{ action: '55:WWVz' }, { action: '55:Tm8' }] },
        { buttons: [{ url: 'https://example.org/docs', label: 'Docs' }] },
    ];

    it('lays the actions out in the keyboard\'s rows, links in place, the actions it names nowhere a last row', () => {
        const actions = [...KEYBOARD, { id: 'extra', label: 'More' }];
        const rows = keyboardRows(msg({ actions, keyboard: KB }), actions)!;
        expect(rows.map((r) => r.map((b) => (b.kind === 'action' ? b.action.id : b.url)))).toEqual([
            ['55:WWVz', '55:Tm8'],
            ['https://example.org/docs'],
            ['extra'],
        ]);
        // No keyboard: the flat strip, as before.
        expect(keyboardRows(msg({ actions }), actions)).toBeNull();
        // Our own or a retracted row: none.
        expect(keyboardRows(msg({ actions, keyboard: KB, is_outgoing: true }), actions)).toBeNull();
    });

    it('drops a button naming no drawn action, an action named twice, and links that are not plain http(s)', () => {
        const kb = [
            { buttons: [{ action: '55:WWVz' }, { action: '55:WWVz' }, { action: 'ghost' }] },
            { buttons: [{ url: 'javascript:alert(1)', label: 'JS' }, { url: 'https://good.example@evil.example/', label: 'Spoof' }, { url: 'tg://resolve?domain=x', label: 'TG' }] },
        ];
        const rows = keyboardRows(msg({ actions: KEYBOARD, keyboard: kb }), KEYBOARD)!;
        expect(rows.map((r) => r.map((b) => (b.kind === 'action' ? b.action.id : b.url)))).toEqual([['55:WWVz'], ['55:Tm8']]);
        expect(linkButtonUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
        expect(linkButtonUrl('http://example.org')).toBe('http://example.org');
        expect(linkButtonUrl('https://exa mple.org')).toBe('');
        expect(linkButtonUrl('https://u:p@example.org')).toBe('');
        expect(linkButtonUrl('data:text/html,hi')).toBe('');
        expect(linkButtonUrl(undefined)).toBe('');
    });

    it('a room\'s encrypted row draws no actions, so its keyboard keeps the links alone', () => {
        const m = msg({ actions: KEYBOARD, keyboard: KB, encryption: 'omemo' });
        const rows = keyboardRows(m, rowActions(m, true))!;
        expect(rows.map((r) => r.map((b) => b.kind))).toEqual([['link']]);
    });

    async function draw(m: Message, room = false): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.avatarAcc = ACC;
        el.showNick = room;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('draws one line a row, link buttons as asking links, and asks for an action\'s press', async () => {
        const el = await draw(msg({ timestamp: 90, actions: KEYBOARD, keyboard: KB }));
        const rows = [...el.shadowRoot!.querySelectorAll('.quick-actions.rows .quick-row')];
        expect(rows.map((r) => [...r.querySelectorAll('.quick-action')].map((b) => b.textContent!.replace('↗', '').trim()))).toEqual([['Yes', 'No'], ['Docs']]);
        const link = rows[1]!.querySelector<HTMLAnchorElement>('a.quick-link')!;
        expect(link.getAttribute('href')).toBe('https://example.org/docs');
        expect(link.hasAttribute('data-ask')).toBe(true);
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
        const asked: unknown[] = [];
        el.addEventListener('quick-action', (e) => asked.push((e as CustomEvent).detail));
        rows[0]!.querySelectorAll<HTMLButtonElement>('button.quick-action')[1]!.click();
        expect(asked).toEqual([{ key: '@90', id: '55:Tm8' }]);
    });

    it('draws a room bot\'s buttons in rows, and none for a room\'s encrypted row but its links', async () => {
        const el = await draw(msg({ timestamp: 91, from_jid: 'g@gw.example/QuizBot', actions: KEYBOARD, keyboard: KB }), true);
        expect(el.shadowRoot!.querySelectorAll('button.quick-action')).toHaveLength(2);
        // A web app mark draws nothing in a room.
        const app = await draw(msg({ timestamp: 94, actions: [{ id: '5:app-0', label: 'Shop', app: true, app_ref: 'r' }] }), true);
        expect(app.shadowRoot!.querySelector('.opens-app')).toBeNull();
        const enc = await draw(msg({ timestamp: 92, actions: KEYBOARD, keyboard: KB, encryption: 'omemo' }), true);
        expect(enc.shadowRoot!.querySelectorAll('button.quick-action')).toHaveLength(0);
        expect(enc.shadowRoot!.querySelectorAll('a.quick-link')).toHaveLength(1);
    });

    it('a correction\'s new keyboard replaces the rows, and one without buttons removes them', async () => {
        const el = await draw(msg({ timestamp: 93, actions: KEYBOARD, keyboard: KB }));
        el.message = msg({ timestamp: 93, actions: [{ id: 'd', label: 'Done' }], keyboard: [{ buttons: [{ action: 'd' }] }] });
        await el.updateComplete;
        expect([...el.shadowRoot!.querySelectorAll('.quick-action')].map((b) => b.textContent!.trim())).toEqual(['Done']);
        el.message = msg({ timestamp: 93 });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.quick-actions')).toBeNull();
    });
});

describe('the sender\'s answer to a press (keyboard/1)', () => {
    it('ends the press and tells its words, longer for an alert, nothing for none', () => {
        const handlers = new Map<string, Array<(a: Record<string, unknown>) => void>>();
        const toasts: Array<[string, number]> = [];
        const store = {
            backend: { on: (m: string, n: string, fn: (a: Record<string, unknown>) => void) => void (handlers.get(`${m}.${n}`) ?? handlers.set(`${m}.${n}`, []).get(`${m}.${n}`)!).push(fn) },
            ui: { toast: (text: string, ms: number) => toasts.push([text, ms]) },
        };
        const emit = (a: Record<string, unknown>) => (handlers.get('message.ActionAnswered') ?? []).forEach((fn) => fn(a));
        const ROOM = 'g@gw.example?join';
        const p = new QuickPending(store as never, 60_000);
        p.start(ACC, ROOM, 'r1', '4711:eWVz');
        emit({ acc: ACC, chat: ROOM, message_id: 'r1', id: '4711:eWVz', text: 'You voted Yes', alert: false, from: 'g@gw.example/QuizBot' });
        expect(p.pending(ACC, ROOM, 'r1')).toBe('');
        emit({ acc: ACC, chat: ROOM, message_id: 'r1', id: '4711:eWVz', text: 'Are you sure?', alert: true, from: 'g@gw.example/QuizBot' });
        emit({ acc: ACC, chat: ROOM, message_id: 'r1', id: '4711:eWVz', text: '', alert: false, from: 'g@gw.example/QuizBot' });
        // A 1:1 bot's: its name in the chat list, else its address's local part.
        emit({ acc: ACC, chat: 'bot@gw.example', message_id: 'r2', id: 'x', text: 'Noted', alert: false, from: 'bot@gw.example' });
        expect(toasts).toEqual([
            ['QuizBot: You voted Yes', 4000],
            ['QuizBot: Are you sure?', 10_000],
            ['bot: Noted', 4000],
        ]);
        expect(answerSender({ state: { chats: [{ acc: ACC, jid: 'bot@gw.example', name: 'Quiz Bot' }] } } as never, ACC, 'bot@gw.example', 'bot@gw.example/tg')).toBe('Quiz Bot');
    });
});
