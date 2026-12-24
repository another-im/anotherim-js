// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { fromB64, mtproto, mtprotoPeer, stateText, ttlLabel, ttlLeft, ttlShort } from '../src/state/mtproto.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * Telegram secret chats, the actions the bar and the menus run: start,
 * accept and decline, end, delete and clear (each asked first), and the
 * module's own words (errors, screenshots) as toasts.
 */

const ACC = 'ann@another.im';
const PEER = '100200300@telegram.example.org';
const CHAT = `${PEER.replace('@', '+e2e-1001@')}`;

function secretRow(jid: string, state: string, over: Partial<ChatEntry> = {}): ChatEntry {
    return chatRow({ jid, kind: 'mtproto', peer: PEER, name: 'Mari Kask', source: 'mtproto', mtproto_state: state, ...over });
}

async function world(rows: ChatEntry[] = [chatRow({ jid: PEER, name: 'Mari Kask', mtproto_capable: true }), secretRow(CHAT, 'ready')]) {
    const w = await seededStore({ [ACC]: rows });
    const toasts: string[] = [];
    vi.spyOn(w.store.ui, 'toast').mockImplementation((text: string) => void toasts.push(text));
    return { ...w, toasts, m: mtproto(w.store) };
}

/** Answer the confirmation dialog open now. */
function answer(store: Awaited<ReturnType<typeof world>>['store'], ok: boolean) {
    const d = store.ui.state.dialog as { title: string; resolve: (ok: boolean) => void } | null;
    expect(d).not.toBeNull();
    const title = d!.title;
    d!.resolve(ok);
    return title;
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('the words', () => {
    it('reads no bytes from base64 that is not', () => {
        expect(fromB64('!!not base64!!')).toEqual(new Uint8Array(0));
        expect(fromB64('')).toEqual(new Uint8Array(0));
        expect([...fromB64('AQI=')]).toEqual([1, 2]);
    });

    it('says plurals and days, an owner-less elsewhere and no state', () => {
        expect(ttlLabel(7200)).toBe('2 hours');
        expect(ttlLabel(172800)).toBe('2 days');
        expect(ttlLabel(120)).toBe('2 minutes');
        expect(ttlShort(172800)).toBe('2d');
        expect(ttlLeft(3 * 86400_000)).toBe('3d');
        expect(stateText('elsewhere', 'Mari')).toBe('On another device of yours');
        expect(stateText('', 'Mari')).toBe('');
        expect(stateText('nonsense', 'Mari')).toBe('');
        expect(mtprotoPeer({ jid: CHAT })).toBe(CHAT);
        expect(mtprotoPeer({ jid: 'x@y/mtproto-3' })).toBe('x@y');
        expect(mtprotoPeer({ jid: CHAT, peer: 'x@y' })).toBe('x@y');
    });
});

describe("the module's own words", () => {
    it('toasts an error with its reason, and nothing for an empty one', async () => {
        const { transport, toasts } = await world();
        transport.event('mtproto', 'Error', { acc: ACC, chat: CHAT, text: 'layer too old' });
        transport.event('mtproto', '<Error>', { acc: ACC, chat: CHAT, text: '' });
        expect(toasts).toEqual(['Telegram secret chat: layer too old']);
    });

    it("toasts a screenshot by the row's name, else by the peer", async () => {
        const { transport, toasts } = await world();
        transport.event('mtproto', 'Screenshot', { acc: ACC, chat: CHAT });
        transport.event('mtproto', 'Screenshot', { acc: ACC, chat: `${PEER.replace('@', '+e2e-9@')}` });
        expect(toasts).toEqual(['Mari Kask took a screenshot of the secret chat', `${PEER.replace('@', '+e2e-9@')} took a screenshot of the secret chat`]);
    });

    it('ignores a State or a Request without its chat', async () => {
        const { transport, m } = await world();
        const changed = vi.fn();
        m.subscribe(changed);
        changed.mockClear();
        transport.event('mtproto', 'State', { acc: ACC, chat: '', state: 'ended' });
        transport.event('mtproto', 'Request', { acc: '', chat: CHAT });
        expect(changed).not.toHaveBeenCalled();
    });

    it('takes the emoji as a list or a string, and moves the listed chats with a State', async () => {
        const { transport, m } = await world();
        expect(m.elsewhere(ACC, PEER)).toEqual([]);
        transport.answer('mtproto', 'chats', [{ chat: `${PEER.replace('@', '+e2e-5@')}`, peer: PEER, state: 'elsewhere', owner: 'phone' }] as never);
        await flush();
        expect(m.elsewhere(ACC, PEER).map((c) => c.chat)).toEqual([`${PEER.replace('@', '+e2e-5@')}`]);
        transport.event('mtproto', 'State', { acc: ACC, chat: CHAT, state: 'ready', emoji: ['🐳', '🍀'], ttl: 'x' });
        expect(m.info(ACC, CHAT)).toMatchObject({ state: 'ready', emoji: '🐳 🍀', ttl: 0 });
        // Listed: the list is asked again.
        expect(transport.calls('mtproto', 'chats')).toHaveLength(2);
        transport.answer('mtproto', 'chats', null as never);
        await flush();
        expect(m.elsewhere(ACC, PEER)).toEqual([]);
        transport.event('mtproto', 'State', { acc: ACC, chat: CHAT, state: 'weird', emoji: 7 });
        expect(m.info(ACC, CHAT)).toMatchObject({ state: 'ready', emoji: '7' }); // the row's word stands in
    });
});

describe('the actions', () => {
    it('starts a chat and opens it, and says why it could not', async () => {
        const { transport, store, m, toasts } = await world();
        const started = m.start(ACC, PEER);
        expect(transport.calls('mtproto', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        transport.answer('mtproto', 'start', CHAT);
        await flush();
        transport.answer('message', 'history', []);
        await flush();
        expect(await started).toBe(CHAT);
        expect(store.state.openChat).toBe(CHAT);
        const failed = m.start(ACC, PEER);
        transport.fail('mtproto', 'start', 'no gateway');
        expect(await failed).toBe('');
        expect(toasts).toEqual(['Could not start a Telegram secret chat: no gateway']);
    });

    it('says why an accept failed and opens nothing', async () => {
        const { transport, store, m, toasts } = await world();
        const p = m.accept(ACC, CHAT);
        transport.fail('mtproto', 'accept', 'expired');
        await p;
        expect(toasts).toEqual(['Could not accept the secret chat: expired']);
        expect(store.state.openChat).toBe('');
    });

    it('closes the pane of a declined offer it showed, and says why a decline failed', async () => {
        const { transport, store, m, toasts } = await world();
        void store.openChat(CHAT, ACC);
        const p = m.decline(ACC, CHAT);
        transport.answer('mtproto', 'decline', true);
        await p;
        expect(store.state.openChat).toBe('');
        const q = m.decline(ACC, CHAT);
        transport.fail('mtproto', 'decline', 'gone');
        await q;
        expect(toasts).toEqual(['Could not decline the secret chat: gone']);
    });

    it('ends a chat only once confirmed, the pane staying open', async () => {
        const { transport, store, m, toasts } = await world();
        void store.openChat(CHAT, ACC);
        const no = m.end(ACC, CHAT, 'Mari Kask');
        expect(answer(store, false)).toBe('End the secret chat with Mari Kask?');
        await no;
        expect(transport.calls('mtproto', 'end')).toEqual([]);
        const yes = m.end(ACC, CHAT, 'Mari Kask');
        answer(store, true);
        await flush();
        transport.answer('mtproto', 'end', true);
        await yes;
        expect(transport.calls('mtproto', 'end').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT }]);
        expect(store.state.openChat).toBe(CHAT);
        // Refused: its reason as the toast.
        const again = m.end(ACC, CHAT, 'Mari Kask');
        answer(store, true);
        await flush();
        transport.fail('mtproto', 'end', 'already ended');
        await again;
        expect(toasts).toEqual(['already ended']);
    });

    it('deletes a chat once confirmed and closes its pane; a refused delete keeps it', async () => {
        const { transport, store, m } = await world();
        void store.openChat(CHAT, ACC);
        const no = m.forget(ACC, CHAT, 'Mari Kask');
        expect(answer(store, false)).toBe('Delete the secret chat with Mari Kask?');
        await no;
        expect(transport.calls('mtproto', 'forget')).toEqual([]);
        const refused = m.forget(ACC, CHAT, 'Mari Kask');
        answer(store, true);
        await flush();
        transport.fail('mtproto', 'forget', 'offline');
        await refused;
        expect(store.state.openChat).toBe(CHAT);
        const yes = m.forget(ACC, CHAT, 'Mari Kask');
        answer(store, true);
        await flush();
        transport.answer('mtproto', 'forget', true);
        await yes;
        expect(store.state.openChat).toBe('');
    });

    it('keeps the pane of another chat open when one is deleted', async () => {
        const { transport, store, m } = await world();
        void store.openChat(PEER, ACC);
        const yes = m.forget(ACC, CHAT, 'Mari Kask');
        answer(store, true);
        await flush();
        transport.answer('mtproto', 'forget', true);
        await yes;
        expect(store.state.openChat).toBe(PEER);
    });

    it('clears the history only once confirmed', async () => {
        const { transport, store, m } = await world();
        const no = m.clearHistory(ACC, CHAT);
        expect(answer(store, false)).toBe('Clear the history?');
        await no;
        expect(transport.calls('mtproto', 'clear_history')).toEqual([]);
        const yes = m.clearHistory(ACC, CHAT);
        answer(store, true);
        await flush();
        expect(transport.calls('mtproto', 'clear_history').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT }]);
        transport.answer('mtproto', 'clear_history', true);
        await yes;
    });

    it('says the messages go on this device too when preserve_history is off (the audit of 2026-10-27, U8)', async () => {
        const { store, m } = await world();
        const text = () => (store.ui.state.dialog as { text: string }).text;
        const kept = m.clearHistory(ACC, CHAT);
        expect(text()).toContain('stay on this device');
        answer(store, false);
        await kept;
        store.settings.set('preserve_history', '0');
        const clear = m.clearHistory(ACC, CHAT);
        expect(text()).toBe('The messages are deleted on the other side and on this device too.');
        answer(store, false);
        await clear;
        const forget = m.forget(ACC, CHAT, 'Mari Kask');
        expect(text()).toBe("The chat ends and its messages are deleted on Mari Kask's side and on this device too.");
        answer(store, false);
        await forget;
    });

    it('does not say an ended chat ends when it is deleted (issue #251, K72)', async () => {
        const { store, m } = await world([chatRow({ jid: PEER, name: 'Mari Kask', mtproto_capable: true }), secretRow(CHAT, 'ended')]);
        const text = () => (store.ui.state.dialog as { text: string }).text;
        const kept = m.forget(ACC, CHAT, 'Mari Kask');
        expect(text()).toBe("Mari Kask's side deletes the messages. Here they leave the chat but stay on this device.");
        answer(store, false);
        await kept;
        store.settings.set('preserve_history', '0');
        const gone = m.forget(ACC, CHAT, 'Mari Kask');
        expect(text()).toBe("Its messages are deleted on Mari Kask's side and on this device too.");
        answer(store, false);
        await gone;
    });

    it('asks for the key', async () => {
        const { transport, m } = await world();
        const p = m.fingerprint(ACC, CHAT);
        transport.answer('mtproto', 'fingerprint', { hex: 'AB' } as never);
        expect(await p).toEqual({ hex: 'AB' });
    });

    it('can start one only with a contact whose gateway relays them', async () => {
        const { m } = await world([
            chatRow({ jid: PEER, mtproto_capable: true }),
            chatRow({ jid: 'room@muc.x', groupchat: true, mtproto_capable: true }),
            chatRow({ jid: 'plain@x' }),
            secretRow(CHAT, 'ready', { mtproto_capable: true }),
        ]);
        expect(m.capable(ACC, PEER)).toBe(true);
        expect(m.capable(ACC, 'room@muc.x')).toBe(false);
        expect(m.capable(ACC, 'plain@x')).toBe(false);
        expect(m.capable(ACC, CHAT)).toBe(false);
        expect(m.capable(ACC, 'nobody@x')).toBe(false);
    });
});

