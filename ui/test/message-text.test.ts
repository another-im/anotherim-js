// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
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
 * the sheet that shows them picked whole with a Copy button. Since
 * 2026-12-14 (the owner: two clicks, no detour through Select) it is in the
 * first menu, right before Copy text, on a touch screen.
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
const labels = (s: Store, m: Message) => items(s, m).map((i) => i.label);
const failedLabels = (s: Store, m: Message) => menuItems('failed-message', { acc: ACC, chat, message: m }, s).map((i) => i.label);
const entry = (s: Store, m: Message) => items(s, m).find((i) => i.label === 'Select text');

/** A touch screen with no mouse beside it (pointer-words.ts `touchWords`), or a desktop's mouse. */
function pointer(touch: boolean) {
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => {
        const matches = /any-pointer:\s*fine/.test(q) ? !touch : /pointer:\s*coarse/.test(q) ? touch : real(q).matches;
        return { ...real(q), matches, media: q } as MediaQueryList;
    });
}

/** Words picked out somewhere in the document, as a mouse leaves them (#231). */
function pickWords(): () => void {
    const p = document.body.appendChild(document.createElement('p'));
    p.textContent = 'some picked words';
    const range = document.createRange();
    range.setStart(p.firstChild!, 5);
    range.setEnd(p.firstChild!, 11);
    document.getSelection()!.addRange(range);
    return () => {
        document.getSelection()!.removeAllRanges();
        p.remove();
    };
}

afterEach(() => vi.restoreAllMocks());

describe('Select text on the message menu', () => {
    it('on a phone is in the first menu, right before Copy text, beside Select', async () => {
        pointer(true);
        const s = await store();
        const l = labels(s, msg());
        expect(l).toContain('Select');
        expect(l.indexOf('Copy text')).toBe(l.indexOf('Select text') + 1);
        expect(l.filter((x) => x === 'Select text')).toHaveLength(1);
    });

    it('on a phone stays in the menu of a picked message once, Select gone', async () => {
        pointer(true);
        const s = await store();
        const m = msg();
        selection(s).toggle(m);
        const l = labels(s, m);
        expect(l.filter((x) => x === 'Select text')).toHaveLength(1);
        expect(l.indexOf('Copy text')).toBe(l.indexOf('Select text') + 1);
        expect(l).not.toContain('Select');
    });

    it('on a phone with words picked out has Copy selection alone, no Select text', async () => {
        pointer(true);
        const s = await store();
        const drop = pickWords();
        const l = labels(s, msg());
        drop();
        expect(l).toContain('Copy selection');
        expect(l).not.toContain('Select text');
        expect(l).not.toContain('Copy text');
    });

    it('with a mouse is not offered: the bubble picks its words in place, picked or not', async () => {
        pointer(false);
        const s = await store();
        const m = msg();
        expect(labels(s, m)).toContain('Copy text');
        expect(labels(s, m)).not.toContain('Select text');
        selection(s).toggle(m);
        expect(labels(s, m)).not.toContain('Select text');
        selection(s).toggle(m);
        const drop = pickWords();
        const l = labels(s, m);
        drop();
        expect(l).toContain('Copy selection');
        expect(l).not.toContain('Select text');
    });

    it('opens the sheet with the bubble text, a caption too', async () => {
        pointer(true);
        const s = await store();
        entry(s, msg())!.run();
        expect(s.ui.state.sheets.at(-1)).toMatchObject({ kind: 'message-text', props: { text: 'Hello there, world' } });
        const media = msg({ content: { type: 'media', caption: 'A caption', attachments: [] } as unknown as Message['content'] });
        entry(s, media)!.run();
        expect(s.ui.state.sheets.at(-1)?.props).toEqual({ text: 'A caption' });
    });

    it('is not offered without words: a bare file, a retracted message, a sticker, a call', async () => {
        pointer(true);
        const s = await store();
        const bare = msg({ content: { type: 'media', caption: '', attachments: [] } as unknown as Message['content'] });
        expect(entry(s, bare)).toBeUndefined();
        expect(entry(s, msg({ retracted: true }))).toBeUndefined();
        expect(entry(s, msg({ sticker: { name: 'cat' } } as unknown as Partial<Message>))).toBeUndefined();
        const call = msg({ content: { type: 'call', state: 'ended', direction: 'out' } as unknown as Message['content'] });
        expect(entry(s, call)).toBeUndefined();
    });

    it('is on the menu of a message that did not go out too, before Copy text, on a phone only', async () => {
        const s = await store();
        const m = msg({ is_outgoing: true, server_status: 'failed' } as Partial<Message>);
        pointer(true);
        const l = failedLabels(s, m);
        expect(l.indexOf('Copy text')).toBe(l.indexOf('Select text') + 1);
        vi.restoreAllMocks();
        pointer(false);
        expect(failedLabels(s, m)).not.toContain('Select text');
        expect(failedLabels(s, m)).toContain('Copy text');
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
