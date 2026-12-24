// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { roomOf, type Message } from '../src/protocol/model.js';
import { sharedPins } from '../src/state/shared-pins.js';
import { refusalText } from '../src/state/webxdc.js';
import { menuItems } from '../src/views/menus.js';
import { pinChoices } from '../src/views/pinned-bar.js';
import '../src/views/features.js';
import '../src/views/attach-menu.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room or channel takes nothing in the clear: a pin for everyone and an
 * app go sealed in OMEMO 2 or not at all (libtacky 1.5's {CHATS ENCRYPT},
 * {WEBXDC ENCRYPTED}). Where every device is on OMEMO 0.3 neither can, and
 * neither is offered; a refusal is said in words.
 */

const ACC = 'ann@another.im';

async function world(profiles: string[]) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    store.api.omemoChatState = ((_acc: string, jid: string) => Promise.resolve({ jid, enabled: true, explicit: false, peer_supports: 'yes', reason: 'channel', profiles, legacy_jids: [], unknown_lists: [] })) as never;
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.some((c) => c.mux_room));
    const lobby = () => store.state.chats.find((c) => c.groupchat && roomOf(c.jid) === MUX_ROOM)!;
    backend.notify('mock', 'muxEncryption', { jid: MUX_ROOM, encryption: 'omemo' });
    await waitUntil(() => lobby().mux_encryption === 'omemo');
    const app = () => menuItems('attach', { acc: ACC, chat: lobby(), pickFiles: () => undefined }, store).some((i) => i.label === 'App…');
    const pin = () => sharedPins(store).canPin(ACC, lobby());
    app();
    pin();
    await new Promise((r) => setTimeout(r, 30));
    return { store, lobby, app, pin };
}

const message = { timestamp: 5, message_id: 'm5', is_outgoing: false, content: { type: 'text', body: 'x' } } as unknown as Message;

describe('pins for everyone and apps in an encrypted room', () => {
    it('are there where a device can read them sealed', async () => {
        const w = await world(['v2', 'legacy']);
        expect(w.pin()).toBe(true);
        expect(w.app()).toBe(true);
    });

    it('are not offered where every device is on OMEMO 0.3; one says so before its devices are known', async () => {
        const w = await world(['legacy']);
        expect(w.pin()).toBe(false);
        expect(w.app()).toBe(false);
        expect((await world([])).pin()).toBe(true);
    });

    it('say why when refused all the same', async () => {
        const { store, lobby } = await world(['v2']);
        store.api.chatPinShared = () => Promise.reject(new Error(`${MUX_ROOM}?join is end-to-end encrypted: the pin was not sent without encryption`));
        pinChoices(store, ACC, lobby(), message).find((i) => i.label === 'Pin for everyone')!.run();
        await waitUntil(() => !!store.ui.state.toast);
        expect(store.ui.state.toast).toBe('Not pinned: it could not be encrypted.');
        // By {CHATS ENCRYPT} (libtacky 1.5.0), in any words; another code is another failure.
        for (const [code, said] of [['CHATS ENCRYPT', 'Not pinned: it could not be encrypted.'], ['CHATS NOT_ALLOWED', 'The message could not be pinned.']] as const) {
            store.ui.toast('');
            store.api.chatPinShared = () => Promise.reject(new BackendError('chats', 'pin_shared', 'не закреплено', code));
            pinChoices(store, ACC, lobby(), message).find((i) => i.label === 'Pin for everyone')!.run();
            await waitUntil(() => !!store.ui.state.toast);
            expect(store.ui.state.toast).toBe(said);
        }
        expect(refusalText(new BackendError('webxdc', 'send_update', 'нельзя', 'WEBXDC ENCRYPTED'))).toBe('Apps cannot run in this encrypted chat.');
        expect(refusalText(new BackendError('webxdc', 'send_update', 'нельзя', 'OTR REFUSED secret'))).toBe('A secret chat carries text only.');
        expect(refusalText(new BackendError('webxdc', 'send_update', 'an update is not available in a Telegram secret chat', 'MTPROTO REFUSED update'))).toBe('A secret chat carries text only.');
        const words = "webxdc send_update: x is end-to-end encrypted, and an app's data would go in the clear";
        expect(refusalText(new Error(words))).toBe('Apps cannot run in this encrypted chat.');
    });
});
