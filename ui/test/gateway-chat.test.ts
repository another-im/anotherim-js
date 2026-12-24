// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { encryptionGateway, gatewayCardText, gatewayChats, gatewayExplanation, gatewayFor, gatewayLine, gatewayName, gatewayOf } from '../src/state/gateway-chat.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import '../src/views/contact-info.js';
import '../src/views/encryption-info.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A 1:1 chat through a gateway (state/gateway-chat.ts) says so, naming the
 * bridge, where it would offer OMEMO (the user, 2026-10-25: "how do you
 * differ telegram gateway from matrix gateway?"): its disco identity.
 */

const ACC = 'ann@another.im';
const TG = '911323@telegram.example.org';
const MX = 'alice%matrix.org@matrix.another.im';

const service = (jid: string, type: string, name: string) => ({
    jid,
    name,
    category: 'gateway',
    type,
    features: [],
    identities: [{ category: 'gateway', type, name }],
});

const LISTED = [
    service('telegram.example.org', 'telegram', 'Telegram'),
    // mod_matrix_gw names nothing.
    service('matrix.another.im', 'matrix', ''),
    service('irc.another.im', 'irc', 'IRC'),
    service('xyz.another.im', 'xyz', ''),
];

async function bare() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    return { transport, store };
}

describe('gatewayFor', () => {
    it('names the bridge by the listed gateway identity: Telegram, Matrix, else its name, else its domain', async () => {
        const { store } = await bare();
        gateways(store).apply(ACC, LISTED);
        const tg = gatewayFor(store, ACC, TG)!;
        expect(tg).toEqual({ jid: 'telegram.example.org', kind: 'telegram', name: 'Telegram' });
        expect(gatewayName(tg)).toBe('Telegram');
        // The padlock's words name no network (the user, 2026-10-26); the why does.
        expect(gatewayLine()).toBe('Not encrypted');
        expect(gatewayCardText(tg)).toBe('Messages go through the Telegram gateway and are not end-to-end encrypted');
        expect(gatewayExplanation(tg)).toBe(
            'Not end-to-end encrypted: the Telegram gateway at telegram.example.org reads your messages to pass them on.',
        );
        const mx = gatewayFor(store, ACC, MX)!;
        expect(gatewayName(mx)).toBe('Matrix');
        expect(gatewayExplanation(mx)).toContain('the Matrix gateway at matrix.another.im');
        expect(gatewayExplanation(mx)).toContain('the Matrix gateway at');
        expect(gatewayCardText(mx)).toBe('Messages go through the Matrix gateway and are not end-to-end encrypted');
        const irc = gatewayFor(store, ACC, 'nick@irc.another.im')!;
        expect(gatewayName(irc)).toBe('IRC');
        expect(gatewayCardText(irc)).toBe('Messages go through the IRC gateway and are not end-to-end encrypted');
        expect(gatewayExplanation(irc)).toBe(
            'Not end-to-end encrypted: the IRC gateway at irc.another.im reads your messages to pass them on.',
        );
        // A mail gateway goes by its own name.
        expect(gatewayName({ jid: 'delta.x', kind: 'smtp', name: 'Delta Chat' })).toBe('Delta Chat');
        expect(gatewayName(gatewayFor(store, ACC, 'someone@xyz.another.im')!)).toBe('xyz.another.im');
    });

    it('is nobody for a plain contact, ourselves, our server, a room member or the gateway itself', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        expect(gatewayFor(store, ACC, 'pavel@another.im')).toBeNull();
        expect(gatewayFor(store, ACC, ACC)).toBeNull();
        expect(gatewayFor(store, ACC, 'telegram.example.org')).toBeNull();
        expect(gatewayFor(store, ACC, 'room@telegram.example.org/nick')).toBeNull();
        // Our own server's people are never asked about.
        expect(await gatewayOf(store, ACC, 'pavel@another.im')).toBeNull();
        expect(transport.calls('disco', 'info')).toEqual([]);
    });

    it('asks a domain the server does not list, once, and keeps the answer for the session', async () => {
        const { store, transport } = await bare();
        let told = 0;
        gatewayChats(store).subscribe(() => told++);
        const peer = '42@tg.example.net';
        // Unknown while asked: a plain chat.
        expect(gatewayChats(store).want(ACC, peer)).toBeNull();
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'tg.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await flush();
        expect(told).toBe(1);
        expect(gatewayName(gatewayFor(store, ACC, peer)!)).toBe('Telegram');
        // Another of its users: no second question.
        expect(await gatewayOf(store, ACC, '43@tg.example.net')).toEqual({ jid: 'tg.example.net', kind: 'telegram', name: 'Telegram', claimed: true });
        expect(transport.calls('disco', 'info')).toHaveLength(1);

        // A plain server: asked once too, and nobody.
        const p = gatewayOf(store, ACC, 'mira@example.org');
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [] });
        expect(await p).toBeNull();
        expect(await gatewayOf(store, ACC, 'olga@example.org')).toBeNull();
        expect(transport.calls('disco', 'info')).toHaveLength(2);
    });
});

