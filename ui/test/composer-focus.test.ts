// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import * as http from '../src/protocol/http.js';
import { drafts } from '../src/state/drafts.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { waitUntil } from './timing.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/sheet.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { AimComposer } from '../src/views/composer.js';
import type { CSSResult } from 'lit';
import { deepActiveElement } from '../src/views/sheet.js';

/*
 * The keyboard stays up after a send (the user, on Android: "keyboard is
 * closed when message sent"). A phone's keyboard follows the focus: it goes
 * when the focused field blurs, is replaced, or when the focus moves to
 * something that is not a field. So after a send -- by Enter, by a tap on
 * Send, with a file in the tray -- the caret must be where it was, in the
 * very same <textarea>, with the field cleared.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

async function composer(init: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, init);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

/** Words into the field as a keyboard puts them: the value, then `input`. */
function type(c: AimComposer, text: string) {
    const a = area(c);
    a.value = text;
    a.dispatchEvent(new Event('input', { bubbles: true }));
}

const enter = (el: Element) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true }));

/**
 * A tap on a button as Chromium (the Android WebView) delivers it:
 * `pointerdown`, whose default action moves the focus to the button -- the
 * step that closes a phone's keyboard, since it follows the focused field --
 * then the compatibility `mousedown` (also a focus move, in an engine that
 * still derives one) and the click. Cancelling either `*down` leaves the
 * focus where it is and the click still comes; that is what the composer
 * relies on. happy-dom moves no focus of its own, so the engine's default
 * action is played here, and the events say whether they were cancelled.
 */
function tap(button: HTMLElement) {
    const down = new PointerEvent('pointerdown', {
        bubbles: true,
        composed: true,
        cancelable: true,
        pointerType: 'touch',
        pointerId: 3,
        button: 0,
        isPrimary: true,
    });
    button.dispatchEvent(down);
    if (!down.defaultPrevented) {
        const md = new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0 });
        button.dispatchEvent(md);
        if (!md.defaultPrevented) button.focus();
    }
    button.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, composed: true, cancelable: true, pointerType: 'touch', pointerId: 3, button: 0 }),
    );
    // detail 1: a pointer's click, not a keyboard's (the mic reads the difference).
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, detail: 1 }));
    return down;
}

