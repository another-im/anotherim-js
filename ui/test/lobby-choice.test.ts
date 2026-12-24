// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { roomOf } from '../src/protocol/model.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { waitUntil } from './timing.js';

/*
 * A group we encrypted in became a MUX room in which not everyone encrypts
 * (mux-0 §6.4 rule 4): asked once, as its chat opens; where encryption is
 * not possible any more, a line under the header until the user decides.
 */

const ACC = 'ann@another.im';
const settle = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => document.body.replaceChildren());

async function world(state: string) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.some((c) => c.mux_room));
    const lobby = () => store.state.chats.find((c) => c.groupchat && roomOf(c.jid) === MUX_ROOM)!;
    backend.notify('mock', 'lobbyChoice', { jid: MUX_ROOM, state });
    await waitUntil(() => lobby().mux_lobby_choice === state);
    const said: string[] = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args: Record<string, unknown> = {}) => {
        if (module === 'mux' && method === 'lobby_choice') {
            expect(args.room).toBe(MUX_ROOM);
            said.push(String(args.choice));
        }
        return request(module, method, args as never);
    }) as typeof backend.request;
    const over = document.createElement('aim-overlays') as AimOverlays;
    over.store = store;
    document.body.append(over);
    const open = async (jid = lobby().jid) => {
        const el = document.createElement('aim-chat-view') as AimChatView;
        el.store = store;
        el.acc = ACC;
        el.chat = store.state.chats.find((c) => c.jid === jid)!;
        const off = store.subscribe(() => (el.chat = store.state.chats.find((c) => c.jid === jid)!));
        document.body.append(el);
        await el.updateComplete;
        await settle();
        await over.updateComplete;
        return { el, close: () => (off(), el.remove()) };
    };
    const dialog = () => over.shadowRoot!.querySelector<HTMLElement>('.dialog');
    const press = async (words: string) => {
        [...dialog()!.querySelectorAll('button')].find((b) => b.textContent!.trim() === words)!.click();
        await settle();
    };
    return { backend, store, lobby, said, open, over, dialog, press };
}

describe('a group in which not everyone encrypts', () => {
    it('asks as the chat opens, one sentence and two buttons, and counts as asked at once', async () => {
        const w = await world('ask');
        expect(w.dialog()).toBeNull();
        const v = await w.open();
        expect(w.dialog()!.querySelector('h2')!.textContent).toBe('Keep encrypting your messages?');
        expect(w.dialog()!.querySelector('p')!.textContent).toBe('Not everyone here encrypts.');
        expect([...w.dialog()!.querySelectorAll('.buttons button')].map((b) => b.textContent!.trim())).toEqual(['Write unencrypted', 'Keep encrypting']);
        // The app may be closed on it: libtacky has it as asked already.
        expect(w.said).toEqual(['dismiss']);
        await waitUntil(() => !w.lobby().mux_lobby_choice);
        await w.press('Keep encrypting');
        expect(w.said).toEqual(['dismiss', 'encrypt']);
        v.close();
        await w.open();
        expect(w.dialog()).toBeNull();
    });

    it('writes unencrypted only for the one who says so; closed without an answer, it goes on encrypting', async () => {
        let w = await world('ask');
        await w.open();
        await w.press('Write unencrypted');
        expect(w.said).toEqual(['dismiss', 'clear']);
        document.body.replaceChildren();
        w = await world('ask');
        await w.open();
        w.dialog()!.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settle();
        expect(w.dialog()).toBeNull();
        expect(w.said).toEqual(['dismiss', 'encrypt']);
    });

    it('asks nothing in another chat', async () => {
        const w = await world('ask');
        await w.open('another.dev@mux.another.im');
        expect(w.dialog()).toBeNull();
        expect(w.said).toEqual([]);
    });

    it('where it cannot be encrypted any more, says so under the header until encryption is turned off', async () => {
        const w = await world('required');
        const v = await w.open();
        expect(w.dialog()).toBeNull();
        const notice = () => v.el.shadowRoot!.querySelector<HTMLElement>('.plain-notice.held');
        await waitUntil(() => !!notice());
        // Held: nothing says that it goes unencrypted.
        expect(v.el.shadowRoot!.querySelector('header .tools .lock')!.classList.contains('lock--off')).toBe(false);
        expect((v.el.shadowRoot!.querySelector('aim-composer') as HTMLElement & { note: string }).note).toBe('');
        expect(notice()!.querySelector('span')!.textContent).toBe('This room can no longer be encrypted, so nothing is sent');
        notice()!.querySelector('button')!.click();
        await settle();
        await w.over.updateComplete;
        expect(w.dialog()!.querySelector('h2')!.textContent).toBe('Disable encryption?');
        await w.press('Cancel');
        expect(w.said).toEqual([]);
        notice()!.querySelector('button')!.click();
        await settle();
        await w.over.updateComplete;
        await w.press('Disable encryption');
        expect(w.said).toEqual(['clear']);
        await waitUntil(() => !notice());
    });
});