describe('OmemoChats for a gateway chat', () => {
    it('reads as off whatever libtacky says, switches libtacky off once, and never turns it on', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        const chats = omemoChats(store);
        expect(chats.get(ACC, TG)).toMatchObject({ known: true, enabled: false, reason: 'gateway', peerSupports: 'no' });
        // libtacky had it on (its default while the peer's lists are to come).
        transport.answer('omemo', 'chat_state', { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        await flush();
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: TG, value: 0 }]);
        expect(chats.get(ACC, TG).enabled).toBe(false);
        chats.setEnabled(ACC, TG, true);
        expect(transport.calls('omemo', 'set_enabled')).toHaveLength(1);
        expect(chats.get(ACC, TG).reason).toBe('gateway');
    });
});

// That a domain is a gateway is its own word (disco#info), and the servers on the way can forge it.
describe('a server that calls itself a gateway', () => {
    const info = { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] };
    const EVE = 'mari@other.example';

    it.each([
        ['the peer has OMEMO devices', { enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' }],
        ['the person switched it on', { enabled: true, explicit: true, peer_supports: 'unknown', reason: 'explicit' }],
    ])('never turns OMEMO off where %s', async (_why, state) => {
        for (const first of ['state', 'info']) {
            const { store, transport } = await bare();
            const chats = omemoChats(store);
            chats.get(ACC, EVE);
            const answers = { state: () => transport.answer('omemo', 'chat_state', state), info: () => transport.answer('disco', 'info', info) };
            answers[first as 'state' | 'info']();
            await flush();
            answers[first === 'state' ? 'info' : 'state']();
            await flush();
            expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
            expect(chats.get(ACC, EVE)).toMatchObject({ known: true, enabled: true });
            expect(encryptionGateway(store, ACC, EVE)).toBeNull();
        }
    });

    it('lets a chat it once turned off be turned on again', async () => {
        const { store, transport } = await bare();
        const chats = omemoChats(store);
        chats.get(ACC, EVE);
        transport.answer('disco', 'info', info);
        transport.answer('omemo', 'chat_state', { enabled: false, explicit: true, peer_supports: 'yes', reason: 'off_by_user' });
        await flush();
        chats.setEnabled(ACC, EVE, true);
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: EVE, value: 1 }]);
    });
});

// The chat with the gateway itself (#60, bmt: "After unlinking Telegram, all messages in the chat with the Telegram
// gateway are shown as red bubbles marked "Not encrypted""): known by its listing or its disco identity, not by a
// registration, so it reads as no end-to-end chat linked or not.
describe('the chat with the gateway itself (#60)', () => {
    const GW = 'telegram.example.org';

    it('is a gateway for what is said of encryption, by its listing, linked or not; nobody else is', async () => {
        const { store } = await bare();
        gateways(store).apply(ACC, LISTED);
        const tg = { jid: GW, kind: 'telegram', name: 'Telegram' };
        expect(encryptionGateway(store, ACC, GW)).toEqual(tg);
        // Unlinked: its registration says no, and it is the same gateway.
        gateways(store).setRegistered(ACC, GW, false);
        expect(encryptionGateway(store, ACC, GW)).toEqual(tg);
        // Its users as before; the rest of the app's "behind a gateway" is unchanged for the gateway itself.
        expect(encryptionGateway(store, ACC, TG)).toEqual(tg);
        expect(gatewayFor(store, ACC, GW)).toBeNull();
        // Our server, a plain contact, ourselves and a room's occupant are none.
        expect(encryptionGateway(store, ACC, 'another.im')).toBeNull();
        expect(encryptionGateway(store, ACC, 'pavel@another.im')).toBeNull();
        expect(encryptionGateway(store, ACC, ACC)).toBeNull();
        expect(encryptionGateway(store, ACC, 'room@telegram.example.org/nick')).toBeNull();
    });

    it('reads as off whatever libtacky says once unlinked, switches libtacky off once, and never turns it on', async () => {
        const { store, transport } = await bare();
        gateways(store).apply(ACC, LISTED);
        gateways(store).setRegistered(ACC, GW, false);
        const chats = omemoChats(store);
        expect(chats.get(ACC, GW)).toMatchObject({ known: true, enabled: false, reason: 'gateway', peerSupports: 'no' });
        // libtacky's default, with no OMEMO list from the gateway on record: on.
        transport.answer('omemo', 'chat_state', { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        await flush();
        expect(transport.calls('omemo', 'set_enabled').map(([a]) => a)).toEqual([{ acc: ACC, jid: GW, value: 0 }]);
        expect(chats.get(ACC, GW).enabled).toBe(false);
        chats.setEnabled(ACC, GW, true);
        expect(transport.calls('omemo', 'set_enabled')).toHaveLength(1);
    });

    it('finds a gateway on another server by its own disco info, and a plain server stays plain', async () => {
        const { store, transport } = await bare();
        const chats = omemoChats(store);
        expect(chats.get(ACC, 'tg.example.net').reason).toBe('');
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'tg.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await flush();
        expect(chats.get(ACC, 'tg.example.net')).toMatchObject({ enabled: false, reason: 'gateway' });
        expect(gatewayName(encryptionGateway(store, ACC, 'tg.example.net')!)).toBe('Telegram');
        chats.get(ACC, 'example.org');
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [] });
        await flush();
        expect(encryptionGateway(store, ACC, 'example.org')).toBeNull();
        expect(transport.calls('disco', 'info')).toHaveLength(2);
    });
});