/** The composer's Send is a submit button; the click submits the form it is in. */
function tapSend(c: AimComposer) {
    const send = c.shadowRoot!.querySelector<HTMLButtonElement>('.send')!;
    const down = tap(send);
    return down;
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the caret after a send', () => {
    it('Enter sends and leaves the caret in the same field, emptied', async () => {
        const el = await composer({ voice: true });
        const a = area(el);
        a.focus();
        type(el, 'hello');
        await el.updateComplete;
        const sent: string[] = [];
        el.addEventListener('compose', (e) => sent.push((e as CustomEvent<{ body: string }>).detail.body));
        enter(a);
        await el.updateComplete;
        expect(sent).toEqual(['hello']);
        expect(area(el)).toBe(a);
        expect(a.value).toBe('');
        // Nothing left to send, so the mic stands where Send stood -- and the field stayed.
        expect(el.shadowRoot!.querySelector('.mic')).not.toBeNull();
        expect(deepActiveElement()).toBe(a);
        expect(el.typing).toBe(false);
    });

    it('a tap on Send keeps the caret in the field, though the button gives way to the mic', async () => {
        const el = await composer({ voice: true });
        const a = area(el);
        a.focus();
        type(el, 'hello');
        await el.updateComplete;
        const sent: string[] = [];
        el.addEventListener('compose', (e) => sent.push((e as CustomEvent<{ body: string }>).detail.body));
        const down = tapSend(el);
        await el.updateComplete;
        expect(sent).toEqual(['hello']);
        // The tap did not move the focus: the composer cancelled the default action.
        expect(down.defaultPrevented).toBe(true);
        expect(area(el)).toBe(a);
        expect(a.value).toBe('');
        expect(el.shadowRoot!.querySelector('.send')).toBeNull();
        expect(deepActiveElement()).toBe(a);
    });

    it('a tap on Send keeps the caret where there is no mic to take its place', async () => {
        const el = await composer({ voice: false });
        const a = area(el);
        a.focus();
        type(el, 'hello');
        await el.updateComplete;
        tapSend(el);
        await el.updateComplete;
        expect(a.value).toBe('');
        expect(area(el)).toBe(a);
        expect(deepActiveElement()).toBe(a);
    });

    it('a Send reached by the keyboard hands the caret back to the field', async () => {
        const el = await composer();
        const a = area(el);
        a.focus();
        type(el, 'hello');
        await el.updateComplete;
        const send = el.shadowRoot!.querySelector<HTMLButtonElement>('.send')!;
        // Tab to the button, Space on it: the form submits with the button focused.
        send.focus();
        expect(deepActiveElement()).toBe(send);
        el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(a.value).toBe('');
        expect(deepActiveElement()).toBe(a);
    });

    it('a tap on Send with nothing in the field and the keyboard down does not bring it up', async () => {
        const el = await composer({
            tray: [{ id: 'q-1', file: new File(['x'], 'x.txt'), name: 'x.txt', size: 1, mime: 'text/plain', preview: '' }],
        });
        expect(deepActiveElement()).not.toBe(area(el));
        const sent: string[] = [];
        el.addEventListener('compose', (e) => sent.push((e as CustomEvent<{ body: string }>).detail.body));
        tapSend(el);
        await el.updateComplete;
        expect(sent).toEqual(['']);
        // The focus was not in the field and is not put there: a keyboard popping up uninvited.
        expect(deepActiveElement()).not.toBe(area(el));
    });

    it('the paperclip, Media, the mic, the banner and the tray leave the caret in the field too', async () => {
        const el = await composer({
            voice: true,
            media: true,
            banner: { title: 'Reply to Pavel', body: 'the line', cancel: 'Cancel reply' },
            tray: [{ id: 'q-1', file: new File(['x'], 'x.txt'), name: 'x.txt', size: 1, mime: 'text/plain', preview: '' }],
        });
        const a = area(el);
        a.focus();
        const root = el.shadowRoot!;
        for (const sel of ['.attach', '.media', '.banner .x', '.tile .x']) {
            const down = tap(root.querySelector<HTMLElement>(sel)!);
            expect(down.defaultPrevented, sel).toBe(true);
            expect(deepActiveElement(), sel).toBe(a);
        }
        // The mic shows once the tray is gone (the owner answers `unattach`); its press is a recording, so pointerdown alone.
        el.tray = [];
        await el.updateComplete;
        const mic = root.querySelector<HTMLElement>('.mic')!;
        const down = new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, pointerType: 'touch', pointerId: 3, button: 0 });
        mic.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        if (!down.defaultPrevented) mic.focus();
        expect(deepActiveElement()).toBe(a);
    });
});

/** The chat page on the mock, as the shell draws it. */
async function page(jid = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const composer = async () => {
        await view.updateComplete;
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        return c;
    };
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, composer, settle, done };
}

