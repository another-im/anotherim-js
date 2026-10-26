// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { gatewayOf } from '../src/state/gateway-chat.js';
import { Store } from '../src/state/store.js';
import { openAttachMenu } from '../src/views/attach-menu.js';
import { WAIT } from './timing.js';

/*
 * The paperclip's menu as the chat view opens it: where it opens, what each
 * entry opens, the dice as a menu of their own, and the picker at once when
 * files are all a chat takes.
 */

const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

async function rig() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { store, backend, acc: store.state.activeAccount };
}

function withGeolocation(on: boolean) {
    Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: on ? { getCurrentPosition: () => undefined } : undefined,
    });
}

afterEach(() => {
    withGeolocation(false);
});

describe('the attach menu', () => {
    it('opens at the paperclip with Location where the platform can locate, each entry opening its sheet', async () => {
        withGeolocation(true);
        const { store, backend, acc } = await rig();
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        const picked = vi.fn();
        openAttachMenu(store, acc, chat, { x: 40, y: 300 }, picked);
        const menu = store.ui.state.menu!;
        expect(menu).toMatchObject({ x: 40, y: 300 });
        const item = (label: string) => menu.items.find((i) => i.label === label)!;
        expect(menu.items.map((i) => i.label)).toEqual(expect.arrayContaining(['File', 'Location', 'Poll', 'Contact', 'Dice']));
        expect(picked).not.toHaveBeenCalled();

        item('Location').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'send-location', props: { acc, jid: PAVEL } });
        item('Poll').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'poll-create', props: { acc, jid: PAVEL, gateway: 0 } });
        item('Contact').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'share-contact', props: { acc, jid: PAVEL } });
        await backend.stop();
    });

    it('asks a room poll about the gateway the room goes through, and offers no poll in a private message', async () => {
        const { store, backend, acc } = await rig();
        const room = store.state.chats.find((c) => c.jid === ROOM)!;
        openAttachMenu(store, acc, room, { x: 0, y: 0 }, () => undefined);
        store.ui.state.menu!.items.find((i) => i.label === 'Poll')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'poll-create', props: { jid: ROOM, gateway: 0 } });

        const pm = { ...room, jid: `${ROOM}/pavel`, groupchat: false, pm: true };
        openAttachMenu(store, acc, pm, { x: 0, y: 0 }, () => undefined);
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        expect(labels).not.toContain('Poll');
        expect(labels).toContain('Contact');
        await backend.stop();
    });

    it('a Telegram chat polls through its gateway, once its domain is known for one', async () => {
        const { store, backend, acc } = await rig();
        const tg = store.state.chats.find((c) => c.jid === TELEGRAM_PEER)!;
        expect(await gatewayOf(store, acc, TELEGRAM_PEER)).toBeTruthy();
        openAttachMenu(store, acc, tg, { x: 0, y: 0 }, () => undefined);
        store.ui.state.menu!.items.find((i) => i.label === 'Poll')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'poll-create', props: { jid: TELEGRAM_PEER, gateway: 1 } });
        await backend.stop();
    });

    it('rolls a die from the dice menu, at the place the attach menu was, and says why a roll failed', async () => {
        const { store, backend, acc } = await rig();
        await store.openChat(PAVEL);
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        openAttachMenu(store, acc, chat, { x: 12, y: 34 }, () => undefined);
        store.ui.state.menu!.items.find((i) => i.label === 'Dice')!.run();
        const dice = store.ui.state.menu!;
        expect(dice).toMatchObject({ x: 12, y: 34, title: 'Roll' });
        expect(dice.items.length).toBe(6);
        const sent = vi.spyOn(store.api.wire.message, 'send_dice');
        dice.items[0]!.run();
        expect(sent).toHaveBeenCalledWith({ acc, jid: PAVEL, emoji: dice.items[0]!.label });
        await vi.waitFor(() => expect(store.state.messages.some((m) => m.content?.type === 'dice')).toBe(true), WAIT);

        sent.mockRejectedValueOnce(new Error('the server said no'));
        dice.items[1]!.run();
        await vi.waitFor(() => expect(store.ui.state.toast).toBe('the server said no'), WAIT);
        sent.mockRejectedValueOnce('plain refusal');
        dice.items[2]!.run();
        await vi.waitFor(() => expect(store.ui.state.toast).toBe('plain refusal'), WAIT);
        await backend.stop();
    });

    it('a Telegram secret chat takes files alone: the picker opens at once, no menu', async () => {
        const { store, backend, acc } = await rig();
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        const picked = vi.fn();
        openAttachMenu(store, acc, { ...chat, kind: 'mtproto' as const }, { x: 0, y: 0 }, picked);
        expect(picked).toHaveBeenCalledTimes(1);
        expect(store.ui.state.menu).toBeNull();
        await backend.stop();
    });
});
