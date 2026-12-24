// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { chatActions } from '../src/state/chat-actions.js';
import { accountsState } from '../src/state/accounts.js';
import { drafts } from '../src/state/drafts.js';
import { keyOf } from '../src/protocol/message-key.js';
import { WAIT } from './timing.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { threads } from '../src/state/threads.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/sheet.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import { sendAsPlace } from '../src/views/chat-view.js';
import type { ChatEntry } from '../src/protocol/model.js';

/*
 * The composer's "send as" (the user, 2026-11-30): with several accounts the
 * sending account is its picture, as Telegram's; a tap lists the accounts
 * that have this same chat and are switched on and connected, the one in use
 * ticked; another one opens the same chat on it.
 */

const ANN = 'ann@another.im';
const TEST = 'test@sandbox.example';

afterEach(() => document.body.replaceChildren());

/** A PUT that lands at once. */
class PutXhr {
    upload = { addEventListener() {} };
    status = 201;
    timeout = 0;
    #on: Record<string, () => void> = {};
    open() {}
    setRequestHeader() {}
    addEventListener(name: string, fn: () => void) {
        this.#on[name] = fn;
    }
    send() {
        setTimeout(() => this.#on.load?.(), 0);
    }
    abort() {}
}

async function page() {
    // `twins`: the second account has three of the first's 1:1 chats too (mock-transport.ts).
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ANN, TEST], twins: true }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    // Both connected, as the app would see them once online.
    for (const acc of [ANN, TEST]) await backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc, state: 'connected' } });
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.acc === s.activeAccount && c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    const settle = () => new Promise((r) => setTimeout(r, 30));
    const face = async () => {
        await settle();
        await view.updateComplete;
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        return c.shadowRoot!.querySelector<HTMLElement>('.sender-face');
    };
    return { backend, store, view, face, settle };
}