describe('the bar, in Telegram Desktop\'s arrangement', () => {
    // The user, 2026-10-25: "first of all remove rounding; second - put
    // attachments button inside inputbar, as the stickers button; same for
    // send message/voice button". One flat strip: everything a child of it.
    const order = (c: AimComposer) =>
        [...c.shadowRoot!.querySelectorAll('form > button, form > .words')].map((e) =>
            e.matches('.words') ? 'textarea' : e.classList[0],
        );

    it('puts the paperclip, the words, Media and the mic in one strip, in that order', async () => {
        const c = await composer({ voice: true, media: true });
        expect(order(c)).toEqual(['attach', 'textarea', 'media', 'mic']);
        expect(c.shadowRoot!.querySelector('.field')).toBeNull();
        expect(c.shadowRoot!.querySelector('.attach svg')!.getAttribute('data-icon')).toBe('paperclip');
        // The sticker button became Media (emoji, stickers, GIFs), its glyph kept.
        expect(c.shadowRoot!.querySelector('.media svg')!.getAttribute('data-icon')).toBe('sticker');
        expect(c.shadowRoot!.querySelector('.media')!.getAttribute('title')).toBe('Media');
        expect(c.shadowRoot!.querySelector('.media .sr-only')!.textContent).toBe('Media');
    });

    it('turns the mic into Send once there are words, in the same place', async () => {
        const c = await composer({ voice: true, media: true });
        type(c, 'hi');
        await c.updateComplete;
        expect(order(c)).toEqual(['attach', 'textarea', 'media', 'send']);
        expect(c.shadowRoot!.querySelector('.send svg')!.getAttribute('data-icon')).toBe('arrowUp');
    });

    it('has no Media button where the owner offers none (a thread pane)', async () => {
        const c = await composer({ voice: false });
        expect(order(c)).toEqual(['attach', 'textarea', 'send']);
    });

    it('greys every button out with the field', async () => {
        const c = await composer({ voice: false, media: true, disabled: true, value: 'x' });
        for (const sel of ['.attach', '.media', '.send']) {
            expect(c.shadowRoot!.querySelector<HTMLButtonElement>(sel)!.disabled, sel).toBe(true);
        }
        expect(area(c).disabled).toBe(true);
    });

    it('paints nothing for the focus: no rule of its own draws a border, outline, shadow or fill on it', () => {
        // The user's photo, 2026-10-25: the old pill's accent border came and
        // went along its top edge with the caret in WebKitGTK.
        const own = (AimComposer.styles as CSSResult[]).at(-1)!.cssText;
        expect(own).not.toMatch(/:focus-within|:has\(/);
        const rules = [...own.matchAll(/([^{}]*:focus[^{}]*)\{([^}]*)\}/g)];
        expect(rules.length).toBeGreaterThan(0);
        for (const [, sel, body] of rules) {
            const decls = body.split(';').map((d) => d.replace(/\/\*[\s\S]*?\*\//g, '').trim()).filter(Boolean);
            for (const d of decls) expect(['border: 0', 'outline: none', 'box-shadow: none'], `${sel.trim()} { ${d} }`).toContain(d);
        }
    });

    it('asks for the Media sheet from the button in the strip', async () => {
        const c = await composer({ media: true });
        let asked = 0;
        c.addEventListener('media', () => asked++);
        c.shadowRoot!.querySelector<HTMLButtonElement>('.media')!.click();
        expect(asked).toBe(1);
    });
});

describe('the caret after a send, on the chat page', () => {
    it('Enter and a tap on Send each leave the same field focused and empty, the message in the feed', async () => {
        const { store, view, composer, settle, done } = await page();
        const c = await composer();
        const a = area(c);
        a.focus();
        type(c, 'first');
        await settle();
        // A desktop's default (the user, 2026-11-01): Enter sends, Shift+Enter
        // is the field's own line break and sends nothing.
        expect(c.newlineEnter).toBe(false);
        expect(c.doubleEnter).toBe(false);
        const shift = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true, composed: true });
        a.dispatchEvent(shift);
        await settle();
        expect(shift.defaultPrevented).toBe(false);
        expect(a.value).toBe('first');
        expect(view.messages.some((m) => m.is_outgoing && (m.content as { body?: string }).body === 'first')).toBe(false);
        a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true }));
        await settle();
        const c2 = await composer();
        expect(c2).toBe(c);
        expect(area(c2)).toBe(a);
        expect(a.value).toBe('');
        expect(drafts(store).get(ACC, PAVEL).text).toBe('');
        expect(deepActiveElement()).toBe(a);
        type(c, 'second');
        await settle();
        const down = tapSend(c);
        await settle();
        expect(down.defaultPrevented).toBe(true);
        expect(area(await composer())).toBe(a);
        expect(a.value).toBe('');
        expect(deepActiveElement()).toBe(a);
        const bodies = view.messages.filter((m) => m.is_outgoing).map((m) => (m.content as { body?: string }).body);
        expect(bodies).toEqual(expect.arrayContaining(['first', 'second']));
        await done();
    });

    it('a click on a button in the column beside the chat leaves the focus in the column, as a button of the chat would not', async () => {
        const { composer, view, settle, done } = await page();
        const c = await composer();
        // The shell's right column, in the view's slot under the header (attached-columns.ts).
        const aside = document.createElement('aside');
        aside.slot = 'column';
        const button = document.createElement('button');
        aside.append(button);
        view.appendChild(aside);
        // A pointer's click leaves the focus on the button it pressed.
        button.focus();
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, detail: 1 }));
        await settle();
        expect(deepActiveElement()).toBe(button);
        // The same click on a button of the chat's own gives the caret back to the field.
        const own = document.createElement('button');
        view.shadowRoot!.querySelector('.main')!.appendChild(own);
        own.focus();
        own.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, detail: 1 }));
        await settle();
        expect(deepActiveElement()).toBe(area(c));
        await done();
    });

    it('a file sent from the tray by a tap on Send keeps the caret, with the tray and the field cleared', async () => {
        const { store, composer, settle, done } = await page();
        drafts(store).attach(ACC, PAVEL, [new File(['x'], 'x.txt', { type: 'text/plain' })]);
        let c = await composer();
        const a = area(c);
        a.focus();
        type(c, 'with a file');
        await settle();
        expect(c.shadowRoot!.querySelector('.tile')).not.toBeNull();
        const down = tapSend(c);
        // The field empties once libtacky has said whether the file must be asked about.
        await waitUntil(() => !drafts(store).get(ACC, PAVEL).text);
        await settle();
        c = await composer();
        expect(down.defaultPrevented).toBe(true);
        expect(drafts(store).get(ACC, PAVEL)).toMatchObject({ text: '', tray: [] });
        expect(c.shadowRoot!.querySelector('.tile')).toBeNull();
        expect(area(c)).toBe(a);
        expect(a.value).toBe('');
        expect(deepActiveElement()).toBe(a);
        await done();
    });

    it('a file sent while libtacky does not say how the chat goes is taken at once: the field empty, its row waiting, one send for two presses', async () => {
        const put = vi.spyOn(http, 'httpPut').mockResolvedValue(undefined as never);
        const { store, composer, settle, done } = await page();
        drafts(store).attach(ACC, PAVEL, [new File(['x'], 'x.txt', { type: 'text/plain' })]);
        const c = await composer();
        type(c, 'with a file');
        await settle();
        let busy = true;
        const ask = store.api.omemoChatState.bind(store.api);
        const release: Array<() => void> = [];
        vi.spyOn(store.api, 'omemoChatState').mockImplementation(async (a, j) => (busy ? new Promise<void>((r) => release.push(r)) : Promise.resolve()).then(() => ask(a, j)));
        const sent = vi.spyOn(store.api, 'messageSendFile');
        // Nothing is known of the chat but what is asked now.
        vi.spyOn(omemoChats(store), 'settled').mockReturnValue(false);
        const t0 = Date.now();
        tapSend(c);
        tapSend(c);
        await waitUntil(() => !drafts(store).get(ACC, PAVEL).text);
        // Not the answer's time (none came), nor a request's 30 s.
        expect(Date.now() - t0).toBeLessThan(1500);
        expect(drafts(store).get(ACC, PAVEL).tray).toEqual([]);
        const rows = () => store.state.uploads.filter((u) => u.name === 'x.txt');
        await waitUntil(() => rows().length > 0);
        await settle();
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toMatchObject({ caption: 'with a file', waiting: true, error: '' });
        expect(sent).not.toHaveBeenCalled();
        busy = false;
        for (const r of release) r();
        await waitUntil(() => sent.mock.calls.length > 0);
        await settle();
        expect(sent).toHaveBeenCalledTimes(1);
        put.mockRestore();
        await done();
    });

    it('a sheet over the chat gives the caret back on a desktop and leaves the keyboard down on a phone', async () => {
        const { composer, settle, done } = await page();
        const c = await composer();
        const a = area(c);
        const width = window.innerWidth;
        try {
            for (const [w, back] of [
                [1100, true],
                [480, false],
            ] as const) {
                (window as { innerWidth: number }).innerWidth = w;
                a.focus();
                expect(deepActiveElement()).toBe(a);
                // The first-run delivery step, say, opening over the chat (state/delivery.ts).
                const sheet = document.createElement('aim-sheet');
                sheet.heading = 'Message delivery';
                document.body.appendChild(sheet);
                await sheet.updateComplete;
                await settle();
                expect(deepActiveElement()).toBe(sheet.shadowRoot!.querySelector('.card'));
                sheet.remove();
                await settle();
                expect(deepActiveElement() === a, `${w}px`).toBe(back);
                expect(area(c)).toBe(a);
            }
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
        }
        await done();
    });
});

