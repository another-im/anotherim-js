// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import type { MenuItem } from '../src/state/ui.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { DIRECT_OFFERED } from '../src/protocol/mock/mtproto.js';
import { directLockLabel, isMtprotoDirect, mtproto, mtprotoDevice, refusalText, showText, stateText } from '../src/state/mtproto.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimE2eBar, AimE2eGate } from '../src/views/e2e-bar.js';
import type { AimE2eKeySheet } from '../src/views/e2e-key-sheet.js';
import type { AimSecretStart } from '../src/views/secret-chats.js';
import '../src/views/chat-list.js';
import '../src/views/chat-actions.js';
import '../src/views/common-actions.js';
import '../src/views/contacts.js';
import '../src/views/e2e-bar.js';
import '../src/views/e2e-key-sheet.js';
import '../src/views/secret-chats.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';
import { SECRET_FOREIGN_MTPROTO } from '../src/state/preferences.js';

/*
 * Telegram-style secret chats with an XMPP contact (libtacky 1.1.5's
 * `mtproto` direct mode, experimental; the user, 2026-10-26: "telegram
 * secret chats between two XMPP contacts - why not?"): the start entry only
 * where libtacky says the contact can, the device picker (OTR's, in its
 * mtproto mode), the row's badge and lock, the bar with the device and the
 * verification, the key sheet's Mark as verified, the gate's words, and
 * what the chat refuses.
 */

const ACC = 'ann@another.im';
const PEER = 'romeo@example.net';
const DEVICE = `${PEER}/laptop`;
const CHAT = `${PEER}/mtproto-7`;
const OFFER = `${PEER}/mtproto-8`;

function direct(jid: string, state: string, over: Partial<ChatEntry> = {}): ChatEntry {
    return chatRow({
        jid,
        kind: 'mtproto',
        peer: PEER,
        name: 'Romeo',
        source: 'mtproto',
        mtproto_state: state,
        mtproto_direct: true,
        mtproto_device: 'laptop',
        mtproto_verified: false,
        ...over,
    });
}

const contact = (over: Partial<ChatEntry> = {}) => chatRow({ jid: PEER, name: 'Romeo', source: 'roster', presence: 'available', mtproto_direct_capable: true, ...over });

async function world(rows: ChatEntry[] = [contact(), direct(CHAT, 'ready'), direct(OFFER, 'offered')]) {
    const w = await seededStore({ [ACC]: rows });
    // Expert settings' "Allow foreign E2EE in XMPP", off by default (secret-chats.test.ts has it off).
    w.store.settings.set(SECRET_FOREIGN_MTPROTO, '1');
    return w;
}