describe('send as', () => {
    it('lists the accounts with this chat, the one in use ticked, and opens the same chat on another', async () => {
        const { backend, store, face, settle } = await page();
        const twin = store.state.chats.find((c) => c.acc === TEST)!.jid;
        await store.openChat(twin, ANN);
        const el = (await face())!;
        expect(el.localName).toBe('button');
        expect(el.querySelector('aim-avatar')).not.toBeNull();
        expect(el.getAttribute('title')).toContain(ANN);
        el.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Send as');
        // As Telegram's list (the user, 2026-11-30): a large row, the picture in the account's colour's ring, the name
        // (a room's nick in a room) over the whole address, both cut with an ellipsis; the whole address a hover's tip. A person's chat: nobody greyed.
        expect(menu.items.map((i) => [i.label, i.subtitle, i.tip, !!i.checked, i.avatar?.acc, !!i.ring, i.large, i.dim])).toEqual([
            ['ann', ANN, ANN, true, ANN, true, true, undefined],
            ['test', TEST, TEST, false, TEST, true, true, undefined],
        ]);
        // The one in use does nothing; the other opens the same chat on its account.
        menu.items[0]!.run();
        expect(store.state.activeAccount).toBe(ANN);
        menu.items[1]!.run();
        await settle();
        expect([store.state.activeAccount, store.state.openChat]).toEqual([TEST, twin]);
        expect((await face())!.querySelector('aim-avatar')).toMatchObject({ acc: TEST });
        await backend.stop();
    });

    it('is a picture, not a button, where no other account has the chat', async () => {
        const { backend, store, face } = await page();
        const own = store.state.chats.find((c) => c.acc === ANN && !store.state.chats.some((t) => t.acc === TEST && t.jid === c.jid))!.jid;
        await store.openChat(own, ANN);
        const el = (await face())!;
        expect(el.localName).toBe('span');
        expect(el.querySelector('aim-avatar')).not.toBeNull();
        await backend.stop();
    });

    it('leaves out an account that is switched off or not connected', async () => {
        const { backend, store, view, face, settle } = await page();
        const twin = store.state.chats.find((c) => c.acc === TEST)!.jid;
        await store.openChat(twin, ANN);
        expect((await face())!.localName).toBe('button');
        await backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: TEST, state: 'disconnected' } });
        await settle();
        expect(store.state.connState[TEST]).not.toBe('connected');
        // The list is read at the tap: with the account not connected none is left, and no menu of one opens.
        (await face())!.click();
        expect(store.ui.state.menu).toBeNull();
        // Drawn again (the next change of the chat), the picture is no button any more.
        view.requestUpdate();
        expect((await face())!.localName).toBe('span');
        await backend.stop();
    });

    it('leaves out an account whose chat is closed there: whatever puts it out of the list puts it out of the menu', async () => {
        // The user, 2026-11-30: Remove (leave, drop the bookmark) closes that account's row, so it no longer qualifies.
        const { backend, store, view, face, settle } = await page();
        const twin = store.state.chats.find((c) => c.acc === TEST)!.jid;
        await store.openChat(twin, ANN);
        expect((await face())!.localName).toBe('button');
        chatActions(store).close(TEST, twin, false);
        await settle();
        await settle();
        view.requestUpdate();
        expect((await face())!.localName).toBe('span');
        await backend.stop();
    });

    it('is not there when every other account is switched off (still listed, still disabled)', async () => {
        // The user, 2026-12-08: with the second account switched off the composer still drew our picture.
        const { backend, store, view, face, settle } = await page();
        // The rail's account state, there from the app's start; the view, put back, follows it.
        accountsState(store);
        await settle();
        view.remove();
        document.body.appendChild(view);
        await store.openChat(store.state.chats.find((c) => c.acc === ANN && c.jid !== ANN)!.jid, ANN);
        expect(await face()).not.toBeNull();
        await backend.request('mock', 'emit', { module: 'account', name: 'Disabled', args: { acc: TEST } });
        await settle();
        expect(store.state.accounts).toContain(TEST);
        expect(accountsState(store).enabled(TEST)).toBe(false);
        expect(await face()).toBeNull();
        // Switched on again, the picture is back.
        await backend.request('mock', 'emit', { module: 'account', name: 'Enabled', args: { acc: TEST } });
        await settle();
        expect(await face()).not.toBeNull();
        await backend.stop();
    });

    it('is not there with one account', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        expect(store.state.accounts).toHaveLength(1);
        const view = document.createElement('aim-chat-view') as AimChatView;
        await store.openChat(store.state.chats[1]!.jid);
        view.store = store;
        view.acc = store.state.activeAccount;
        view.chat = store.state.chats.find((c) => c.jid === store.state.openChat) ?? null;
        document.body.appendChild(view);
        await view.updateComplete;
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        expect(c.shadowRoot!.querySelector('.sender-face')).toBeNull();
        await backend.stop();
    });
});

describe('a recorded note', () => {
    it('answers the message its chat’s draft answers, and the bar goes: the next words answer nobody', async () => {
        const { backend, store, view, settle } = await page();
        const [a, b] = store.state.chats.filter((c) => c.acc === ANN && !c.groupchat);
        await store.openChat(a!.jid, ANN);
        await settle();
        const m = store.state.messages.find((x) => !x.is_outgoing) ?? store.state.messages[0]!;
        drafts(store).replyTo(ANN, a!.jid, m);
        // Begun in A, sent with B open: A's reply goes with it.
        await store.openChat(b!.jid, ANN);
        await settle();
        const sent = vi.spyOn(store, 'sendVoice').mockImplementation(() => undefined);
        await view.updateComplete;
        const blob = new Blob(['x'], { type: 'audio/ogg' });
        view.shadowRoot!.querySelector('aim-composer')!.dispatchEvent(
            new CustomEvent('voice-note', { detail: { blob, durationMs: 1200, to: { acc: ANN, jid: a!.jid } } }),
        );
        expect(sent).toHaveBeenCalledExactlyOnceWith(blob, 1200, { acc: ANN, jid: a!.jid }, keyOf(m));
        expect(drafts(store).get(ANN, a!.jid).reply).toBeNull();
        await backend.stop();
    });

    it('goes up as a reply', async () => {
        const { backend, store } = await page();
        const a = store.state.chats.find((c) => c.acc === ANN && !c.groupchat)!;
        await store.openChat(a.jid, ANN);
        const files: unknown[] = [];
        const notify = backend.notify.bind(backend);
        backend.notify = (m, n, args) => {
            if (n === 'send_file') files.push(args);
            notify(m, n, args);
        };
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, args: Record<string, unknown> = {}) => {
            if (n === 'send_file') files.push(args);
            return request(m, n, args as never);
        }) as typeof backend.request;
        vi.stubGlobal('XMLHttpRequest', PutXhr);
        store.sendVoice(new Blob(['x'], { type: 'audio/ogg' }), 1200, { acc: ANN, jid: a.jid }, 'the-row');
        await vi.waitFor(() => expect(files).toHaveLength(1), WAIT);
        expect(files[0]).toMatchObject({ kind: 'voice', reply_to_id: 'the-row' });
        vi.unstubAllGlobals();
        await backend.stop();
    });
});