describe('a composer that cannot send, or that goes away', () => {
    it('leaves a drop on a disabled field to the chat page, which keeps it in the draft', async () => {
        const c = await composer({ disabled: true });
        const attached: unknown[] = [];
        c.addEventListener('attach', (e) => attached.push(e));
        const e = new Event('drop', { bubbles: true, cancelable: true, composed: true });
        Object.defineProperty(e, 'dataTransfer', { value: { files: [new File(['x'], 'a.txt')], types: ['Files'] } });
        c.shadowRoot!.querySelector('form')!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
        expect(attached).toEqual([]);
        c.remove();
    });

    it('drops a recording in progress when it is taken off the page, bar and all', async () => {
        const c = await composer();
        (c as unknown as { rec: unknown }).rec = { since: Date.now(), level: 0, locked: true, lift: 0, kind: 'voice' };
        await c.updateComplete;
        c.remove();
        document.body.appendChild(c);
        await c.updateComplete;
        expect((c as unknown as { rec: unknown }).rec).toBeNull();
        c.remove();
    });
});

describe('a stray key on a desktop chat', () => {
    // Backspace and Space bring the caret back to the field, and Enter does
    // while the field is empty (the user, 2026-10-12); the key does nothing
    // else then.
    const press = (key: string) => {
        const e = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(e);
        return e;
    };

    it('Backspace, Space and Enter on an empty field put the caret back, and Enter does not over typed words', async () => {
        const { composer, store, done } = await page();
        const c = await composer();
        const a = area(c);
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 1100;
        try {
            for (const key of ['Backspace', ' ', 'Enter']) {
                a.blur();
                expect(deepActiveElement()).not.toBe(a);
                const e = press(key);
                expect(deepActiveElement(), key).toBe(a);
                expect(e.defaultPrevented, key).toBe(true);
            }
            type(c, 'half a thought');
            a.blur();
            expect(press('Enter').defaultPrevented).toBe(false);
            expect(deepActiveElement()).not.toBe(a);
            expect(press(' ').defaultPrevented).toBe(true);
            expect(deepActiveElement()).toBe(a);
            expect(a.selectionStart).toBe(a.value.length);
            // Any other character starts the message: the caret goes in and
            // the key goes through to it (the user, 2026-10-16: "make
            // deselecting on type start").
            a.blur();
            expect(press('x').defaultPrevented).toBe(false);
            expect(deepActiveElement()).toBe(a);
            // A chord, or a menu over the chat: left alone.
            a.blur();
            expect(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true }).defaultPrevented).toBe(false);
            store.ui.menu({ x: 0, y: 0, items: [{ label: 'One', run: () => {} }] });
            expect(press(' ').defaultPrevented).toBe(false);
            expect(deepActiveElement()).not.toBe(a);
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
        }
        await done();
    });

    it('leaves a phone alone: the keyboard stays down', async () => {
        const { composer, done } = await page();
        const a = area(await composer());
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 480;
        try {
            a.blur();
            expect(press(' ').defaultPrevented).toBe(false);
            expect(deepActiveElement()).not.toBe(a);
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
        }
        await done();
    });
});