/** `mtproto <State>` for a chat, as libtacky 1.1.5 sends it. */
function stateEvent(chat: string, over: Record<string, JsonValue> = {}): Record<string, JsonValue> {
    return { acc: ACC, chat, state: 'ready', reason: '', owner: '', key_hash: '', emoji: [], ttl: 0, layer: 144, verified: false, direct: true, ...over };
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('the words', () => {
    it('tells a direct chat by its row or its JID, and says its states, its device and its lock', () => {
        expect(isMtprotoDirect({ kind: 'mtproto', jid: CHAT, mtproto_direct: true })).toBe(true);
        expect(isMtprotoDirect({ kind: 'mtproto', jid: CHAT })).toBe(true);
        expect(isMtprotoDirect({ kind: 'mtproto', jid: 'x+e2e-1@tg.example' })).toBe(false);
        expect(isMtprotoDirect({ kind: 'secret', jid: CHAT })).toBe(false);
        expect(isMtprotoDirect(null)).toBe(false);
        expect(mtprotoDevice({ mtproto_device: 'laptop' })).toBe('laptop');
        expect(mtprotoDevice({}, { device: DEVICE })).toBe('laptop');
        expect(mtprotoDevice({}, { device: '' })).toBe('');
        expect(stateText('offered', 'Romeo', '', true)).toBe('Romeo invites you to a Telegram-style secret chat');
        expect(stateText('offered', 'Romeo')).toBe('Romeo invites you to a Telegram secret chat');
        expect(stateText('ended', 'Romeo', '', true, 'lost')).toBe('Ended: their device no longer has this chat');
        expect(stateText('ended', 'Romeo', '', true, 'peer')).toBe('Secret chat ended');
        expect(refusalText('file')).toBe('A Telegram-style secret chat carries text only for now');
        expect(directLockLabel(false)).toBe('Telegram-style secret chat, key not verified');
        expect(directLockLabel(true)).toBe('Telegram-style secret chat, key verified');
        expect(['chat', 'available', 'away', 'xa', 'dnd'].map(showText)).toEqual(['Free to chat', 'Online', 'Away', 'Extended away', 'Do not disturb']);
    });
});

describe('starting one', () => {
    const START = 'Start secret chat';
    const KIND = 'Telegram-style secret chat';
    /** The Telegram-style kind under the one "Start secret chat" of a menu, or undefined. */
    const kindIn = (items: MenuItem[]) => items.find((i) => i.label === START)?.context?.find((c) => c.label === KIND);

    it("is a kind of the one Start secret chat, open where libtacky says the contact's device speaks it and greyed elsewhere", async () => {
        const { store } = await world([contact(), chatRow({ jid: 'juliet@example.net', name: 'Juliet' }), direct(CHAT, 'ready')]);
        const row = (jid: string) => store.state.chats.find((c) => c.jid === jid)!;
        const labels = (items: MenuItem[]) => items.map((i) => i.label);
        for (const items of [
            menuItems('chat-header', { acc: ACC, chat: row(PEER) }, store),
            menuItems('chat-row', { acc: ACC, chat: row(PEER) }, store),
            menuItems('contact-info', { acc: ACC, jid: PEER, chat: row(PEER), kind: 'contact', address: PEER }, store),
        ]) {
            expect(labels(items).filter((l) => l.startsWith('Start'))).toEqual([START]);
            expect(kindIn(items)).toMatchObject({ disabled: false, checked: true, subtitle: 'Experimental' });
        }
        expect(labels(menuItems('contact-info', { acc: ACC, jid: PEER, chat: row(PEER), kind: 'stranger', address: PEER }, store))).not.toContain(START);
        expect(kindIn(menuItems('chat-header', { acc: ACC, chat: row('juliet@example.net') }, store))).toMatchObject({
            disabled: true,
            checked: false,
            subtitle: 'No device of theirs takes it',
        });
        expect(labels(menuItems('chat-header', { acc: ACC, chat: row(CHAT) }, store))).not.toContain(START);
        expect(labels(menuItems('chat-header', { acc: ACC, chat: chatRow({ jid: 'room@muc.example', groupchat: true, mtproto_direct_capable: true }) }, store))).not.toContain(START);
    });

    it('starts at once with the one device, never with a bare JID, and opens the chat', async () => {
        const { transport, store } = await world();
        // Romeo's device announces this and not OTR: the tap starts it.
        menuItems('chat-header', { acc: ACC, chat: store.state.chats.find((c) => c.jid === PEER)! }, store)
            .find((i) => i.label === START)!
            .run();
        expect(transport.calls('mtproto', 'devices').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        transport.answer('mtproto', 'devices', [{ jid: DEVICE, resource: 'laptop', show: 'available', client: 'Another IM' }]);
        await flush();
        expect(transport.calls('mtproto', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: DEVICE }]);
        transport.answer('mtproto', 'start', CHAT);
        await flush();
        expect(store.state.openChat).toBe(CHAT);
        expect(mtproto(store).info(ACC, CHAT)).toMatchObject({ direct: true, device: DEVICE, verified: false });
    });

    it("asks which device through OTR's picker in its mtproto mode, and starts with the one picked", async () => {
        const { transport, store } = await world();
        const open = vi.spyOn(store.ui, 'open');
        void mtproto(store).startDirect(ACC, PEER);
        transport.answer('mtproto', 'devices', [
            { jid: `${PEER}/phone`, resource: 'phone', show: 'available', client: 'Another IM' },
            { jid: DEVICE, resource: 'laptop', show: 'away', client: '' },
        ]);
        await flush();
        expect(transport.calls('mtproto', 'start')).toEqual([]);
        expect(open).toHaveBeenCalledWith('secret-start', {
            acc: ACC,
            jid: PEER,
            protocol: 'mtproto',
            devices: [`${PEER}/phone`, DEVICE],
            notes: { [`${PEER}/phone`]: 'Another IM · Online', [DEVICE]: 'Away' },
        });
        const sheet = document.createElement('aim-secret-start') as AimSecretStart;
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = PEER;
        sheet.protocol = 'mtproto';
        sheet.devices = [`${PEER}/phone`, DEVICE];
        sheet.notes = { [`${PEER}/phone`]: 'Another IM · Online', [DEVICE]: 'Away' };
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const root = sheet.shadowRoot!;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Start secret chat');
        expect(root.querySelector('.caption .exp-badge')!.textContent).toBe('Experimental');
        const rows = [...root.querySelectorAll<HTMLButtonElement>('button.device')];
        expect(rows.map((b) => b.querySelector('strong')!.textContent)).toEqual(['phone', 'laptop']);
        expect(rows.map((b) => b.querySelector('small')!.textContent)).toEqual(['Another IM · Online', 'Away']);
        expect(rows[0]!.querySelector('svg[data-icon=lock]')).not.toBeNull();
        rows[1]!.click();
        expect(transport.calls('mtproto', 'start').map(([a]) => a)).toEqual([{ acc: ACC, jid: DEVICE }]);
        expect(transport.calls('otr', 'start')).toEqual([]);
    });

    it('says so with no device, and says a refusal', async () => {
        const { transport, store } = await world();
        const toast = vi.spyOn(store.ui, 'toast');
        void mtproto(store).startDirect(ACC, PEER);
        transport.answer('mtproto', 'devices', []);
        await flush();
        expect(transport.calls('mtproto', 'start')).toEqual([]);
        expect(toast.mock.calls[0]![0]).toBe('No device of theirs that can take a Telegram-style secret chat is online.');
        void mtproto(store).startDirect(ACC, PEER);
        transport.fail('mtproto', 'devices', 'not connected');
        await flush();
        expect(toast.mock.calls[1]![0]).toBe('Could not start a Telegram-style secret chat: not connected');
        void mtproto(store).start(ACC, DEVICE, true);
        transport.fail('mtproto', 'start', `${DEVICE} is offline`);
        await flush();
        expect(toast.mock.calls[2]![0]).toBe(`Could not start a Telegram-style secret chat: ${DEVICE} is offline`);
    });
});

describe('the chat list row', () => {
    async function list(rows?: ChatEntry[]) {
        const w = await world(rows);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = w.store;
        el.acc = ACC;
        el.chats = w.store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const li = (jid: string) => el.shadowRoot!.querySelector<HTMLLIElement>(`li[data-jid="${jid}"]`)!;
        return { ...w, el, li };
    }

    it("wears the badge and Telegram's lock, dim on an offer, its words saying once ready whether the key was verified", async () => {
        const { transport, el, li } = await list();
        const ready = li(CHAT);
        expect(ready.querySelector('.exp-badge')!.textContent).toBe('Experimental');
        // One lock, Telegram's: no second one for the trust.
        expect(ready.querySelectorAll('.kind-lock, .secret-lock').length).toBe(1);
        const lock = ready.querySelector('.kind-lock')!;
        expect(lock.classList.contains('kind-lock--telegram')).toBe(true);
        expect(lock.classList.contains('kind-lock--off')).toBe(false);
        expect(lock.getAttribute('aria-label')).toBe('Telegram-style secret chat, key not verified');
        expect(ready.querySelector('.secret-state')!.textContent).toBe('End-to-end encrypted');
        // An offer: the lock dim, its words for a direct one.
        const offer = li(OFFER).querySelector('.kind-lock')!;
        expect(offer.classList.contains('kind-lock--off')).toBe(true);
        expect(offer.getAttribute('title')).toBe('Telegram-style secret chat');
        expect(li(OFFER).querySelector('.exp-badge')).not.toBeNull();
        transport.event('mtproto', 'State', stateEvent(CHAT, { verified: true }));
        await el.updateComplete;
        expect(li(CHAT).querySelector('.kind-lock')!.getAttribute('title')).toBe('Telegram-style secret chat, key verified');
        // The contact's own row has none of it.
        expect(li(PEER).querySelector('.exp-badge')).toBeNull();
    });

    it("says a chat the peer's device lost", async () => {
        const { li } = await list([contact(), direct(CHAT, 'ended')]);
        expect(li(CHAT).querySelector('.secret-state')!.textContent).toBe('Secret chat ended');
    });
});

describe('the bar', () => {
    async function bar(row = direct(CHAT, 'ready')) {
        const w = await world([contact(), row]);
        const el = document.createElement('aim-e2e-bar') as AimE2eBar;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats.find((c) => c.jid === CHAT)!;
        el.name = 'Romeo';
        document.body.appendChild(el);
        await el.updateComplete;
        w.transport.answer('mtproto', 'state', {
            state: row.mtproto_state!,
            role: 'creator',
            owner: '',
            layer: 144,
            peer_layer: 144,
            ttl: 0,
            key_hash: '',
            emoji: [],
            hex: '',
            created: 0,
            rekeyed_at: 0,
            reason: '',
            direct: true,
            device: DEVICE,
            verified: !!row.mtproto_verified,
        });
        await flush();
        await el.updateComplete;
        return { ...w, el };
    }

    it('names the kind with the badge and the device, and says the key is not verified with a way to it', async () => {
        const { store, transport, el } = await bar();
        const root = el.shadowRoot!;
        expect(root.querySelector('.label')!.textContent).toBe('Telegram-style secret chat');
        expect(root.querySelector('.exp-badge')).not.toBeNull();
        expect(root.querySelector('.device')!.textContent).toBe('on laptop');
        const verify = root.querySelector<HTMLButtonElement>('.verify')!;
        expect(verify.dataset.verified).toBe('false');
        expect(verify.querySelector('.short')!.textContent).toBe('Not verified');
        expect(verify.querySelector('.secret-lock--unverified')).not.toBeNull();
        // The timer and the key stay, as on Telegram.
        expect(root.querySelector('.ttl')).not.toBeNull();
        expect(root.querySelector('.key')).not.toBeNull();
        verify.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mtproto-key', props: { acc: ACC, chat: CHAT, name: 'Romeo' } });
        transport.event('mtproto', 'State', stateEvent(CHAT, { verified: true }));
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.verify')!.dataset.verified).toBe('true');
        expect(root.querySelector('.verify .short')!.textContent).toBe('Verified');
    });

    it("has no verification on a gateway's chat", async () => {
        const w = await seededStore({ [ACC]: [chatRow({ jid: 'x+e2e-1@tg.example', kind: 'mtproto', peer: 'x@tg.example', name: 'Mari', mtproto_state: 'ready' })] });
        const el = document.createElement('aim-e2e-bar') as AimE2eBar;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats[0]!;
        el.name = 'Mari';
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.label')!.textContent).toBe('Telegram secret chat');
        expect(el.shadowRoot!.querySelector('.verify')).toBeNull();
        expect(el.shadowRoot!.querySelector('.exp-badge')).toBeNull();
    });

    it("offers Verify key… on the header's menu", async () => {
        const { store } = await bar();
        const labels = menuItems('chat-header', { acc: ACC, chat: store.state.chats.find((c) => c.jid === CHAT)! }, store).map((i) => i.label);
        expect(labels).toContain('Verify key…');
        expect(labels).not.toContain('Encryption key…');
    });
});

describe('the gate', () => {
    async function gate(row: ChatEntry) {
        const w = await world([contact(), row]);
        const el = document.createElement('aim-e2e-gate') as AimE2eGate;
        el.store = w.store;
        el.acc = ACC;
        el.chat = w.store.state.chats.find((c) => c.jid === row.jid)!;
        document.body.appendChild(el);
        await el.updateComplete;
        return { ...w, el, why: () => el.shadowRoot!.querySelector('.why')!.textContent!.trim() };
    }

    it('names the asking device on an offer, and Accept answers it', async () => {
        const { transport, el, why } = await gate(direct(OFFER, 'offered'));
        expect(why()).toBe('Romeo invites you to a Telegram-style secret chat from laptop');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
        expect(transport.calls('mtproto', 'accept').map(([a]) => a)).toEqual([{ acc: ACC, chat: OFFER }]);
    });

    it('waits for the device, not for Telegram, on ours', async () => {
        const { why } = await gate(direct(CHAT, 'requested'));
        expect(why()).toBe('Waiting for Romeo to accept on laptop. The device has to be online.');
    });

    it("says the peer's device lost it", async () => {
        const { transport, el, why } = await gate(direct(CHAT, 'ended'));
        transport.event('mtproto', 'State', stateEvent(CHAT, { state: 'ended', reason: 'lost' }));
        await el.updateComplete;
        expect(why()).toBe('This secret chat has ended: Romeo’s device no longer has it.');
    });
});

describe('the key sheet', () => {
    async function sheet(verified = false) {
        const w = await world([contact(), direct(CHAT, 'ready', { mtproto_verified: verified })]);
        const el = document.createElement('aim-e2e-key-sheet') as AimE2eKeySheet;
        el.store = w.store;
        el.acc = ACC;
        el.chat = CHAT;
        el.name = 'Romeo';
        document.body.appendChild(el);
        await el.updateComplete;
        w.transport.answer('mtproto', 'fingerprint', { key_hash: btoa('x'.repeat(36)), identicon: btoa('x'.repeat(36)), hex: 'AA', emoji: ['🐳', '🍀', '🚲', '🎈', '🦉'] });
        await flush();
        await el.updateComplete;
        return { ...w, el, root: el.shadowRoot! };
    }

    it('says the key is not verified, names the device, and records Mark as verified with libtacky', async () => {
        const { transport, el, root } = await sheet();
        expect(root.querySelector('.trust')!.getAttribute('data-verified')).toBe('false');
        expect(root.querySelector('.trust')!.textContent).toContain('Not verified yet');
        expect(root.querySelector('.trust .exp-badge')).not.toBeNull();
        expect(root.querySelector('.words')!.textContent).toContain("Mark it verified only if this image and text match on Romeo's laptop");
        expect(root.querySelector('svg.identicon')).not.toBeNull();
        expect(root.querySelector('.unverify')).toBeNull();
        root.querySelector<HTMLButtonElement>('.mark')!.click();
        expect(transport.calls('mtproto', 'verify').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT, verified: true }]);
        transport.answer('mtproto', 'verify', true);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.trust')!.getAttribute('data-verified')).toBe('true');
        expect(root.querySelector('.mark')).toBeNull();
        expect(root.querySelector('.unverify')).not.toBeNull();
    });

    it('takes it back with Mark as not verified, and puts it back on a refusal', async () => {
        const { transport, store, el, root } = await sheet(true);
        const toast = vi.spyOn(store.ui, 'toast');
        expect(root.querySelector('.trust')!.textContent).toContain('Verified: you compared the key with Romeo');
        root.querySelector<HTMLButtonElement>('.unverify')!.click();
        expect(transport.calls('mtproto', 'verify').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT, verified: false }]);
        transport.fail('mtproto', 'verify', 'no such chat');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.trust')!.getAttribute('data-verified')).toBe('true');
        expect(toast.mock.calls[0]![0]).toBe('Could not change the verification: no such chat');
    });

    it("keeps Telegram's sheet as it was for a gateway's chat", async () => {
        const w = await seededStore({ [ACC]: [chatRow({ jid: 'x+e2e-1@tg.example', kind: 'mtproto', peer: 'x@tg.example', name: 'Mari', mtproto_state: 'ready' })] });
        const el = document.createElement('aim-e2e-key-sheet') as AimE2eKeySheet;
        el.store = w.store;
        el.acc = ACC;
        el.chat = 'x+e2e-1@tg.example';
        el.name = 'Mari';
        document.body.appendChild(el);
        await el.updateComplete;
        w.transport.answer('mtproto', 'fingerprint', { key_hash: btoa('x'.repeat(36)), identicon: '', hex: 'AA', emoji: [] });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.trust')).toBeNull();
        expect(el.shadowRoot!.querySelector('.mark')).toBeNull();
    });
});