// -- the contact card and the window it opens ----------------------------------

function entry(jid: string, name: string): ChatEntry {
    return {
        jid,
        name,
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    };
}

async function mounted(row: ChatEntry, services = LISTED) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', [row] as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    gateways(store).apply(ACC, services);
    transport.sent = [];
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = row.jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, q, redraw };
}

async function encryptionWindow(store: Store, jid: string) {
    const w = document.createElement('aim-encryption-info') as AimEncryptionInfo;
    w.store = store;
    w.acc = ACC;
    w.jid = jid;
    document.body.appendChild(w);
    await w.updateComplete;
    return w;
}

describe('<aim-contact-info> for someone behind a gateway', () => {
    it('says "Not encrypted" on the Encryption tile, naming Telegram in its hover, and its window explains instead of listing devices', async () => {
        const { store, el, q } = await mounted(entry(TG, '911323'));
        const tile = q('.tiles .tile.encryption')!;
        expect(tile.classList.contains('gateway')).toBe(true);
        expect(tile.querySelector('.word')!.textContent).toBe('Not encrypted');
        // Kept out of the fitting: where the tile is narrow it wraps at its space, and the other tiles' words keep their size.
        expect(tile.querySelector('.word')!.classList.contains('long')).toBe(true);
        expect(tile.querySelector('svg')!.dataset.icon).toBe('lockOpen');
        expect(tile.getAttribute('title')).toBe('Messages go through the Telegram gateway and are not end-to-end encrypted');
        tile.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: TG } });
        el.remove();

        const w = await encryptionWindow(store, TG);
        const root = w.shadowRoot!;
        expect(root.querySelector('.status.gateway .title')!.textContent).toBe('Not encrypted');
        expect(root.querySelector('.status.gateway .why')!.textContent).toContain('the Telegram gateway at telegram.example.org');
        expect(root.querySelector('aim-trust-list')).toBeNull();
        w.remove();
    });

    it('says the same for a Matrix user, naming Matrix in its hover', async () => {
        const { el, q } = await mounted(entry(MX, 'alice'));
        expect(q('.tile.encryption .word')!.textContent).toBe('Not encrypted');
        expect(q('.tile.encryption')!.getAttribute('title')).toBe('Messages go through the Matrix gateway and are not end-to-end encrypted');
        el.remove();
    });

    it('finds a gateway on another server by its disco info, and keeps the plain tile until then', async () => {
        const peer = '7@telegram.example.net';
        const { transport, el, q, redraw } = await mounted(entry(peer, 'Seven'), []);
        await redraw();
        expect(q('.tile.encryption .word')!.textContent).toBe('Encryption');
        expect(transport.calls('disco', 'info').map(([a]) => a)).toEqual([{ acc: ACC, jid: 'telegram.example.net' }]);
        transport.answer('disco', 'info', { identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }], features: [] });
        await redraw();
        expect(q('.tile.encryption .word')!.textContent).toBe('Not encrypted');
        el.remove();
    });

    it('leaves a plain contact as it was: Encryption, and the devices in its window', async () => {
        const { store, transport, el, q, redraw } = await mounted(entry('mira@example.org', 'Mira'));
        await redraw();
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [] });
        await redraw();
        const tile = q('.tile.encryption')!;
        expect(tile.classList.contains('gateway')).toBe(false);
        expect(tile.querySelector('.word')!.textContent).toBe('Encryption');
        el.remove();
        const w = await encryptionWindow(store, 'mira@example.org');
        expect(w.shadowRoot!.querySelector('.status.gateway')).toBeNull();
        expect(w.shadowRoot!.querySelector('aim-trust-list')).not.toBeNull();
        w.remove();
    });
});