describe("a stray key with the shell's add-account sheet open (#36)", () => {
    const press = (key: string) => {
        const e = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(e);
        return e;
    };

    it('goes nowhere near the chat behind: the composer keeps no caret, and takes keys again once the sheet is closed', async () => {
        const { AimAppShell } = await import('../src/views/app-shell.js');
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 1100;
        try {
            await shell.updateComplete;
            await backend.start();
            await store.begin();
            await store.openChat(PAVEL);
            await shell.updateComplete;
            const view = shell.shadowRoot!.querySelector('aim-chat-view') as AimChatView;
            await view.updateComplete;
            const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
            await c.updateComplete;
            const a = area(c);
            // The add-account sheet, as the account menu's "Add an account…" asks the shell for it.
            shell.shadowRoot!.querySelector('aim-overlays')!.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
            await shell.updateComplete;
            const sheet = shell.shadowRoot!.querySelector('aim-add-account')!;
            expect(sheet).not.toBeNull();
            expect(store.ui.shellModal).toBe(true);
            a.blur();
            for (const key of ['h', 'Backspace', ' ', 'Enter']) {
                expect(press(key).defaultPrevented, key).toBe(false);
                expect(deepActiveElement(), key).not.toBe(a);
            }
            expect(a.value).toBe('');
            // Closed: the chat's stray keys are back.
            sheet.dispatchEvent(new CustomEvent('cancel-form', { bubbles: true, composed: true }));
            await shell.updateComplete;
            expect(shell.shadowRoot!.querySelector('aim-add-account')).toBeNull();
            expect(store.ui.shellModal).toBe(false);
            press(' ');
            expect(deepActiveElement()).toBe(a);
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
            await backend.stop();
        }
    });
});