describe('the mock', () => {
    async function mocked() {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        return { backend, store };
    }

    it("lists Pavel's two devices and Mira's one, starts with a device, verifies, and loses one", async () => {
        const { backend, store } = await mocked();
        expect(store.state.chats.find((c) => c.jid === 'pavel@another.im')?.mtproto_direct_capable).toBe(true);
        expect((await backend.request<Array<{ resource: string }>>('mtproto', 'devices', { acc: ACC, jid: 'pavel@another.im' })).map((d) => d.resource)).toEqual(['phone', 'laptop']);
        await expect(backend.request('mtproto', 'start', { acc: ACC, jid: 'pavel@another.im' })).rejects.toThrow(/choose one/);
        await expect(backend.request('mtproto', 'start', { acc: ACC, jid: 'pavel@another.im/tablet' })).rejects.toThrow(/offline/);
        const chat = await backend.request<string>('mtproto', 'start', { acc: ACC, jid: 'mira@example.org' });
        expect(chat).toMatch(/^mira@example\.org\/mtproto-\d+$/);
        await vi.waitFor(() =>
            expect(store.state.chats.find((c) => c.jid === chat)).toMatchObject({ kind: 'mtproto', mtproto_state: 'requested', mtproto_direct: true, mtproto_device: 'desk', name: 'Mira' }),
        );
        backend.notify('mock', 'mtprotoPeerAccepts', { chat });
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === chat)?.mtproto_state).toBe('ready'));
        expect(await backend.request('mtproto', 'verify', { acc: ACC, chat, verified: true })).toBe(true);
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === chat)?.mtproto_verified).toBe(true));
        await backend.request('message', 'send', { acc: ACC, chat, body: 'hi' });
        const [sent] = await backend.request<Array<{ id: string }>>('message', 'history', { acc: ACC, chat, limit: 1 });
        await expect(backend.request('message', 'edit', { acc: ACC, chat, id: sent!.id, body: 'x' })).rejects.toThrow(/MTPROTO REFUSED edit/);
        backend.notify('mock', 'mtprotoLost', { chat });
        await vi.waitFor(() => expect(mtproto(store).info(ACC, chat)).toMatchObject({ state: 'ended', reason: 'lost' }));
        await backend.stop();
    });

    it("has Pavel's laptop ask for one", async () => {
        const { backend, store } = await mocked();
        backend.notify('mock', 'mtprotoDirectOffer', {});
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === DIRECT_OFFERED)).toMatchObject({ mtproto_state: 'offered', mtproto_direct: true, mtproto_device: 'laptop' }));
        expect(mtproto(store).info(ACC, DIRECT_OFFERED)).toMatchObject({ state: 'offered', direct: true, device: 'pavel@another.im/laptop' });
        await backend.request('mtproto', 'accept', { acc: ACC, chat: DIRECT_OFFERED });
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === DIRECT_OFFERED)?.mtproto_state).toBe('ready'));
        await backend.stop();
    });
});
