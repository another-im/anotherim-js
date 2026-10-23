// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { render } from 'lit';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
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

const entry = (s: Store, m: Message) => menuItems('message', { acc: ACC, chat, message: m }, s).find((i) => i.label === 'Select text');

describe('Select text on the message menu', () => {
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
        // Nothing picked inside the block: Copy takes the whole text.
        const own = (el.shadowRoot as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.();
        own?.removeAllRanges();
        window.getSelection()?.removeAllRanges();
        expect(el.picked()).toBe('');
        copy.click();
        // A few words picked: Copy takes those.
        const words = [...block.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
        const range = document.createRange();
        range.setStart(words, 6);
        range.setEnd(words, 11);
        const sel = (el.shadowRoot as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        expect(el.picked()).toBe('there');
        copy.click();
        expect(copied).toEqual(['Hello there, world', 'there']);
        host.remove();
    });
});