describe('Tab in the field', () => {
    // A tab is typed into the message (the user, 2026-10-16: "TAB is not
    // working in chat"); Shift+Tab still leaves, Ctrl+Tab is the next chat.
    const tab = (a: HTMLTextAreaElement, init: KeyboardEventInit = {}) => {
        const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true, ...init });
        a.dispatchEvent(e);
        return e;
    };

    it('types a tab where the caret is, and the focus stays', async () => {
        const c = await composer();
        const a = area(c);
        a.focus();
        type(c, 'if x:done');
        a.setSelectionRange(5, 5);
        expect(tab(a).defaultPrevented).toBe(true);
        expect(a.value).toBe('if x:\tdone');
        // Where the caret lands is not read here: happy-dom has no
        // execCommand, and its setRangeText(..., 'end') puts the caret at
        // the end of the whole value rather than after the tab.
        await c.updateComplete;
        expect(c.empty).toBe(false);
        expect(deepActiveElement()).toBe(a);
    });

    it('over picked words, in their place', async () => {
        const c = await composer();
        const a = area(c);
        a.focus();
        type(c, 'a  b');
        a.setSelectionRange(1, 3);
        tab(a);
        expect(a.value).toBe('a\tb');
    });

    it('Shift+Tab and Ctrl+Tab are left to the page', async () => {
        const c = await composer();
        const a = area(c);
        a.focus();
        expect(tab(a, { shiftKey: true }).defaultPrevented).toBe(false);
        expect(tab(a, { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(a.value).toBe('');
    });
});

describe('the placeholder', () => {
    // WebKitGTK under the interface scale's zoom lays out even an empty
    // placeholder wider than the field, which drew a horizontal scrollbar
    // under the empty chat field (the user, 2026-10-16): none is set when
    // there are no words for it.
    it('is no attribute at all when it has no words', async () => {
        const c = await composer({ placeholder: '' });
        expect(area(c).hasAttribute('placeholder')).toBe(false);
    });

    it('is there when it has', async () => {
        const c = await composer({ placeholder: 'Reply in thread' });
        expect(area(c).getAttribute('placeholder')).toBe('Reply in thread');
    });
});

describe('the field scrolls only once it is full', () => {
    // An empty, focused field that was a scroller drew a light line along
    // its bottom while the caret blinked, in WebKitGTK at 125 % (the user,
    // 2026-10-21): it is no scroller (overflow: hidden) until the cap
    // (composerCap) holds the words back, and #fit() says which with `.scrolls`. happy-dom
    // lays nothing out, so the box's heights are played here: 20px a line
    // and 20px of padding, the box no taller than `max`, a 2px border.
    function lay(a: HTMLTextAreaElement, max: number) {
        const content = () => 20 * Math.max(1, a.value.split('\n').length) + 20;
        Object.defineProperty(a, 'scrollHeight', { configurable: true, get: content });
        Object.defineProperty(a, 'clientHeight', { configurable: true, get: () => Math.min(content(), max) });
        Object.defineProperty(a, 'offsetHeight', { configurable: true, get: () => Math.min(content(), max) + 2 });
    }

    it('is no scroller empty, nor while the words fit, and is one past the cap until they fit again', async () => {
        const c = await composer();
        const a = area(c);
        lay(a, 100);
        type(c, '');
        expect(a.classList.contains('scrolls')).toBe(false);
        expect(a.parentElement!.style.height).toBe('42px');
        type(c, 'one\ntwo\nthree\nfour');
        expect(a.classList.contains('scrolls')).toBe(false);
        // Past the cap (composerCap: eight lines here) the field scrolls.
        type(c, 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten');
        expect(a.classList.contains('scrolls')).toBe(true);
        type(c, '');
        expect(a.classList.contains('scrolls')).toBe(false);
        c.remove();
    });
});

describe('the field is out of the strip\'s flow', () => {
    // WebKitGTK without GL repainted the whole window for every key typed
    // into a text field that was a flex item of the strip (4K: ~140 ms and
    // 58 % of a core in the web process per key). The flex item is a plain
    // box (`.words`) the field fills, absolutely positioned; #fit() sizes
    // the box. happy-dom resolves no cascade, so the rules are read.
    const css = () =>
        (customElements.get('aim-composer') as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles
            .map((x) => x.cssText)
            .join('\n')
            .replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel: string) => new RegExp(`(?:^|\\})\\s*${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css())![1];

    it('is absolutely positioned, filling a relatively positioned flex item of the form', async () => {
        const c = await composer();
        const a = area(c);
        const box = a.parentElement!;
        expect(box.classList.contains('words')).toBe(true);
        expect(box.parentElement!.localName).toBe('form');
        // The box the field shares with the chips' layer under it (#242), then its own size.
        const shared = rule('textarea,\\s*.marks');
        expect(shared).toMatch(/position:\s*absolute/);
        expect(shared).toMatch(/inset:\s*0/);
        const field = rule('textarea');
        expect(field).toMatch(/width:\s*100%/);
        expect(field).toMatch(/height:\s*100%/);
        expect(field).not.toMatch(/flex:/);
        const words = rule('.words');
        expect(words).toMatch(/position:\s*relative/);
        expect(words).toMatch(/flex:\s*1/);
        expect(words).toMatch(/min-width:\s*0/);
        expect(words).toMatch(/min-height:\s*40px/);
        expect(words).toMatch(/max-height:\s*100%/);
        // The strip a layout boundary: size and layout contained, a 40px line at the least.
        const strip = css()
            .split('}')
            .filter((x) => /^\s*form\s*\{/.test(x))
            .join('\n');
        expect(strip).toMatch(/contain:\s*size layout/);
        expect(strip).toMatch(/min-height:\s*40px/);
        c.remove();
    });

    it('sizes the box and the strip to the field\'s scrollHeight and border, and gives them back after a send', async () => {
        const c = await composer();
        const a = area(c);
        const box = a.parentElement!;
        let content = 60;
        Object.defineProperty(a, 'scrollHeight', { configurable: true, get: () => content });
        Object.defineProperty(a, 'clientHeight', { configurable: true, get: () => Math.min(content, 100) });
        Object.defineProperty(a, 'offsetHeight', { configurable: true, get: () => Math.min(content, 100) + 2 });
        type(c, 'one\ntwo');
        expect(box.style.height).toBe('62px');
        // happy-dom lays nothing out: the strip takes the height set.
        expect(box.parentElement!.style.height).toBe('62px');
        expect(a.style.height).toBe('');
        expect(a.classList.contains('scrolls')).toBe(false);
        content = 160;
        type(c, 'one\ntwo\nthree\nfour\nfive\nsix\nseven');
        expect(box.style.height).toBe('162px');
        expect(a.classList.contains('scrolls')).toBe(false);
        // Past the cap (composerCap: eight lines, 182px) box and strip stop there and the field scrolls.
        content = 260;
        type(c, 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve');
        expect(box.style.height).toBe('182px');
        expect(box.parentElement!.style.height).toBe('182px');
        expect(a.classList.contains('scrolls')).toBe(true);
        await c.updateComplete;
        enter(a);
        await c.updateComplete;
        expect(a.value).toBe('');
        expect(box.style.height).toBe('');
        expect(box.parentElement!.style.height).toBe('');
        c.remove();
    });
});

describe('the field keeps its 20px line', () => {
    // `font: inherit` resets line-height, and declared after the 20px it gave
    // the field the page's 1.45 (20.3px): an empty field 42.297px tall, its
    // caret and border between device pixels, and #fit()'s whole-pixel
    // scrollHeight 0.3px short of the line. The user (2026-10-21, 100 %) saw
    // a light line along the bottom of the empty, focused field while the
    // caret blinked. happy-dom resolves no cascade, so the order is read.
    it('declares line-height after the font shorthand in the field\'s rule', () => {
        const styles = (customElements.get('aim-composer') as unknown as { elementStyles: Array<{ cssText: string }> }).elementStyles;
        const css = styles.map((x) => x.cssText).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
        // The rule the field shares with the chips' layer under it (#242).
        const rule = /(?:^|\})\s*textarea,\s*\.marks\s*\{([^}]*)\}/.exec(css)![1];
        const font = rule.lastIndexOf('font:');
        const line = rule.lastIndexOf('line-height:');
        expect(font).toBeGreaterThan(-1);
        expect(line).toBeGreaterThan(font);
        expect(rule.slice(line)).toMatch(/^line-height:\s*20px/);
    });
});

describe('a member\'s "Mention" into the field', () => {
    const source = {
        acc: 'ann@x',
        room: 'room@conference.x',
        people: () => [],
        subscribe: () => () => undefined,
    };

    it('puts the plain nick after the caret with the spaces it needs, as a chip, and sends it as a mention', async () => {
        const c = await composer({ mentionSource: source });
        type(c, 'hi');
        area(c).setSelectionRange(2, 2);
        c.mention({ nick: 'Bob', occupant_id: 'occ-bob' });
        expect(area(c).value).toBe('hi Bob ');
        expect(area(c).selectionStart).toBe(7);
        await c.updateComplete;
        expect([...c.shadowRoot!.querySelectorAll('.marks .chip')].map((x) => x.textContent)).toEqual(['Bob']);
        type(c, 'hi Bob there');
        let got: { body: string; mentions: unknown[] } | null = null;
        c.addEventListener('compose', (e) => (got = (e as CustomEvent).detail));
        enter(area(c));
        expect(got).toMatchObject({ body: 'hi Bob there' });
        expect(got!.mentions).toEqual([{ begin: 3, end: 6, uri: 'xmpp:room@conference.x/Bob', occupant_id: 'occ-bob' }]);
        c.remove();
    });

    it('starts the text with the mention as `Nick: `, and does nothing outside a room', async () => {
        const c = await composer({ mentionSource: source });
        c.mention({ nick: 'Ann Lee' });
        expect(area(c).value).toBe('Ann Lee: ');
        c.remove();
        const d = await composer();
        d.mention({ nick: 'Bob' });
        expect(area(d).value).toBe('');
        d.remove();
    });
});
