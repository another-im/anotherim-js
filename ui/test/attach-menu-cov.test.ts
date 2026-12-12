// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { openAttachMenu } from '../src/views/attach-menu.js';
import { gatewayOf } from '../src/state/gateway-chat.js';

/*
 * The paperclip's menu as the chat view opens it (a right click or a long
 * press on the paperclip): where it opens, what each entry opens, Poll
 * where urn:fluux:poll:0 goes and no dice, and the picker at once when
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
    it('opens at the paperclip with File, Location where the platform can locate, Contact, Poll and Quick replies, each entry opening its own', async () => {
        withGeolocation(true);
        const { store, backend, acc } = await rig();
        const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
        const picked = vi.fn();
        openAttachMenu(store, acc, chat, { x: 40, y: 300 }, picked);
        const menu = store.ui.state.menu!;
        expect(menu).toMatchObject({ x: 40, y: 300 });
        const item = (label: string) => menu.items.find((i) => i.label === label)!;
        expect(menu.items.map((i) => i.label)).toEqual(['File', 'Location', 'Contact', 'Poll', 'App…', 'Quick replies']);
        expect(picked).not.toHaveBeenCalled();

        item('File').run();
        expect(picked).toHaveBeenCalledOnce();
        item('Location').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'send-location', props: { acc, jid: PAVEL } });
        item('Contact').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'share-contact', props: { acc, jid: PAVEL } });
        item('Poll').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'poll', props: { acc, jid: PAVEL } });
        item('Quick replies').run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'quick-reply', props: { acc, jid: PAVEL } });
        await backend.stop();
    });

    it('offers Poll in a room but not in its private message or a Telegram chat, Quick replies there but not in the room, never dice, and no Location where nothing locates', async () => {
        const { store, backend, acc } = await rig();
        const room = store.state.chats.find((c) => c.jid === ROOM)!;
        const tg = store.state.chats.find((c) => c.jid === TELEGRAM_PEER)!;
        const labels = (chat: typeof room) => {
            openAttachMenu(store, acc, chat, { x: 0, y: 0 }, () => undefined);
            return store.ui.state.menu!.items.map((i) => i.label);
        };
        expect(labels(room)).toEqual(['File', 'Contact', 'Poll', 'App…']);
        expect(labels({ ...room, jid: `${ROOM}/pavel`, groupchat: false, pm: true })).toEqual(['File', 'Contact', 'App…', 'Quick replies']);
        // Once the server's gateways are known, a gateway's chat has no Poll.
        await gatewayOf(store, acc, TELEGRAM_PEER);
        expect(labels(tg)).toEqual(['File', 'Contact', 'Quick replies']);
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
