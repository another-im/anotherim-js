// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { Message } from '../src/protocol/model.js';
import { forgetLocal, QUICK_PRESSED_KEY } from '../src/state/local-keys.js';
import { actionText, chosenAction, pressAction, QuickPressed, quickPressed, respondingRow, rowActions, rowResponses, selectAction, shownValue } from '../src/state/quick-responses.js';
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
        // In a room any occupant could draw buttons, and libtacky refuses the press there.
        expect(rowActions(msg({ actions: KEYBOARD }), true)).toEqual([]);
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