describe('a file on its way', () => {
    it('is the account’s it goes out from: not drawn in the same chat of another, and sent again from its own', async () => {
        const { backend, store, view, settle } = await page();
        const twin = store.state.chats.find((c) => c.acc === TEST)!.jid;
        await store.openChat(twin, ANN);
        class DeadXhr extends PutXhr {
            override status = 500;
        }
        vi.stubGlobal('XMLHttpRequest', DeadXhr);
        store.sendFile([new File(['x'], 'a.txt', { type: 'text/plain' })]);
        await vi.waitFor(() => expect(store.state.uploads[0]?.error).toBeTruthy(), WAIT);
        const drawn = async () => {
            view.uploads = store.state.uploads;
            await settle();
            await view.updateComplete;
            return [...view.shadowRoot!.querySelectorAll('.scroll aim-message-row')].some((r) => (r as unknown as { upload: unknown }).upload);
        };
        expect(await drawn()).toBe(true);
        await store.openChat(twin, TEST);
        expect(await drawn()).toBe(false);
        const failed = store.state.uploads[0]!.id;
        store.retryUpload(failed);
        await vi.waitFor(() => expect(store.state.uploads.some((u) => u.id === failed)).toBe(false), WAIT);
        expect(store.state.uploads[0]).toMatchObject({ acc: ANN, chat: twin });
        vi.unstubAllGlobals();
        await backend.stop();
    });
});

describe('send as, with a thread open beside the chat', () => {
    it('closes the pane: it was the first account’s, and its words would go out from that one', async () => {
        const { backend, store } = await page();
        store.settings.set(USE_THREADS, '1');
        const twin = store.state.chats.find((c) => c.acc === TEST)!.jid;
        await store.openChat(twin, ANN);
        const th = threads(store);
        th.openPane('thread-1', '', null);
        expect(th.pane?.acc).toBe(ANN);
        await store.openChat(twin, TEST);
        expect(th.pane).toBeNull();
        await backend.stop();
    });
});

describe('where another account stands in a room (sendAsPlace)', () => {
    const room = (over: Partial<ChatEntry>): ChatEntry => ({ jid: 'hike@conference.example', groupchat: true, ...over }) as ChatEntry;
    it("a person's chat is plain; a room in is plain, out of it a little grey, refused for good quite grey", () => {
        expect(sendAsPlace({ jid: 'lena@example.org', groupchat: false } as ChatEntry)).toBe('in');
        expect(sendAsPlace(room({ room_state: 'joined' }))).toBe('in');
        for (const state of ['idle', 'disconnected', 'joining', undefined]) expect(sendAsPlace(room({ room_state: state })), String(state)).toBe('join');
        // Refusals a try may get past (a nickname taken, a password, a full room): it would join again.
        for (const err of ['conflict', 'not-authorized', 'service-unavailable', 'remote-server-timeout']) expect(sendAsPlace(room({ room_state: 'error', room_error: err })), err).toBe('join');
        // For good: banned, members only, no such room, gone -- and a room known destroyed.
        for (const err of ['forbidden', 'registration-required', 'item-not-found', 'gone']) expect(sendAsPlace(room({ room_state: 'error', room_error: err })), err).toBe('refused');
        expect(sendAsPlace(room({ room_state: 'idle' }), true)).toBe('refused');
        // Joined again: plain again, by its state alone.
        expect(sendAsPlace(room({ room_state: 'joined', room_error: 'forbidden' }))).toBe('in');
    });
});