describe('asking the module', () => {
    it('asks state and chats once, and again after a reconnect', async () => {
        const { transport, store, m } = await world();
        m.info(ACC, CHAT);
        m.info(ACC, CHAT);
        m.elsewhere(ACC, PEER);
        m.elsewhere(ACC, PEER);
        expect(transport.calls('mtproto', 'state')).toHaveLength(1);
        expect(transport.calls('mtproto', 'chats')).toHaveLength(1);
        transport.fail('mtproto', 'state', 'x');
        transport.fail('mtproto', 'chats', 'x');
        await flush();
        expect(m.info(ACC, CHAT).state).toBe('ready'); // the row's word
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        m.info(ACC, CHAT);
        m.elsewhere(ACC, PEER);
        expect(transport.calls('mtproto', 'state')).toHaveLength(2);
        expect(transport.calls('mtproto', 'chats')).toHaveLength(2);
        void store;
    });

    it("keeps what an event said over a late answer to `mtproto state`", async () => {
        const { transport, m } = await world();
        m.info(ACC, CHAT);
        transport.event('mtproto', 'State', { acc: ACC, chat: CHAT, state: 'ended', reason: 'peer' });
        transport.answer('mtproto', 'state', { state: 'ready', ttl: 5 });
        await flush();
        expect(m.info(ACC, CHAT)).toMatchObject({ state: 'ended', reason: 'peer', ttl: 0 });
    });

    it('lives on with a backend that throws when asked', async () => {
        const { store, m } = await world();
        vi.spyOn(store.backend, 'request').mockImplementation(() => {
            throw new Error('stopped');
        });
        expect(m.info(ACC, CHAT).state).toBe('ready');
        expect(m.elsewhere(ACC, PEER)).toEqual([]);
    });
});
