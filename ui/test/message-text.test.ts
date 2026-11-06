// @vitest-environment happy-dom
import { keyOf } from '../src/protocol/message-key.js';
import { describe, expect, it } from 'vitest';
import { render } from 'lit';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import '../src/views/chat-actions.js';
import type { AimMessageText } from '../src/views/sheets/message-text.js';
import { fakeBackend } from './fake-transport.js';

/*
 * "Select text" (the user, 2026-10-23: "we need a possibility to hold among
 * the text (or just 'select text' menu item) that will help to copy selected
 * text in android"): the message menu's entry, offered only for words, and
 * the sheet that shows them picked whole with a Copy button.
 */

const ACC = 'ann@another.im';
const chat: ChatEntry = CHATS.find((c) => !c.groupchat)!;

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1_700_000_000_000_000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'Hello there, world' },
        ...over,
    };
}

async function store() {
    const { backend } = await fakeBackend();
    return new Store(backend);
}

const items = (s: Store, m: Message) => menuItems('message', { acc: ACC, chat, message: m }, s);
/** The entry, for a message picked with Select first: it is offered only then (the user, 2026-10-31). */
const entry = (s: Store, m: Message) => {
    if (!selection(s).has(keyOf(m))) selection(s).toggle(m);
    return items(s, m).find((i) => i.label === 'Select text');
};

describe('Select text on the message menu', () => {
    it('is offered only once the message is picked with Select, so the two never stand side by side', async () => {
        const s = await store();
        const m = msg();
        let labels = items(s, m).map((i) => i.label);
        expect(labels).toContain('Select');
        expect(labels).not.toContain('Select text');
        selection(s).toggle(m);
        labels = items(s, m).map((i) => i.label);
        expect(labels).toContain('Select text');
        expect(labels).not.toContain('Select');
        selection(s).toggle(m);
        expect(items(s, m).map((i) => i.label)).not.toContain('Select text');
    });

    it('opens the sheet with the bubble text, a caption too', async () => {
        const s = await store();
        entry(s, msg())!.run();
        expect(s.ui.state.sheets.at(-1)).toMatchObject({ kind: 'message-text', props: { text: 'Hello there, world' } });
        const media = msg({ content: { type: 'media', caption: 'A caption', attachments: [] } as unknown as Message['content'] });
        entry(s, media)!.run();
        expect(s.ui.state.sheets.at(-1)?.props).toEqual({ text: 'A caption' });
    });

    it('is not offered without words: a bare file, a retracted message, a sticker, a call', async () => {
        const s = await store();
        const bare = msg({ content: { type: 'media', caption: '', attachments: [] } as unknown as Message['content'] });
        expect(entry(s, bare)).toBeUndefined();
        expect(entry(s, msg({ retracted: true }))).toBeUndefined();
        expect(entry(s, msg({ sticker: { name: 'cat' } } as unknown as Partial<Message>))).toBeUndefined();
        const call = msg({ content: { type: 'call', state: 'ended', direction: 'out' } as unknown as Message['content'] });
        expect(entry(s, call)).toBeUndefined();
    });
});

describe('the Select text sheet', () => {
    it('shows the words selectable and picked whole, and copies the pick or else all of it', async () => {
        const s = await store();
        const copied: string[] = [];
        s.ui.copy = async (text: string) => {
            copied.push(text);
        };
        const host = document.createElement('div');
        document.body.append(host);
        render(sheetRenderer('message-text')!({ text: 'Hello there, world' }, { store: s, close: () => {}, id: 1 }), host);
        const el = host.querySelector('aim-message-text') as AimMessageText;
        await el.updateComplete;
        const block = el.shadowRoot!.querySelector<HTMLElement>('.text')!;
        expect(block.textContent).toBe('Hello there, world');
        expect(getComputedStyle(block).userSelect).toBe('text');
        const copy = el.shadowRoot!.querySelector<HTMLButtonElement>('button[slot="actions"]')!;
        expect(copy.textContent?.trim()).toBe('Copy');
        // Picked whole on opening, for the handles to narrow.
        expect(el.picked()).toBe('Hello there, world');
        const sel = (el.shadowRoot as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? window.getSelection()!;
        const words = [...block.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
        const pick = (from: number, to: number) => {
            const range = document.createRange();
            range.setStart(words, from);
            range.setEnd(words, to);
            sel.removeAllRanges();
            sel.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
        };
        // A tap inside the block collapsed the pick: nothing picked, Copy takes the whole text.
        pick(3, 3);
        expect(el.picked()).toBe('');
        copy.click();
        // A few words picked: Copy takes those.
        pick(6, 11);
        expect(el.picked()).toBe('there');
        copy.click();
        // The tap on Copy ended the selection (Android), or the engine shows it
        // as the host's (WebKit): the last pick inside the block is still the one.
        sel.removeAllRanges();
        document.dispatchEvent(new Event('selectionchange'));
        expect(el.picked()).toBe('there');
        copy.click();
        // Copy's press keeps the focus, and with it the pick, where it is.
        const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
        copy.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        copy.dispatchEvent(md);
        expect(md.defaultPrevented).toBe(true);
        expect(copied).toEqual(['Hello there, world', 'there', 'there']);
        host.remove();
    });
});
