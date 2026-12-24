// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { chatRow } from './seeded-store.js';

/*
 * A stranger's address in the chat list, once: beside the name, or alone on
 * the second line when there is nothing to preview (issue #249).
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a stranger in the chat list (issue #249)', () => {
    const EVIL = 'kadri.kask@another.im';
    async function row(over: Partial<ChatEntry>): Promise<HTMLElement> {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.chats = [chatRow({ jid: EVIL, name: 'Kadri', name_source: 'carried', source: 'free', last_activity: 5, ...over })];
        document.body.appendChild(el);
        await el.updateComplete;
        return el.shadowRoot!.querySelector<HTMLElement>(`li[data-jid="${EVIL}"]`)!;
    }

    it('with nothing to preview has the address once, on the second line', async () => {
        const li = await row({ last_message: undefined });
        expect(li.querySelectorAll('.addr')).toHaveLength(1);
        expect(li.querySelector('.preview .addr')!.getAttribute('data-address')).toBe(EVIL);
        expect(li.querySelector('.title .name')!.textContent).toBe('Kadri');
    });

    it('with a message has it beside the name', async () => {
        const li = await row({ last_message: { timestamp: 5, is_outgoing: false, content: { type: 'text', body: 'hi' } } as unknown as Message });
        expect(li.querySelector('.title .addr')!.getAttribute('data-address')).toBe(EVIL);
        expect(li.querySelector('.preview .addr')).toBeNull();
    });
});
