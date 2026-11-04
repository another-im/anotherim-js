// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { SEARCH_BAR_KEY } from '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-list.js';

/*
 * The bare chat list, with no store (views/chat-list.ts): New chat asked of
 * the shell, a search row that shows whatever the browser's storage does,
 * and a send that failed ticked as such.
 */

const ACC = 'ann@another.im';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

function own(over: Partial<Message>): Message {
    return {
        timestamp: 5,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

async function list(acc = ACC, chats: ChatEntry[] = []) {
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.acc = acc;
    el.chats = chats;
    document.body.append(el);
    await el.updateComplete;
    return { el, root: el.shadowRoot! };
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    localStorage.clear();
});

describe('<aim-chat-list> without a store', () => {
    it('asks the shell for a new chat from the compose button and the round button', async () => {
        const { el, root } = await list();
        const asked: unknown[] = [];
        el.addEventListener('new-chat', (e) => asked.push((e as CustomEvent).detail));
        root.querySelector<HTMLButtonElement>('button.compose')!.click();
        root.querySelector<HTMLButtonElement>('button.fab')!.click();
        expect(asked).toEqual([{ acc: ACC }, { acc: ACC }]);
    });

    it('keeps the search row away when storage cannot be read, and still brings it out and away on the glass when it cannot be written', async () => {
        vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
            throw new Error('storage is off');
        });
        const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
            throw new Error('storage is off');
        });
        const { el, root } = await list();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        expect(row().hidden).toBe(true);
        root.querySelector<HTMLButtonElement>('button.find')!.click();
        await el.updateComplete;
        expect(set).toHaveBeenCalledWith(SEARCH_BAR_KEY, '1');
        expect(row().hidden).toBe(false);
        root.querySelector<HTMLButtonElement>('button.find')!.click();
        await el.updateComplete;
        expect(set).toHaveBeenCalledWith(SEARCH_BAR_KEY, '0');
        expect(row().hidden).toBe(true);
        expect(root.querySelector('button.find')!.getAttribute('aria-expanded')).toBe('false');
    });

    it('without an account, has the glass on a bare header line; a row it brought out stays out on a blur', async () => {
        localStorage.setItem(SEARCH_BAR_KEY, '0');
        const { el, root } = await list('');
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
        expect(root.querySelector('.title.bare .me')).toBeNull();
        root.querySelector<HTMLButtonElement>('.title.bare button.find')!.click();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        input.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
        // Focus moving within the row is not leaving it.
        input.dispatchEvent(new FocusEvent('blur', { relatedTarget: root.querySelector('.search-box') }));
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
        // Esc on an empty field is not the list's.
        const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        input.dispatchEvent(esc);
        expect(esc.defaultPrevented).toBe(false);
    });

    it('marks a send that failed as Not sent', async () => {
        const { root } = await list(ACC, [chat({ jid: 'pavel@another.im', name: 'Pavel', last_message: own({ server_status: 'failed' }) })]);
        const tick = root.querySelector('li .tick')!;
        expect(tick.classList.contains('tick--failed')).toBe(true);
        expect(tick.getAttribute('title')).toBe('Not sent');
    });
});
